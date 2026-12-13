use std::collections::VecDeque;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::sync::{mpsc, oneshot, watch};

use crate::bridge::{self, BridgeState};
use crate::desktop_settings::{self, BACKGROUND_FLAG};
use crate::lyrics::attachments::{Attachment, Attachments};
use crate::lyrics::cache::{self, Cache, UserConfig};
use crate::lyrics::directories::{self, LrcIndex};
use crate::lyrics::lrclib::{Lookup, Lrclib, Provider, TrackQuery};
use crate::lyrics::netease::NetEase;
use crate::lyrics::{self, normalize, LyricsSource};
use crate::protocol::*;
use crate::smtc::{MediaSnapshot, Metadata, SessionSnapshot, Worker};
use crate::timeline::{Playback, TimelineEngine};
use crate::{ipc, shortcuts, tray, win32_overlay};

const DEMO_INTERVAL_MS: u64 = 2_800;
const DEMO_LINES: &[&str] = &[
    "Город растворяется в огнях",
    "Искры тянутся за каждым словом",
    "Слышишь, как меняется тишина?",
    "Я оставлю этот свет тебе",
];
const TRACE_LIMIT: usize = 32;
const LIVE_TICK_MS: u64 = 50;
const LIVE_SNAPSHOT_MS: u64 = 250;
const DISSOLVE_MS: u64 = 1_800;
const BRIDGE_SESSION_KEY: u64 = u64::MAX;

pub type Reply<T> = oneshot::Sender<Result<T, String>>;
type LookupTask = Pin<Box<dyn Future<Output = Result<Lookup, String>> + Send>>;

#[derive(Clone, Copy)]
struct LiveFrame {
    position_ms: f64,
    playback_rate: f64,
    active: Option<usize>,
    next: Option<usize>,
}

pub enum Message {
    Artwork(String, String, bool),
    PlayerAccent([u8; 3]),
    SubscribeOverlay(Channel<OverlaySnapshot>, Reply<OverlaySnapshot>),
    SubscribeSettings(Channel<SettingsSnapshot>, Reply<SettingsSnapshot>),
    OverlayReady {
        generation: u64,
        seq: u64,
        reply: Reply<()>,
    },
    Metrics {
        generation: u64,
        metrics: RenderMetrics,
    },
    Action(SettingsAction, Option<(u64, Reply<SettingsSnapshot>)>),
    Attach {
        track_generation: u64,
        attachment: Attachment,
        reply: Reply<SettingsSnapshot>,
    },
    Edit {
        generation: u64,
        revision: u64,
        action: EditAction,
        reply: Reply<()>,
    },
    TrackQuery(Reply<TrackQuery>),
    SettingsClosed,
    #[cfg(debug_assertions)]
    Inspect(Reply<SettingsSnapshot>),
    RefreshHost,
    BridgeError(String),
    Suspend(bool),
    Shutdown,
}

pub struct Services {
    pub sender: mpsc::Sender<Message>,
    pub lrclib: Arc<Lrclib>,
}

struct Controller {
    app: AppHandle,
    origin: Instant,
    worker: Worker,
    media: MediaSnapshot,
    active_session: Option<u64>,
    selected_track: Option<SessionSnapshot>,
    bridge: Option<BridgeState>,
    bridge_source: Option<String>,
    artwork: Option<(String, String)>,
    artwork_dirty: bool,
    player_accent: Option<[u8; 3]>,
    bridge_error: Option<String>,
    timeline: TimelineEngine,
    track_generation: u64,
    lrclib: Arc<Lrclib>,
    netease: Option<Arc<NetEase>>,
    cache: Cache,
    cache_error: Option<String>,
    attachments: Attachments,
    attachments_error: Option<String>,
    lrc_index: LrcIndex,
    config_path: PathBuf,
    config: UserConfig,
    config_error: Option<String>,
    autostart_error: Option<String>,
    queries: Vec<TrackQuery>,
    lookup: Option<LookupTask>,
    lyrics_status: String,
    user_shift_ms: i64,
    live_cues: Vec<Cue>,
    plain_lyrics: Option<(String, Provider)>,
    live_frame: Option<LiveFrame>,
    live_tick: Option<u64>,
    dissolve_until: Option<u64>,
    last_live_send: Option<u64>,
    seq: u64,
    overlay: Option<Channel<OverlaySnapshot>>,
    settings: Option<Channel<SettingsSnapshot>>,
    window_generation: u64,
    subscription_seq: u64,
    ready: bool,
    suspended: bool,
    ready_by: Option<u64>,
    retried: bool,
    surface_error: Option<String>,
    native: NativeDiagnostics,
    metrics: RenderMetrics,
    hotkey_errors: Vec<String>,
    trace: VecDeque<TraceRow>,
    enabled: bool,
    demo: bool,
    follow: bool,
    demo_started_at: Option<u64>,
    editing_until: Option<u64>,
    edit_revision: u64,
    renderer: Renderer,
    config_revision: u64,
    appearance_revision: u64,
    placement: Placement,
    placement_revision: u64,
    visibility: Visibility,
    last_cue: Option<u64>,
}

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == BACKGROUND_FLAG) {
                let app = app.clone();
                let ui = app.clone();
                let _ = app.run_on_main_thread(move || crate::player::start(ui));
            }
        }))
        .invoke_handler(tauri::generate_handler![
            ipc::subscribe_overlay,
            ipc::subscribe_settings,
            ipc::overlay_ready,
            ipc::overlay_metrics,
            ipc::overlay_edit,
            ipc::settings_action,
            ipc::test_lrclib,
            ipc::attach_lrc,
            ipc::search_lyrics,
            ipc::select_lyrics_candidate
        ])
        .on_window_event(|window, event| {
            let Some(services) = window.try_state::<Services>() else {
                return;
            };
            let message = match (window.label(), event) {
                ("settings", WindowEvent::Destroyed) => Message::SettingsClosed,
                ("overlay", WindowEvent::ScaleFactorChanged { .. }) => Message::RefreshHost,
                ("overlay", WindowEvent::CloseRequested { api, .. }) => {
                    api.prevent_close();
                    Message::Action(SettingsAction::Toggle, None)
                }
                _ => return,
            };
            let _ = services.sender.try_send(message);
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let origin = Instant::now();
            let (sender, receiver) = mpsc::channel(32);
            let (media_tx, media_rx) = watch::channel(MediaSnapshot::default());
            let (bridge_tx, bridge_rx) = watch::channel(None);
            let worker = Worker::spawn(origin, media_tx)?;
            let remote = worker.remote.clone();
            let lrclib = Arc::new(Lrclib::new()?);
            let local_data = std::env::var_os("LOCALAPPDATA")
                .filter(|path| !path.is_empty())
                .map_or_else(
                    || handle.path().local_data_dir(),
                    |path| Ok(PathBuf::from(path)),
                )?;
            let data_dir = local_data.join("lyrics-cli");
            let config_path = data_dir.join("config.json");
            let (mut config, config_error) = match cache::read_json::<UserConfig>(&config_path) {
                Ok(config) => (config, None),
                Err(error) => (
                    UserConfig::default(),
                    Some(format!("Чтение config.json: {error}")),
                ),
            };
            config.placement.anchor_x = config.placement.anchor_x.clamp(0.0, 1.0);
            config.placement.anchor_y = config.placement.anchor_y.clamp(0.0, 1.0);
            config.clamp_appearance();
            let (autostart, autostart_error) = match desktop_settings::autostart_enabled() {
                Ok(enabled) => (enabled, None),
                Err(error) => (false, Some(format!("Чтение автозапуска Windows: {error}"))),
            };
            config.autostart = autostart;
            let mut cache = Cache::new(data_dir.join("lyrics-cache.json"));
            let cache_error = cache
                .load()
                .err()
                .map(|error| format!("Чтение кеша текстов: {error}"));
            let mut attachments = Attachments::new(data_dir.join("attachments.json"));
            let attachments_error = attachments
                .load()
                .err()
                .map(|error| format!("Чтение привязок текста: {error}"));
            app.manage(Services {
                sender: sender.clone(),
                lrclib: lrclib.clone(),
            });
            let diagnostics = win32_overlay::create(&handle, 1, config.placement);
            let (native, surface_error) = match diagnostics {
                Ok(native) => (native, None),
                Err(error) => (NativeDiagnostics::default(), Some(error)),
            };
            let hotkey_errors = shortcuts::install(sender.clone());
            tray::install(&handle)?;
            let controller = Controller {
                app: handle.clone(),
                origin,
                worker,
                native,
                surface_error,
                hotkey_errors,
                media: MediaSnapshot::default(),
                active_session: None,
                selected_track: None,
                bridge: None,
                bridge_source: None,
                artwork: None,
                artwork_dirty: false,
                player_accent: None,
                bridge_error: None,
                timeline: TimelineEngine::default(),
                track_generation: 0,
                lrclib,
                netease: NetEase::new().ok().map(Arc::new),
                cache,
                cache_error,
                attachments,
                attachments_error,
                lrc_index: LrcIndex::default(),
                config_path,
                placement: config.placement,
                config,
                config_error,
                autostart_error,
                queries: Vec::new(),
                lookup: None,
                lyrics_status: "Ожидание трека".into(),
                user_shift_ms: 0,
                live_cues: Vec::new(),
                plain_lyrics: None,
                live_frame: None,
                live_tick: None,
                dissolve_until: None,
                last_live_send: None,
                seq: 0,
                overlay: None,
                settings: None,
                window_generation: 1,
                subscription_seq: 0,
                ready: false,
                suspended: false,
                ready_by: Some(origin.elapsed().as_millis() as u64 + 2_000),
                retried: false,
                metrics: RenderMetrics::default(),
                trace: VecDeque::new(),
                enabled: true,
                demo: false,
                follow: false,
                demo_started_at: None,
                editing_until: None,
                edit_revision: 0,
                renderer: Renderer::Webgl2,
                config_revision: 0,
                appearance_revision: 0,
                placement_revision: 0,
                visibility: Visibility::Hidden,
                last_cue: None,
            };
            let background = std::env::args_os().any(|arg| arg == BACKGROUND_FLAG);
            app.manage(crate::player::Player {
                origin,
                media: media_rx.clone(),
                remote,
                bridge: bridge_tx.clone(),
                started: Default::default(),
            });
            if !background {
                crate::player::start(handle.clone());
            }
            tauri::async_runtime::spawn(async move {
                if let Err(error) = bridge::serve(origin, bridge_tx).await {
                    let error = format!("Мост браузера {}: {error}", bridge::ADDRESS);
                    eprintln!("{error}");
                    let _ = sender.send(Message::BridgeError(error)).await;
                }
            });
            tauri::async_runtime::spawn(controller.run(receiver, media_rx, bridge_rx));
            #[cfg(debug_assertions)]
            if let Some(path) = crate::smoke::output_path() {
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    crate::smoke::run(app, path).await;
                });
                return Ok(());
            }

            Ok(())
        })
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|_, event| match event {
            RunEvent::ExitRequested {
                code: None, api, ..
            } => api.prevent_exit(),
            RunEvent::Exit => shortcuts::uninstall(),
            _ => {}
        }),
        Err(error) => eprintln!("lyrics-cli: {error}"),
    }
}

pub fn show_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let result = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html".into()))
        .title("lyrics-cli · Настройки")
        .inner_size(700.0, 770.0)
        .min_inner_size(470.0, 510.0)
        .on_navigation(|url| win32_overlay::local_page(url, "/index.html"))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .devtools(false)
        .build();
    if let Err(error) = result {
        eprintln!("Could not open settings: {error}");
    }
}

impl Controller {
    async fn run(
        mut self,
        mut input: mpsc::Receiver<Message>,
        mut media: watch::Receiver<MediaSnapshot>,
        mut bridge: watch::Receiver<Option<BridgeState>>,
    ) {
        let directories = self.config.lrc_directories.clone();
        self.lrc_index = tokio::task::spawn_blocking(move || LrcIndex::scan(&directories))
            .await
            .unwrap_or_default();
        let mut settings_tick = tokio::time::interval(Duration::from_millis(250));
        settings_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let deadline = self.next_deadline();
            tokio::select! {
                biased;
                Ok(()) = bridge.changed() => {
                    self.bridge = bridge.borrow_and_update().clone();
                    self.receive_media(self.media.clone()).await;
                }
                Ok(()) = media.changed() => {
                    let snapshot = media.borrow_and_update().clone();
                    self.receive_media(snapshot).await;
                }
                Some(message) = input.recv() => {
                    if !self.handle(message).await {
                        break;
                    }
                }
                result = poll_lookup(&mut self.lookup) => {
                    self.lookup = None;
                    if let Ok(lyrics) = &result {
                        if let Some(track) = self.queries.first() {
                            self.cache_error = self.cache.store(track, lyrics).err()
                                .map(|error| format!("Запись кеша текстов: {error}"));
                        }
                    }
                    self.set_lyrics(result, LyricsSource::Online);
                    self.update_overlay(true, false, false).await;
                    self.publish_settings();
                }
                _ = settings_tick.tick(), if self.settings.is_some() => self.publish_settings(),
                _ = sleep_until(self.origin, deadline) => self.on_deadline().await,
            }
        }
        let app = self.app.clone();
        let ui = app.clone();
        let _ = on_ui(&app, move || {
            win32_overlay::destroy(&ui);
            shortcuts::uninstall();
        })
        .await;
        let worker = self.worker;
        let _ = tokio::task::spawn_blocking(move || worker.shutdown()).await;
        app.exit(0);
    }

    fn now(&self) -> u64 {
        self.origin.elapsed().as_millis() as u64
    }

    fn advance(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    async fn handle(&mut self, message: Message) -> bool {
        match message {
            Message::PlayerAccent(color) => {
                if self.player_accent != Some(color) {
                    self.player_accent = Some(color);
                    self.appearance_revision += 1;
                    self.publish_overlay(TransitionReason::Line);
                }
            }
            Message::Artwork(source, pixels, show) => {
                self.artwork = (show && !pixels.is_empty()).then_some((source, pixels));
                self.artwork_dirty = true;
                self.update_overlay(true, false, false).await;
            }
            Message::SubscribeOverlay(channel, reply) => {
                self.artwork_dirty = true;
                self.overlay = None;
                self.ready = false;
                self.ready_by = Some(self.now() + 2_000);
                self.update_overlay(true, false, false).await;
                let snapshot = self.overlay_snapshot(TransitionReason::Reset);
                self.subscription_seq = snapshot.seq;
                self.overlay = Some(channel);
                let _ = reply.send(Ok(snapshot));
            }
            Message::SubscribeSettings(channel, reply) => {
                self.settings = Some(channel);
                let snapshot = self.settings_snapshot();
                let _ = reply.send(Ok(snapshot));
            }
            Message::OverlayReady {
                generation,
                seq,
                reply,
            } => {
                if generation != self.window_generation
                    || seq < self.subscription_seq
                    || seq > self.seq
                    || self.overlay.is_none()
                {
                    let _ = reply.send(Err("Устаревший снимок оверлея".into()));
                } else {
                    self.ready = true;
                    self.ready_by = None;
                    self.surface_error = None;
                    self.update_overlay(true, false, false).await;
                    let _ = reply.send(Ok(()));
                }
            }
            Message::Metrics {
                generation,
                metrics,
            } => {
                if generation == self.window_generation
                    && metrics.pending_raf <= 1
                    && metrics.draw_ms.is_finite()
                    && metrics.fps.is_finite()
                {
                    self.metrics = metrics;
                }
            }
            Message::Action(action, client) => {
                if let Some((revision, reply)) = client {
                    if revision != self.config_revision {
                        let _ = reply.send(Err("Настройки изменились. Повтори действие".into()));
                        return true;
                    }
                    let result = self
                        .apply_action(action)
                        .await
                        .map(|()| self.settings_snapshot());
                    let _ = reply.send(result);
                } else {
                    let _ = self.apply_action(action).await;
                }
            }
            Message::Attach {
                track_generation,
                attachment,
                reply,
            } => {
                let result = self.change_attachment(track_generation, Some(attachment));
                if result.is_ok() {
                    self.config_revision += 1;
                    self.update_overlay(true, false, false).await;
                    self.publish_settings();
                }
                let _ = reply.send(result.map(|()| self.settings_snapshot()));
            }
            Message::Edit {
                generation,
                revision,
                action,
                reply,
            } => {
                let result = self.apply_edit(generation, revision, action).await;
                let _ = reply.send(result);
            }
            Message::TrackQuery(reply) => {
                let track = self
                    .queries
                    .first()
                    .cloned()
                    .ok_or_else(|| "У текущей сессии нет названия трека".to_string());
                let _ = reply.send(track);
            }
            #[cfg(debug_assertions)]
            Message::Inspect(reply) => {
                let snapshot = self.settings_snapshot();
                let _ = reply.send(Ok(snapshot));
            }
            Message::SettingsClosed => {
                self.settings = None;
            }
            Message::RefreshHost => {
                self.update_overlay(true, true, false).await;
            }
            Message::BridgeError(error) => {
                self.bridge_error = Some(error);
                self.publish_settings();
            }
            Message::Suspend(suspended) => {
                self.suspended = suspended;
                self.editing_until = None;
                self.timeline.reset();
                if !suspended {
                    self.worker.refresh();
                }
                self.update_overlay(true, false, false).await;
            }
            Message::Shutdown => {
                self.enabled = false;
                self.editing_until = None;
                self.update_overlay(true, false, false).await;
                return false;
            }
        }
        true
    }

    async fn apply_action(&mut self, action: SettingsAction) -> Result<(), String> {
        let now = self.now();
        let mut commit = false;
        match action {
            SettingsAction::Toggle => {
                self.enabled = !self.enabled;
                self.editing_until = None;
            }
            SettingsAction::Edit => {
                if self.editing_until.take().is_some() {
                    commit = true;
                    self.placement_revision += 1;
                } else {
                    self.edit_revision += 1;
                    self.editing_until = Some(now + 60_000);
                }
            }
            SettingsAction::CancelEdit => {
                self.editing_until = None;
            }
            SettingsAction::Demo { enabled } => {
                self.demo = enabled;
                self.demo_started_at = None;
                if enabled {
                    self.enabled = true;
                }
            }
            SettingsAction::Follow { enabled } => {
                self.follow = enabled;
                self.demo_started_at = None;
            }
            SettingsAction::Renderer { renderer } => {
                self.renderer = renderer;
                self.appearance_revision += 1;
            }
            SettingsAction::Shift { delta_ms } => {
                if !self.set_shift(self.user_shift_ms.saturating_add(delta_ms)) {
                    return Ok(());
                }
            }
            SettingsAction::ResetShift => {
                if !self.set_shift(0) {
                    return Ok(());
                }
            }
            SettingsAction::RestartTimer => {
                self.timeline.manual_seek(0.0, now);
            }
            SettingsAction::SeekRelative { delta_ms } => {
                self.timeline.manual_nudge(delta_ms as f64, now);
            }
            SettingsAction::RetryLookup => {
                let paths = self.config.lrc_directories.clone();
                self.lrc_index = scan_lrc_directories(paths, None).await?;
                self.start_lookup(true);
            }
            SettingsAction::DetachLrc { track_generation } => {
                self.change_attachment(track_generation, None)?;
            }
            SettingsAction::AddLrcDirectory { path } => {
                let path = path.trim().trim_matches('"').to_owned();
                let mut config = self.config.clone();
                if !config.lrc_directories.contains(&path) {
                    config.lrc_directories.push(path.clone());
                }
                self.apply_directories(config, Some(path)).await?;
            }
            SettingsAction::RemoveLrcDirectory { path } => {
                let mut config = self.config.clone();
                config.lrc_directories.retain(|entry| entry != &path);
                self.apply_directories(config, None).await?;
            }
            SettingsAction::PinSession { aumid } => {
                if aumid.as_ref().is_some_and(|id| {
                    !self
                        .media
                        .sessions
                        .iter()
                        .any(|session| session.aumid == *id)
                }) {
                    return Err("Эта сессия SMTC уже закрылась".into());
                }
                let mut config = self.config.clone();
                config.pinned_session = aumid;
                self.persist_config(config)?;
                self.receive_media(self.media.clone()).await;
            }
            SettingsAction::Appearance { scale, opacity } => {
                let mut config = self.config.clone();
                config.scale = scale;
                config.opacity = opacity;
                config.clamp_appearance();
                self.persist_config(config)?;
                self.appearance_revision += 1;
            }
            SettingsAction::Autostart { enabled } => {
                desktop_settings::set_autostart(enabled)
                    .map_err(|error| format!("Изменение автозапуска Windows: {error}"))?;
                self.config.autostart = enabled;
                self.autostart_error = None;
                self.save_config();
            }
        }
        self.config_revision += 1;
        self.update_overlay(true, false, commit).await;
        self.publish_settings();
        Ok(())
    }

    fn persist_config(&mut self, config: UserConfig) -> Result<(), String> {
        cache::write_json(&self.config_path, &config)
            .map_err(|error| format!("Запись config.json: {error}"))?;
        self.config = config;
        self.config_error = None;
        Ok(())
    }

    async fn apply_directories(
        &mut self,
        config: UserConfig,
        added: Option<String>,
    ) -> Result<(), String> {
        let index = scan_lrc_directories(config.lrc_directories.clone(), added).await?;
        self.persist_config(config)?;
        self.lrc_index = index;
        self.start_lookup(false);
        Ok(())
    }

    fn change_attachment(
        &mut self,
        generation: u64,
        attachment: Option<Attachment>,
    ) -> Result<(), String> {
        let track = self
            .queries
            .first()
            .filter(|_| generation == self.track_generation)
            .ok_or("Трек сменился или остановлен. Повтори действие для текущего трека")?;
        self.attachments
            .set(track, attachment)
            .map_err(|error| format!("Запись привязки текста: {error}"))?;
        self.attachments_error = None;
        self.start_lookup(false);
        Ok(())
    }

    fn set_shift(&mut self, shift: i64) -> bool {
        let Some(track) = self.queries.first() else {
            return false;
        };
        if shift == self.user_shift_ms {
            return false;
        }
        let key = track.key();
        if shift == 0 {
            self.config.track_shifts_ms.remove(&key);
        } else {
            self.config.track_shifts_ms.insert(key, shift);
        }
        self.user_shift_ms = shift;
        self.save_config();
        true
    }

    fn save_config(&mut self) {
        self.config_error = cache::write_json(&self.config_path, &self.config)
            .err()
            .map(|error| format!("Запись config.json: {error}"));
    }

    async fn apply_edit(
        &mut self,
        generation: u64,
        revision: u64,
        action: EditAction,
    ) -> Result<(), String> {
        if generation != self.window_generation
            || revision != self.edit_revision
            || self.visibility != Visibility::Editing
        {
            return Err("Режим редактирования уже завершён".into());
        }
        self.editing_until = Some(self.now() + 60_000);
        match action {
            EditAction::Commit | EditAction::Cancel => {
                self.apply_action(if matches!(action, EditAction::Commit) {
                    SettingsAction::Edit
                } else {
                    SettingsAction::CancelEdit
                })
                .await
            }
            _ => on_ui(&self.app, move || win32_overlay::edit(generation, action)).await?,
        }
    }

    async fn receive_media(&mut self, snapshot: MediaSnapshot) {
        let before = self.selected_track.take();
        self.media = snapshot;
        let now = self.now();
        // Follow Windows when it makes a different playing source current.
        let pinned = self.config.pinned_session.as_deref();
        let eligible = self
            .media
            .sessions
            .iter()
            .filter(|track| pinned.is_none_or(|id| track.aumid == id));
        let smtc = eligible
            .clone()
            .filter(|track| track.observation.playback == Playback::Playing)
            .min_by_key(|track| {
                (
                    track.metadata.title.trim().is_empty(),
                    !track.is_current,
                    Some(track.key) != self.active_session,
                    track.key,
                )
            })
            .or_else(|| {
                eligible.min_by_key(|track| {
                    (
                        !track.is_current,
                        Some(track.key) != self.active_session,
                        track.key,
                    )
                })
            });
        let fused = self
            .bridge
            .as_ref()
            .filter(|state| now < state.expires_at())
            .and_then(|state| {
                fuse_bridge(
                    state,
                    smtc,
                    &self.media.sessions,
                    pinned,
                    self.bridge_source.as_deref(),
                )
                .map(|track| (state, track))
            });
        let (bridge_source, bridge_seeked, next) = if let Some((state, track)) = fused {
            (Some(state.source_id.clone()), state.seeked, Some(track))
        } else {
            (None, false, smtc.cloned())
        };
        let previous_bridge = std::mem::replace(&mut self.bridge_source, bridge_source);
        let bridge_active = self.bridge_source.is_some();
        let bridge_changed = previous_bridge != self.bridge_source;
        self.active_session = next
            .as_ref()
            .map(|session| session.key)
            .filter(|&key| key != BRIDGE_SESSION_KEY);
        let track_changed = match (&before, &next) {
            (Some(before), Some(next)) if previous_bridge.is_some() || bridge_active => {
                (previous_bridge.is_some() && bridge_active && bridge_changed)
                    || (before.key != next.key
                        && before.key != BRIDGE_SESSION_KEY
                        && next.key != BRIDGE_SESSION_KEY)
                    || !metadata_matches(&before.metadata, &next.metadata)
            }
            (Some(before), Some(next)) => {
                before.key != next.key || before.metadata != next.metadata
            }
            (None, None) => false,
            _ => true,
        };
        let epoch = self.timeline.epoch();
        if track_changed {
            self.timeline.reset();
            self.track_generation += 1;
            self.config_revision += 1;
        }
        if let Some(track) = &next {
            let mut sample = track.observation;
            if bridge_active {
                if bridge_changed
                    || track_changed
                    || before.as_ref().is_none_or(|old| old.observation != sample)
                {
                    self.timeline.observe_bridge(sample, bridge_seeked);
                }
            } else {
                if previous_bridge.is_some() && !track_changed {
                    sample.received_unix_ms = sample
                        .received_unix_ms
                        .saturating_add(now.saturating_sub(sample.received_mono_ms) as i64);
                    sample.received_mono_ms = now;
                }
                self.timeline.observe(sample);
            }
        }
        self.selected_track = next.clone();
        if track_changed {
            self.queries = next.as_ref().map(track_queries).unwrap_or_default();
            self.user_shift_ms = self
                .queries
                .first()
                .and_then(|track| self.config.track_shifts_ms.get(&track.key()).copied())
                .unwrap_or_default();
            self.start_lookup(false);
        } else if let Some(track) = &next {
            let mut queries = track_queries(track);
            let duration = track_duration(track).filter(|seconds| {
                self.timeline
                    .end_bound()
                    .is_none_or(|bound| bound <= seconds * 1000.0 + 1.0)
            });
            let identity_changed =
                self.queries.first().map(TrackQuery::key) != queries.first().map(TrackQuery::key);
            if identity_changed {
                for query in &mut queries {
                    query.duration_seconds = duration
                        .or_else(|| self.queries.first().and_then(|old| old.duration_seconds));
                }
                self.queries = queries;
                self.user_shift_ms = self
                    .queries
                    .first()
                    .and_then(|track| self.config.track_shifts_ms.get(&track.key()).copied())
                    .unwrap_or_default();
                self.start_lookup(false);
            } else if let Some(duration) = duration {
                if self.queries.first().is_some_and(|track| {
                    track
                        .duration_seconds
                        .is_none_or(|old| (duration - old).abs() > 4.0)
                }) {
                    for track in &mut self.queries {
                        track.duration_seconds = Some(duration);
                    }
                    if self.plain_lyrics.is_some() {
                        self.estimate_plain();
                    } else if self.live_cues.is_empty() && self.lookup.is_none() {
                        self.start_lookup(false);
                    }
                }
            }
        }
        let discontinuity = epoch != self.timeline.epoch();
        let accent_changed = before.as_ref().and_then(|track| track.accent_color)
            != next.as_ref().and_then(|track| track.accent_color);
        if accent_changed {
            self.appearance_revision += 1;
        }
        if self.follow && discontinuity {
            self.demo_started_at = None;
        }
        let trace_changed = match (&before, &next) {
            (Some(before), Some(next)) => {
                track_changed
                    || bridge_changed
                    || before.observation.playback != next.observation.playback
                    || before.observation.updated_unix_ms != next.observation.updated_unix_ms
                    || before.observation.position_ms != next.observation.position_ms
                    || before.observation.end_ms != next.observation.end_ms
                    || before.observation.start_ms != next.observation.start_ms
                    || before.observation.rate != next.observation.rate
            }
            (None, None) => false,
            _ => true,
        };
        if trace_changed {
            let seq = self.advance();
            if self.trace.len() == TRACE_LIMIT {
                self.trace.pop_front();
            }
            self.trace.push_back(TraceRow {
                seq,
                track_generation: self.track_generation,
                timeline_epoch: self.timeline.epoch(),
                predicted_position_ms: self.timeline.predict(self.now()),
                session: next.as_ref().map(media_row),
            });
        }
        self.update_overlay(
            discontinuity || accent_changed || bridge_changed,
            false,
            false,
        )
        .await;
        if trace_changed || accent_changed {
            self.publish_settings();
        }
    }

    fn start_lookup(&mut self, retry: bool) {
        // The controller owns the request future. Replacing it drops any in-flight HTTP call.
        self.lookup = None;
        self.live_cues.clear();
        self.plain_lyrics = None;
        self.timeline.set_last_synced_cue_end(None);
        self.live_frame = None;
        self.dissolve_until = None;
        if self.queries.is_empty() {
            self.lyrics_status = "Ожидание трека".into();
            return;
        }
        if let Some((lyrics, source)) = lyrics::resolve_local(
            &self.queries,
            &self.attachments,
            &self.lrc_index,
            &mut self.cache,
            retry,
        ) {
            self.set_lyrics(Ok(lyrics), source);
            return;
        }
        self.lyrics_status = "Поиск текста…".into();
        let tracks = self.queries.clone();
        let lrclib = self.lrclib.clone();
        let netease = self.netease.clone();
        self.lookup = Some(Box::pin(async move {
            lyrics::lookup(&lrclib, netease.as_deref(), &tracks).await
        }));
    }

    fn set_lyrics(&mut self, result: Result<Lookup, String>, source: LyricsSource) {
        self.lyrics_status = match result {
            Ok(Lookup::Synced(lyrics)) => match lyrics.cues() {
                Ok(cues) => {
                    self.live_cues = cues
                        .into_iter()
                        .filter(|cue| !cue.lines.is_empty())
                        .enumerate()
                        .map(|(index, cue)| Cue {
                            cue_id: index as u64,
                            start_ms: cue.start_ms,
                            end_ms: cue.end_ms,
                            lines: cue.lines,
                        })
                        .collect();
                    self.timeline
                        .set_last_synced_cue_end(self.live_cues.last().map(|cue| cue.end_ms));
                    let lines: usize = self.live_cues.iter().map(|cue| cue.lines.len()).sum();
                    format!(
                        "Синхронизировано · {} · строк: {lines}",
                        source.label(lyrics.provider)
                    )
                }
                Err(_) => format!("Некорректные тайминги · {}", source.label(lyrics.provider)),
            },
            Ok(Lookup::Plain(text, provider)) => {
                self.plain_lyrics = Some((text, provider));
                self.estimate_plain();
                return;
            }
            Ok(Lookup::Instrumental) => "Инструментальный трек".into(),
            Ok(Lookup::Missing) => "Текст не найден".into(),
            Err(error) => format!("Ошибка поиска текста · {error}"),
        };
    }

    fn estimate_plain(&mut self) {
        let Some((text, provider)) = &self.plain_lyrics else {
            return;
        };
        let duration_ms = self
            .queries
            .first()
            .and_then(|query| query.duration_seconds)
            .map(|seconds| seconds * 1000.0);
        self.live_cues = lyrics::estimate::cues(text, duration_ms);
        self.lyrics_status = format!(
            "Приблизительно (без таймкодов) · {} · строк: {}",
            provider.label(),
            self.live_cues.len()
        );
    }

    fn selected(&self) -> Option<&SessionSnapshot> {
        self.selected_track.as_ref()
    }

    fn lyrics_position(&self, now: u64) -> Option<(f64, f64)> {
        let track = self.selected()?;
        let playback_rate = match track.observation.playback {
            Playback::Playing => track.observation.rate.unwrap_or(1.0),
            Playback::Paused => 0.0,
            _ => return None,
        };
        let position = self.timeline.predict(now)?;
        self.timeline
            .end_bound()
            .is_none_or(|duration| position < duration)
            .then_some((position - self.user_shift_ms as f64, playback_rate))
    }

    fn live_frame(&self, now: u64) -> Option<LiveFrame> {
        if self.demo
            || !self.enabled
            || !self.ready
            || self.suspended
            || self.editing_until.is_some()
            || self.live_cues.is_empty()
        {
            return None;
        }
        let (position_ms, playback_rate) = self.lyrics_position(now)?;
        let (active, next) = cue_indices(&self.live_cues, position_ms);
        Some(LiveFrame {
            position_ms,
            playback_rate,
            active,
            next,
        })
    }

    fn demo_can_play(&self) -> bool {
        !self.suspended
            && self.enabled
            && self.demo
            && (!self.follow
                || self
                    .lyrics_position(self.now())
                    .is_some_and(|(_, rate)| rate > 0.0))
    }

    fn next_deadline(&self) -> Option<u64> {
        let mut deadlines = [
            self.ready_by,
            self.editing_until,
            self.live_tick,
            self.dissolve_until,
            None,
            None,
            self.bridge.as_ref().map(BridgeState::expires_at),
        ];
        if self.visibility == Visibility::Visible {
            if let Some(started) = self.demo_started_at {
                deadlines[4] = Some(started + (self.last_cue.unwrap_or(0) + 1) * DEMO_INTERVAL_MS);
            }
            if self.demo && self.follow {
                deadlines[5] = self.selected().and_then(|track| {
                    let now = self.now();
                    let remaining = self.timeline.end_bound()? - self.timeline.predict(now)?;
                    Some(
                        now + (remaining / track.observation.rate.unwrap_or(1.0))
                            .ceil()
                            .max(1.0) as u64,
                    )
                });
            }
        }
        deadlines.into_iter().flatten().min()
    }

    async fn on_deadline(&mut self) {
        let now = self.now();
        if self
            .bridge
            .as_ref()
            .is_some_and(|state| state.expires_at() <= now)
        {
            self.bridge = None;
            self.receive_media(self.media.clone()).await;
        }
        if self.ready_by.is_some_and(|deadline| deadline <= now) {
            self.ready_by = None;
            self.surface_error = Some("WebView2 не подтвердил готовность за 2 с".into());
            if !self.retried {
                self.retried = true;
                self.overlay = None;
                self.window_generation += 1;
                self.metrics = RenderMetrics::default();
                self.renderer = Renderer::Canvas2d;
                self.config_revision += 1;
                self.appearance_revision += 1;
                let app = self.app.clone();
                let generation = self.window_generation;
                if let Ok(Ok(())) = on_ui(&self.app, move || {
                    win32_overlay::retry_navigation(&app, generation)
                })
                .await
                {
                    self.ready_by = Some(self.now() + 2_000);
                }
            }
        }
        if self.editing_until.is_some_and(|deadline| deadline <= now) {
            self.editing_until = None;
            self.config_revision += 1;
        }
        self.update_overlay(false, false, false).await;
    }

    async fn update_overlay(&mut self, reset: bool, refresh: bool, commit: bool) {
        let now = self.now();
        let demo = self.ready && self.demo_can_play();
        if !demo || self.editing_until.is_some() {
            self.demo_started_at = None;
        } else if self.demo_started_at.is_none() {
            self.demo_started_at = Some(now);
        }
        let last_frame = self.live_frame;
        self.live_frame = self.live_frame(now);
        let advancing = self
            .live_frame
            .is_some_and(|frame| frame.playback_rate > 0.0);
        self.live_tick = advancing.then_some(now + LIVE_TICK_MS);
        let live_line = advancing && self.live_frame.is_some_and(|frame| frame.active.is_some());
        if reset || !advancing || live_line {
            self.dissolve_until = None;
        } else if last_frame
            .is_some_and(|frame| frame.playback_rate > 0.0 && frame.active.is_some())
        {
            self.dissolve_until = Some(now + DISSOLVE_MS);
        } else if self.dissolve_until.is_some_and(|end| now >= end) {
            self.dissolve_until = None;
        }
        let show_record = self.playing_record();
        let wanted = if !self.ready || self.suspended {
            Visibility::Hidden
        } else if self.editing_until.is_some() {
            Visibility::Editing
        } else if demo || live_line || show_record || self.dissolve_until.is_some() {
            Visibility::Visible
        } else {
            Visibility::Hidden
        };
        let previous = self.visibility;
        self.visibility = wanted;
        let next_cue = self.current_cue_id();
        let reason = if reset
            || (previous != wanted && (!live_line || self.demo))
            || previous == Visibility::Editing
        {
            TransitionReason::Reset
        } else {
            TransitionReason::Line
        };
        let new_cue = next_cue != self.last_cue;
        let timing_changed = last_frame
            .zip(self.live_frame)
            .is_some_and(|(previous, frame)| {
                previous.playback_rate != frame.playback_rate
                    || (frame.playback_rate == 0.0 && previous.position_ms != frame.position_ms)
            });
        let heartbeat = live_line
            && self
                .last_live_send
                .is_none_or(|last| now - last >= LIVE_SNAPSHOT_MS);
        self.last_cue = next_cue;
        if previous != wanted || refresh || commit {
            let generation = self.window_generation;
            let response = on_ui(&self.app, move || {
                win32_overlay::apply(generation, wanted, commit)
            })
            .await;
            match response {
                Ok(Some((diagnostics, placement))) => {
                    self.native = diagnostics;
                    self.placement = placement;
                    if commit && self.native.error.is_none() {
                        self.config.placement = placement;
                        self.save_config();
                    }
                    if let Some(error) = self.native.error.clone() {
                        self.surface_error = Some(error);
                        self.visibility = Visibility::Hidden;
                        self.ready = false;
                        self.editing_until = None;
                        self.live_frame = None;
                        self.live_tick = None;
                        self.dissolve_until = None;
                        self.last_cue = None;
                        self.publish_overlay(TransitionReason::Reset);
                        return;
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    self.surface_error = Some(error);
                }
            }
        }
        if previous != wanted || new_cue || reset || timing_changed || heartbeat {
            self.last_live_send = self.live_frame.map(|_| now);
            self.publish_overlay(reason);
        }
    }

    fn playing_record(&self) -> bool {
        self.enabled
            && !self.demo
            && self.artwork.as_ref().is_some_and(|(source, _)| {
                self.bridge_source.as_ref() == Some(source)
                    && self
                        .selected()
                        .is_some_and(|track| track.observation.playback == Playback::Playing)
            })
    }

    fn current_cue_id(&self) -> Option<u64> {
        match self.visibility {
            Visibility::Visible => self
                .demo_started_at
                .map(|started| (self.now() - started) / DEMO_INTERVAL_MS)
                .or_else(|| {
                    self.live_frame?
                        .active
                        .map(|index| self.live_cues[index].cue_id)
                }),
            Visibility::Editing => Some(u64::from(u32::MAX)),
            Visibility::Hidden => None,
        }
    }

    fn overlay_snapshot(&mut self, reason: TransitionReason) -> OverlaySnapshot {
        let now = self.now();
        let (cue, next_cue, target) = match self.visibility {
            Visibility::Visible => {
                if let Some((started, id)) = self.demo_started_at.zip(self.last_cue) {
                    (
                        Some(demo_cue(id)),
                        Some(demo_cue(id + 1)),
                        started + id * DEMO_INTERVAL_MS,
                    )
                } else if let Some(frame) = self.live_frame {
                    let cue = frame.active.map(|index| self.live_cues[index].clone());
                    let target = cue.as_ref().map_or(now, |cue| {
                        let age = (frame.position_ms - cue.start_ms as f64) / frame.playback_rate;
                        now.saturating_sub(age as u64)
                    });
                    (
                        cue,
                        frame.next.map(|index| self.live_cues[index].clone()),
                        target,
                    )
                } else {
                    (None, None, now)
                }
            }
            Visibility::Editing => (
                Some(Cue {
                    cue_id: u64::from(u32::MAX),
                    lines: vec!["Здесь появится текст песни".into()],
                    start_ms: 0,
                    end_ms: 0,
                }),
                None,
                now,
            ),
            Visibility::Hidden => (
                self.live_frame
                    .filter(|frame| frame.playback_rate == 0.0)
                    .and_then(|frame| frame.active)
                    .map(|index| self.live_cues[index].clone()),
                self.live_frame
                    .and_then(|frame| frame.next)
                    .map(|index| self.live_cues[index].clone()),
                now,
            ),
        };
        let position_ms = if self.demo {
            None
        } else {
            self.live_frame.map(|frame| frame.position_ms).or_else(|| {
                self.timeline
                    .predict(now)
                    .map(|pos| pos - self.user_shift_ms as f64)
            })
        };
        let show_record = self.visibility == Visibility::Visible && self.playing_record();
        let record_pixels = if show_record && self.artwork_dirty {
            self.artwork_dirty = false;
            self.artwork.as_ref().map(|(_, pixels)| pixels.clone())
        } else {
            None
        };
        OverlaySnapshot {
            show_record,
            record_pixels,
            protocol_version: PROTOCOL_VERSION,
            window_generation: self.window_generation,
            seq: self.advance(),
            track_generation: self.track_generation,
            timeline_epoch: self.timeline.epoch(),
            visibility: self.visibility,
            cue,
            next_cue,
            estimated_timing: self.plain_lyrics.is_some()
                && !self.demo
                && self.visibility != Visibility::Editing,
            transition_reason: reason,
            target_mono_ms: target,
            sent_mono_ms: now,
            position_ms,
            playback_rate: self.live_frame.map_or_else(
                || {
                    self.selected()
                        .and_then(|t| t.observation.rate)
                        .unwrap_or(1.0)
                },
                |frame| frame.playback_rate,
            ),
            accent_color: if self
                .bridge_source
                .as_deref()
                .is_some_and(|id| id.starts_with("linkbox:"))
            {
                self.player_accent
                    .or_else(|| self.selected().and_then(|t| t.accent_color))
            } else {
                self.selected().and_then(|t| t.accent_color)
            },
            renderer: self.renderer,
            scale: self.config.scale,
            opacity: self.config.opacity,
            appearance_revision: self.appearance_revision,
            placement_revision: self.placement_revision,
            edit_revision: self.edit_revision,
            placement: self.placement,
        }
    }

    fn publish_overlay(&mut self, reason: TransitionReason) {
        if self.overlay.is_some() {
            let snapshot = self.overlay_snapshot(reason);
            if self
                .overlay
                .as_ref()
                .is_some_and(|channel| channel.send(snapshot).is_err())
            {
                self.overlay = None;
            }
        }
    }

    fn settings_snapshot(&mut self) -> SettingsSnapshot {
        SettingsSnapshot {
            protocol_version: PROTOCOL_VERSION,
            seq: self.advance(),
            config_revision: self.config_revision,
            track_generation: self.track_generation,
            timeline_epoch: self.timeline.epoch(),
            accent_color: self.selected().and_then(|track| track.accent_color),
            timeline_fallback: self.timeline.is_fallback(),
            bridge_active: self.bridge_source.is_some(),
            bridge_connected: self.bridge_source.is_some(),
            bridge_error: self.bridge_error.clone(),
            media_status: self.media.error.clone().unwrap_or_else(|| {
                if self
                    .bridge_source
                    .as_deref()
                    .is_some_and(|v| v.starts_with("linkbox:"))
                {
                    "Позиция из плеера Linkbox".into()
                } else if self.bridge_source.is_some() {
                    if self
                        .selected()
                        .is_some_and(|track| track.accent_color.is_some())
                    {
                        "Позиция из браузера · обложка через SMTC".into()
                    } else {
                        "Позиция из браузера".into()
                    }
                } else if self.timeline.is_fallback() {
                    "Локальный таймер · SMTC не передал позицию и длительность".into()
                } else if self.config.pinned_session.is_some() && self.active_session.is_none() {
                    "Ожидание выбранного плеера".into()
                } else if self.media.sessions.is_empty() {
                    "Нет активных сессий Windows".into()
                } else {
                    "SMTC подключён".into()
                }
            }),
            lyrics_status: self.lyrics_status.clone(),
            current_track_label: self
                .queries
                .first()
                .map_or_else(String::new, TrackQuery::label),
            user_shift_ms: self.user_shift_ms,
            has_attachment: self
                .queries
                .first()
                .is_some_and(|track| self.attachments.get(track).is_some()),
            lrc_directories: self.config.lrc_directories.clone(),
            active_session: self.active_session,
            pinned_session: self.config.pinned_session.clone(),
            sessions: self.media.sessions.iter().map(media_row).collect(),
            predicted_position_ms: self.timeline.predict(self.now()),
            trace: self.trace.iter().cloned().collect(),
            visibility: self.visibility,
            enabled: self.enabled,
            demo: self.demo,
            demo_follow_player: self.follow,
            renderer: self.renderer,
            scale: self.config.scale,
            opacity: self.config.opacity,
            autostart: self.config.autostart,
            native: self.native.clone(),
            metrics: self.metrics.clone(),
            hotkey_errors: self.hotkey_errors.clone(),
            surface_error: self
                .surface_error
                .clone()
                .or_else(|| self.config_error.clone())
                .or_else(|| self.autostart_error.clone())
                .or_else(|| self.attachments_error.clone())
                .or_else(|| self.cache_error.clone()),
        }
    }

    fn publish_settings(&mut self) {
        if self.settings.is_some() {
            let snapshot = self.settings_snapshot();
            if self
                .settings
                .as_ref()
                .is_some_and(|channel| channel.send(snapshot).is_err())
            {
                self.settings = None;
            }
        }
    }
}

async fn scan_lrc_directories(
    paths: Vec<String>,
    added: Option<String>,
) -> Result<LrcIndex, String> {
    tokio::task::spawn_blocking(move || {
        if let Some(path) = added {
            let path = Path::new(&path);
            if !directories::regular_directory(path) || std::fs::read_dir(path).is_err() {
                return Err("Укажи полный путь к доступной папке .lrc без ссылок".into());
            }
        }
        Ok(LrcIndex::scan(&paths))
    })
    .await
    .map_err(|error| format!("Чтение папок .lrc: {error}"))?
}

async fn poll_lookup(lookup: &mut Option<LookupTask>) -> Result<Lookup, String> {
    match lookup {
        Some(task) => task.await,
        None => std::future::pending().await,
    }
}

fn browser_family(id: &str) -> Option<&'static str> {
    let id = id.to_ascii_lowercase();
    [
        "waterfox",
        "firefox",
        "librewolf",
        "floorp",
        "zen",
        "chromium",
        "chrome",
        "msedge",
        "brave",
        "vivaldi",
        "opera",
    ]
    .into_iter()
    .find(|name| id.contains(name))
}

fn metadata_matches(left: &Metadata, right: &Metadata) -> bool {
    if left == right {
        return true;
    }
    let queries = |value: &Metadata| {
        normalize::candidates(TrackQuery {
            title: value.title.clone(),
            artist: value.artist.clone(),
            album: String::new(),
            duration_seconds: None,
        })
    };
    let left = queries(left);
    let right = queries(right);
    left.iter().any(|a| {
        right.iter().any(|b| {
            normalize::key(&a.title) == normalize::key(&b.title)
                && (a.artist.is_empty()
                    || b.artist.is_empty()
                    || normalize::key(&a.artist) == normalize::key(&b.artist))
        })
    })
}

fn fuse_bridge(
    state: &BridgeState,
    selected: Option<&SessionSnapshot>,
    sessions: &[SessionSnapshot],
    pinned: Option<&str>,
    previous_source: Option<&str>,
) -> Option<SessionSnapshot> {
    let browser = browser_family(&state.browser_name);
    let from_player = state.browser_name == "Linkbox" && state.source_id.starts_with("linkbox:");
    let matched = sessions
        .iter()
        .filter_map(|track| {
            if pinned.is_some_and(|id| id != track.aumid) {
                return None;
            }
            let family = browser_family(&track.aumid);
            let exact_browser = browser.is_some() && browser == family;
            let exact_track = !state.metadata.title.trim().is_empty()
                && metadata_matches(&track.metadata, &state.metadata);
            let opaque_browser_id = (8..=32).contains(&track.aumid.len())
                && track.aumid.bytes().all(|byte| byte.is_ascii_hexdigit());
            let firefox_family = ["waterfox", "firefox", "librewolf", "floorp", "zen"];
            let same_family = browser.is_some_and(|name| firefox_family.contains(&name))
                && family.is_some_and(|name| firefox_family.contains(&name));
            let metadata_missing =
                track.metadata.title.trim().is_empty() || state.metadata.title.trim().is_empty();
            let browser_match = if from_player {
                track.aumid.to_ascii_lowercase().contains("linkbox")
                    || (pinned.is_none() && exact_track && track.is_current)
            } else {
                exact_browser || same_family || (browser.is_none() && family.is_some())
            };
            if !(browser_match && (exact_track || metadata_missing)
                || opaque_browser_id && exact_track)
            {
                return None;
            }
            let is_selected = selected.is_some_and(|current| current.key == track.key);
            Some((
                track,
                (exact_track, exact_browser, is_selected, track.is_current),
            ))
        })
        .max_by_key(|(_, rank)| *rank)
        .map(|(track, _)| track);
    if pinned.is_some() && matched.is_none() {
        return None;
    }
    // Chromium can report the old Playing state after the audio element has
    // already paused. Keep the direct clock unless another player took over.
    let player_pause = from_player
        && previous_source == Some(state.source_id.as_str())
        && selected.is_none_or(|t| {
            t.observation.playback != Playback::Playing
                || t.aumid.to_ascii_lowercase().contains("linkbox")
                || t.metadata.title.is_empty()
                || metadata_matches(&t.metadata, &state.metadata)
        });
    if state.paused
        && !player_pause
        && !match (selected, matched) {
            (Some(current), Some(track)) => current.key == track.key,
            (None, _) => previous_source == Some(state.source_id.as_str()),
            _ => false,
        }
    {
        return None;
    }

    let mut track = matched.cloned().unwrap_or_else(|| SessionSnapshot {
        key: BRIDGE_SESSION_KEY,
        aumid: state.browser_name.clone(),
        is_current: true,
        metadata: Metadata::default(),
        accent_color: None,
        observation: state.observation,
    });
    if track.metadata.title.trim().is_empty() {
        track.metadata.title = normalize::clean(&state.metadata.title);
    }
    if track.metadata.artist.trim().is_empty() {
        track.metadata.artist.clone_from(&state.metadata.artist);
    }
    if track.metadata.album.trim().is_empty() {
        track.metadata.album.clone_from(&state.metadata.album);
    }
    track.observation = state.observation;
    Some(track)
}

fn track_duration(track: &SessionSnapshot) -> Option<f64> {
    track
        .observation
        .duration()
        .map(|value| value as f64 / 1000.0)
}

fn track_queries(track: &SessionSnapshot) -> Vec<TrackQuery> {
    normalize::candidates(TrackQuery {
        title: track.metadata.title.clone(),
        artist: track.metadata.artist.clone(),
        album: track.metadata.album.clone(),
        duration_seconds: track_duration(track),
    })
}

fn cue_indices(cues: &[Cue], position_ms: f64) -> (Option<usize>, Option<usize>) {
    let next_index = cues.partition_point(|cue| cue.start_ms as f64 <= position_ms);
    let active = next_index
        .checked_sub(1)
        .filter(|&index| position_ms < cues[index].end_ms as f64);
    (active, (next_index < cues.len()).then_some(next_index))
}

async fn sleep_until(origin: Instant, deadline: Option<u64>) {
    if let Some(deadline) = deadline {
        tokio::time::sleep_until((origin + Duration::from_millis(deadline)).into()).await;
    } else {
        std::future::pending::<()>().await;
    }
}

pub(crate) async fn on_ui<T: Send + 'static>(
    app: &AppHandle,
    task: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (respond, receive) = oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = respond.send(task());
    })
    .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())
}

fn demo_cue(id: u64) -> Cue {
    Cue {
        cue_id: id,
        lines: vec![DEMO_LINES[id as usize % DEMO_LINES.len()].into()],
        start_ms: (id * DEMO_INTERVAL_MS) as i64,
        end_ms: ((id + 1) * DEMO_INTERVAL_MS) as i64,
    }
}

fn media_row(track: &SessionSnapshot) -> MediaRow {
    let value = track.observation;
    MediaRow {
        session_key: track.key,
        aumid: track.aumid.clone(),
        is_current: track.is_current,
        metadata: track.metadata.clone(),
        playback: value.playback,
        rate: value.rate.filter(|rate| rate.is_finite()),
        position_ms: value.position_ms,
        start_ms: value.start_ms,
        end_ms: value.end_ms,
        last_updated_unix_ms: value.updated_unix_ms,
        received_unix_ms: value.received_unix_ms,
        received_mono_ms: value.received_mono_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeline::Observation;

    fn browser_sample() -> BridgeState {
        BridgeState {
            observation: Observation {
                playback: Playback::Playing,
                rate: Some(1.25),
                position_ms: 92_000,
                start_ms: 0,
                end_ms: 221_000,
                updated_unix_ms: 10_000,
                received_unix_ms: 10_000,
                received_mono_ms: 50,
            },
            metadata: Metadata {
                title: "Artist — Song - YouTube".into(),
                artist: String::new(),
                album: "Browser release".into(),
            },
            source_id: "tab:1".into(),
            browser_name: "Waterfox".into(),
            seeked: true,
            paused: false,
        }
    }

    fn smtc_track(aumid: &str, state: &BridgeState) -> SessionSnapshot {
        SessionSnapshot {
            key: 1,
            aumid: aumid.into(),
            is_current: true,
            metadata: Metadata {
                title: "Song".into(),
                artist: "Artist".into(),
                album: "SMTC release".into(),
            },
            accent_color: Some([10, 20, 30]),
            observation: Observation {
                position_ms: 3_000,
                end_ms: 15_000,
                ..state.observation
            },
        }
    }

    #[test]
    fn linkbox_pause_beats_stale_windows_playing_but_yields_to_new_track() {
        let mut state = browser_sample();
        state.browser_name = "Linkbox".into();
        state.source_id = "linkbox:track1".into();
        let mut session = smtc_track("DesktopApp", &state);
        state.metadata = session.metadata.clone();
        state.paused = true;
        state.observation.playback = Playback::Paused;
        let source = Some(state.source_id.as_str());
        let track = fuse_bridge(
            &state,
            Some(&session),
            std::slice::from_ref(&session),
            None,
            source,
        )
        .unwrap();
        assert_eq!(track.observation.playback, Playback::Paused);
        session.metadata.title = "A completely different record".into();
        assert!(fuse_bridge(
            &state,
            Some(&session),
            std::slice::from_ref(&session),
            None,
            source
        )
        .is_none());
    }

    #[test]
    fn bridge_replaces_browser_time_and_keeps_smtc_metadata_and_color() {
        let state = browser_sample();
        for id in ["Waterfox", "A8C90FD34778922F"] {
            let smtc = smtc_track(id, &state);
            let joined =
                fuse_bridge(&state, Some(&smtc), std::slice::from_ref(&smtc), None, None).unwrap();
            assert_eq!(joined.key, smtc.key);
            assert_eq!(joined.accent_color, smtc.accent_color);
            assert_eq!(joined.metadata, smtc.metadata);
            assert_eq!(joined.observation, state.observation);
        }
    }

    #[test]
    fn bridge_supplies_missing_metadata_and_respects_pinning_and_pause() {
        let mut state = browser_sample();
        let native = smtc_track("NativePlayer", &state);
        let mut waterfox = smtc_track("Waterfox", &state);
        waterfox.key = 2;
        waterfox.metadata = Metadata::default();
        let standalone = fuse_bridge(&state, None, &[], None, None).unwrap();
        assert_eq!(standalone.key, BRIDGE_SESSION_KEY);
        assert_eq!(track_queries(&standalone)[0].title, "Song");
        let tracks = [native, waterfox];
        let (native, waterfox) = (&tracks[0], &tracks[1]);
        let joined = fuse_bridge(&state, Some(waterfox), &tracks, None, None).unwrap();
        assert_eq!(joined.metadata.title, "Artist — Song");
        assert_eq!(joined.accent_color, waterfox.accent_color);
        assert!(fuse_bridge(&state, Some(native), &tracks, Some(&native.aumid), None).is_none());
        state.paused = true;
        state.observation.playback = Playback::Paused;
        assert!(fuse_bridge(&state, Some(native), &tracks, None, None).is_none());
        assert!(fuse_bridge(&state, Some(waterfox), &tracks, None, None).is_some());
        assert!(fuse_bridge(&state, None, &[], None, Some("tab:1")).is_some());
        assert!(fuse_bridge(&state, None, &[], None, Some("tab:2")).is_none());
    }

    #[test]
    fn cue_selection_handles_preroll_exact_boundaries_gaps_and_shifts() {
        let cues = [(1000, 3000), (3000, 5600), (12_000, 14_600)]
            .into_iter()
            .enumerate()
            .map(|(index, (start_ms, end_ms))| Cue {
                cue_id: index as u64,
                lines: vec!["line".into()],
                start_ms,
                end_ms,
            })
            .collect::<Vec<_>>();
        let at = |position, shift| cue_indices(&cues, position - shift);
        assert_eq!(at(1000.0, 100.0), (None, Some(0)));
        assert_eq!(at(900.0, -100.0), (Some(0), Some(1)));
        assert_eq!(at(3000.0, 0.0), (Some(1), Some(2)));
        assert_eq!(at(5600.0, 0.0), (None, Some(2)));
        assert_eq!(at(12_000.0, 0.0), (Some(2), None));
        assert_eq!(at(14_600.0, 0.0), (None, None));
    }
}
