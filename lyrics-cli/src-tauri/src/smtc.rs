mod cover;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::task::Poll;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tokio::sync::watch;
use windows::core::{IUnknown, Interface, Result, RuntimeType};
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionMediaProperties as Properties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows_future::{AsyncOperationCompletedHandler, AsyncStatus, IAsyncOperation};

use crate::timeline::{Observation, Playback};

const WINDOWS_TO_UNIX_MS: i64 = 11_644_473_600_000;
const LIMIT_SESSIONS: u32 = 32;
const MAX_WAIT: Duration = Duration::from_secs(2);
const TIMELINE_POLL: Duration = Duration::from_millis(350);

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    pub title: String,
    pub artist: String,
    pub album: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SessionSnapshot {
    pub key: u64,
    pub aumid: String,
    pub is_current: bool,
    pub metadata: Metadata,
    pub accent_color: Option<[u8; 3]>,
    pub observation: Observation,
}

#[derive(Clone, Default)]
pub struct MediaSnapshot {
    pub sessions: Vec<SessionSnapshot>,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct Remote {
    signal: mpsc::SyncSender<()>,
    tx: mpsc::Sender<Request>,
}
struct Request {
    data: serde_json::Value,
    reply: tokio::sync::mpsc::UnboundedSender<serde_json::Value>,
    sent: Instant,
}
impl Remote {
    pub fn request(
        &self,
        data: serde_json::Value,
        reply: tokio::sync::mpsc::UnboundedSender<serde_json::Value>,
    ) {
        let _ = self.tx.send(Request {
            data,
            reply,
            sent: Instant::now(),
        });
        let _ = self.signal.try_send(());
    }
}

pub fn external(track: &SessionSnapshot, origin: Instant) -> Option<serde_json::Value> {
    let app = track.aumid.to_lowercase();
    let service = if app.contains("spotify") {
        "Spotify"
    } else if app.contains("soundcloud") {
        "SoundCloud"
    } else if [
        "chrome",
        "msedge",
        "firefox",
        "brave",
        "opera",
        "vivaldi",
        "waterfox",
        "yandex",
        "browser.exe",
    ]
    .iter()
    .any(|s| app.contains(s))
    {
        "browser"
    } else {
        return None;
    };
    let o = track.observation;
    if o.playback != Playback::Playing
        || track.metadata.title.is_empty()
        || track.metadata.artist.is_empty()
        || o.duration()? < 5000
    {
        return None;
    }
    let position = position(o, origin)?;
    Some(
        serde_json::json!({"key":track.key,"service":service,"title":track.metadata.title,"artist":track.metadata.artist,"duration":o.duration()?,"position":position,"current":track.is_current}),
    )
}
fn position(o: Observation, origin: Instant) -> Option<i64> {
    let age = if o.updated_unix_ms > 0 {
        o.received_unix_ms.saturating_sub(o.updated_unix_ms).max(0)
    } else {
        0
    };
    let extra = (origin.elapsed().as_millis() as u64).saturating_sub(o.received_mono_ms);
    let elapsed = if o.playback == Playback::Playing {
        ((age as f64 + extra as f64) * o.rate.filter(|r| r.is_finite() && *r > 0.).unwrap_or(1.))
            as i64
    } else {
        0
    };
    let pos = o
        .position_ms
        .saturating_sub(o.start_ms)
        .saturating_add(elapsed);
    (pos >= 0 && pos < o.duration()?).then_some(pos)
}
pub struct Worker {
    pub remote: Remote,
    signal: mpsc::SyncSender<()>,
    stop: Arc<AtomicBool>,
    reload: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

impl Worker {
    pub fn spawn(origin: Instant, output: watch::Sender<MediaSnapshot>) -> std::io::Result<Self> {
        let (signal, receive) = mpsc::sync_channel(1);
        let stop = Arc::new(AtomicBool::new(false));
        let reload = Arc::new(AtomicBool::new(false));
        let (tx, requests) = mpsc::channel();
        let mut worker = Self {
            remote: Remote {
                signal: signal.clone(),
                tx,
            },
            signal: signal.clone(),
            stop: stop.clone(),
            reload: reload.clone(),
            join: None,
        };
        let join = thread::Builder::new()
            .name("lyrics-smtc-mta".into())
            .spawn(move || {
                // Both initializations are balanced on this owner thread only.
                let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok();
                if let Err(error) = initialized {
                    output.send_replace(MediaSnapshot {
                        error: Some(format!("COM MTA: {error}")),
                        ..MediaSnapshot::default()
                    });
                    return;
                }
                let winrt = unsafe {
                    windows::Win32::System::WinRT::RoInitialize(
                        windows::Win32::System::WinRT::RO_INIT_MULTITHREADED,
                    )
                };
                match winrt {
                    Ok(()) => {
                        run(
                            origin, &output, &signal, &receive, &stop, &reload, &requests,
                        );
                        unsafe { windows::Win32::System::WinRT::RoUninitialize() };
                    }
                    Err(error) => {
                        output.send_replace(MediaSnapshot {
                            error: Some(format!("WinRT MTA: {error}")),
                            ..MediaSnapshot::default()
                        });
                    }
                }
                unsafe { CoUninitialize() };
            })?;
        worker.join = Some(join);
        Ok(worker)
    }

    pub fn shutdown(mut self) {
        self.request_stop();
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }

    fn request_stop(&self) {
        self.stop.store(true, Ordering::Release);
        let _ = self.signal.try_send(());
    }

    pub fn refresh(&self) {
        self.reload.store(true, Ordering::Release);
        let _ = self.signal.try_send(());
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.request_stop();
    }
}

struct Pending<T: RuntimeType + 'static> {
    operation: IAsyncOperation<T>,
    deadline: Instant,
}

impl<T: RuntimeType + 'static> Pending<T> {
    fn new(operation: IAsyncOperation<T>, signal: &mpsc::SyncSender<()>) -> Result<Self> {
        let pending = Self {
            operation,
            deadline: Instant::now() + MAX_WAIT,
        };
        let wake = signal.clone();
        pending
            .operation
            .SetCompleted(&AsyncOperationCompletedHandler::new(move |_, _| {
                let _ = wake.try_send(());
                Ok(())
            }))?;
        Ok(pending)
    }

    fn poll(&self) -> Poll<Option<T>> {
        match self.operation.Status() {
            Ok(AsyncStatus::Completed) => Poll::Ready(self.operation.GetResults().ok()),
            Ok(AsyncStatus::Started) if Instant::now() < self.deadline => Poll::Pending,
            _ => Poll::Ready(None),
        }
    }
}

impl<T: RuntimeType + 'static> Drop for Pending<T> {
    fn drop(&mut self) {
        if self.operation.Status() == Ok(AsyncStatus::Started) {
            let _ = self.operation.Cancel();
        }
    }
}

struct Tracked {
    session: Session,
    identity: IUnknown,
    key: u64,
    aumid: String,
    properties: Metadata,
    dirty: Arc<AtomicBool>,
    pending: Option<Pending<Properties>>,
    cover: Option<cover::Cover>,
    media_token: Option<i64>,
    timeline_token: Option<i64>,
    playback_token: Option<i64>,
}

impl Tracked {
    fn new(
        session: Session,
        identity: IUnknown,
        key: u64,
        signal: &mpsc::SyncSender<()>,
    ) -> Result<Self> {
        let aumid = bounded(session.SourceAppUserModelId()?.to_string_lossy());
        let mut tracked = Self {
            session,
            identity,
            key,
            aumid,
            properties: Metadata::default(),
            dirty: Arc::new(AtomicBool::new(true)),
            pending: None,
            cover: None,
            media_token: None,
            timeline_token: None,
            playback_token: None,
        };
        let dirty = tracked.dirty.clone();
        let wake = signal.clone();
        tracked.media_token = Some(tracked.session.MediaPropertiesChanged(
            &TypedEventHandler::new(move |_, _| {
                dirty.store(true, Ordering::Release);
                let _ = wake.try_send(());
                Ok(())
            }),
        )?);
        let wake = signal.clone();
        tracked.timeline_token = Some(tracked.session.TimelinePropertiesChanged(
            &TypedEventHandler::new(move |_, _| {
                let _ = wake.try_send(());
                Ok(())
            }),
        )?);
        let wake = signal.clone();
        tracked.playback_token = Some(tracked.session.PlaybackInfoChanged(
            &TypedEventHandler::new(move |_, _| {
                let _ = wake.try_send(());
                Ok(())
            }),
        )?);
        Ok(tracked)
    }

    fn update_metadata(&mut self, signal: &mpsc::SyncSender<()>) {
        if self.dirty.swap(false, Ordering::AcqRel) {
            // Invalidate old metadata immediately while the replacement is loading.
            self.properties = Metadata::default();
            self.pending = self
                .session
                .TryGetMediaPropertiesAsync()
                .and_then(|operation| Pending::new(operation, signal))
                .ok();
        }
        if let Some(Poll::Ready(result)) = self.pending.as_ref().map(Pending::poll) {
            self.pending = None;
            match result {
                Some(value) => {
                    self.properties = Metadata {
                        title: bounded(
                            value
                                .Title()
                                .map_or_else(|_| String::new(), |s| s.to_string_lossy()),
                        ),
                        artist: bounded(
                            value
                                .Artist()
                                .map_or_else(|_| String::new(), |s| s.to_string_lossy()),
                        ),
                        album: bounded(
                            value
                                .AlbumTitle()
                                .map_or_else(|_| String::new(), |s| s.to_string_lossy()),
                        ),
                    };
                    if self
                        .cover
                        .as_ref()
                        .is_none_or(|cover| cover.track != self.properties)
                    {
                        self.cover = cover::Cover::open(self.properties.clone(), &value, signal);
                    }
                }
                None => self.cover = None,
            }
        }
        if let Some(cover) = &mut self.cover {
            cover.advance(signal);
        }
    }

    fn deadline(&self) -> Option<Instant> {
        let metadata = self.pending.as_ref().map(|pending| pending.deadline);
        let cover = self.cover.as_ref().and_then(cover::Cover::deadline);
        metadata.into_iter().chain(cover).min()
    }

    fn snapshot(&self, current: Option<&IUnknown>, origin: Instant) -> Result<SessionSnapshot> {
        let info = self.session.GetPlaybackInfo()?;
        let playback = match info.PlaybackStatus()? {
            Status::Playing => Playback::Playing,
            Status::Paused => Playback::Paused,
            Status::Changing => Playback::Changing,
            Status::Closed => Playback::Closed,
            Status::Opened => Playback::Opened,
            _ => Playback::Stopped,
        };
        let rate = info
            .PlaybackRate()
            .ok()
            .and_then(|value| value.Value().ok())
            .map(|rate| if rate.is_nan() { f64::INFINITY } else { rate });
        Ok(SessionSnapshot {
            key: self.key,
            aumid: self.aumid.clone(),
            is_current: current == Some(&self.identity),
            metadata: self.properties.clone(),
            accent_color: self
                .cover
                .as_ref()
                .filter(|cover| cover.track == self.properties)
                .and_then(|cover| cover.accent_color),
            observation: self.read_timeline(playback, rate, origin)?,
        })
    }

    fn handoff(&self, origin: Instant, resume: bool, expected: i64) -> Option<i64> {
        let valid = || !self.dirty.load(Ordering::Acquire);
        let before = self.snapshot(None, origin).ok()?;
        let pos = position(before.observation, origin)?;
        if !valid() || pos.abs_diff(expected) > 3500 {
            return None;
        }
        let op = if resume {
            if before.observation.playback != Playback::Paused {
                return None;
            }
            self.session.TryPlayAsync().ok()?
        } else {
            if external(&before, origin).is_none() || before.observation.duration()? - pos < 1500 {
                return None;
            }
            self.session.TryPauseAsync().ok()?
        };
        let start = Instant::now();
        let mut accepted = false;
        while start.elapsed() < MAX_WAIT {
            if !accepted && op.Status().ok()? == AsyncStatus::Completed {
                accepted = op.GetResults().ok()?;
                if !accepted {
                    return None;
                }
            }
            if accepted {
                let now = self.snapshot(None, origin).ok()?;
                if resume {
                    return Some(pos);
                }
                if now.observation.playback == Playback::Paused {
                    if !valid() {
                        // A few providers publish unchanged metadata again on pause.
                        let meta = self.session.TryGetMediaPropertiesAsync().ok()?;
                        while meta.Status().ok()? == AsyncStatus::Started {
                            if start.elapsed() >= MAX_WAIT {
                                let _ = meta.Cancel();
                                return None;
                            }
                            thread::sleep(Duration::from_millis(15));
                        }
                        let m = meta.GetResults().ok()?;
                        if m.Title().ok()?.to_string_lossy() != self.properties.title
                            || m.Artist().ok()?.to_string_lossy() != self.properties.artist
                        {
                            return None;
                        }
                    }
                    let frozen = position(now.observation, origin)
                        .filter(|v| v.abs_diff(pos) < 2500)
                        .unwrap_or(pos);
                    return Some(frozen);
                }
            }
            thread::sleep(Duration::from_millis(30));
        }
        let _ = op.Cancel();
        None
    }

    fn read_timeline(
        &self,
        playback: Playback,
        rate: Option<f64>,
        origin: Instant,
    ) -> Result<Observation> {
        let timeline = self.session.GetTimelineProperties()?;
        let received_mono_ms = origin.elapsed().as_millis() as u64;
        let received_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis() as i64);
        let updated_ticks = timeline.LastUpdatedTime()?.UniversalTime;
        Ok(Observation {
            playback,
            rate,
            position_ms: timeline.Position()?.Duration / 10_000,
            start_ms: timeline.StartTime()?.Duration / 10_000,
            end_ms: timeline.EndTime()?.Duration / 10_000,
            updated_unix_ms: if updated_ticks == 0 {
                0
            } else {
                updated_ticks / 10_000 - WINDOWS_TO_UNIX_MS
            },
            received_unix_ms,
            received_mono_ms,
        })
    }
}

impl Drop for Tracked {
    fn drop(&mut self) {
        if let Some(token) = self.media_token {
            let _ = self.session.RemoveMediaPropertiesChanged(token);
        }
        if let Some(token) = self.playback_token {
            let _ = self.session.RemovePlaybackInfoChanged(token);
        }
        if let Some(token) = self.timeline_token {
            let _ = self.session.RemoveTimelinePropertiesChanged(token);
        }
    }
}

struct Connected {
    manager: Manager,
    sessions_token: Option<i64>,
    current_token: Option<i64>,
    tracked: Vec<Tracked>,
}

impl Connected {
    fn connect(signal: &mpsc::SyncSender<()>, stop: &AtomicBool) -> Result<Self> {
        let operation = Manager::RequestAsync()?;
        let deadline = Instant::now() + MAX_WAIT;
        while operation.Status()? == AsyncStatus::Started {
            if stop.load(Ordering::Acquire) || Instant::now() >= deadline {
                let _ = operation.Cancel();
                return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
                    0x800705B4_u32 as i32,
                )));
            }
            thread::sleep(Duration::from_millis(20));
        }
        let mut connected = Self {
            manager: operation.GetResults()?,
            sessions_token: None,
            current_token: None,
            tracked: Vec::new(),
        };
        let wake = signal.clone();
        connected.sessions_token = Some(connected.manager.SessionsChanged(
            &TypedEventHandler::new(move |_, _| {
                let _ = wake.try_send(());
                Ok(())
            }),
        )?);
        let wake = signal.clone();
        connected.current_token = Some(connected.manager.CurrentSessionChanged(
            &TypedEventHandler::new(move |_, _| {
                let _ = wake.try_send(());
                Ok(())
            }),
        )?);
        Ok(connected)
    }

    fn reconcile(
        &mut self,
        origin: Instant,
        signal: &mpsc::SyncSender<()>,
        next_key: &mut u64,
        previous: &[SessionSnapshot],
    ) -> Result<Vec<SessionSnapshot>> {
        let current = self
            .manager
            .GetCurrentSession()
            .ok()
            .and_then(|session| session.cast::<IUnknown>().ok());
        let sessions = self.manager.GetSessions()?;
        let mut active = Vec::new();
        for index in 0..sessions.Size()?.min(LIMIT_SESSIONS) {
            let Ok(session) = sessions.GetAt(index) else {
                continue;
            };
            let Ok(identity) = session.cast::<IUnknown>() else {
                continue;
            };
            if let Some(old) = self.tracked.iter().position(|old| old.identity == identity) {
                active.push(self.tracked.swap_remove(old));
            } else if let Ok(new) = Tracked::new(session, identity, *next_key, signal) {
                *next_key += 1;
                active.push(new);
            }
        }
        self.tracked = active;
        let snapshots = self
            .tracked
            .iter_mut()
            .filter_map(|tracked| {
                tracked.update_metadata(signal);
                let mut snapshot = tracked.snapshot(current.as_ref(), origin).ok()?;
                if let Some(old) = previous.iter().find(|old| old.key == snapshot.key) {
                    if snapshot.observation.same_sample(old.observation) {
                        snapshot.observation = old.observation;
                    }
                }
                Some(snapshot)
            })
            .collect();
        Ok(snapshots)
    }

    fn poll_timelines(&self, sessions: &mut [SessionSnapshot], origin: Instant) -> bool {
        let mut changed = false;
        for snapshot in sessions.iter_mut().filter(|snapshot| can_poll(snapshot)) {
            let Some(tracked) = self.tracked.iter().find(|track| track.key == snapshot.key) else {
                continue;
            };
            let previous = snapshot.observation;
            if let Ok(next) = tracked.read_timeline(previous.playback, previous.rate, origin) {
                if !next.same_sample(previous) {
                    snapshot.observation = next;
                    changed = true;
                }
            }
        }
        changed
    }
}

impl Drop for Connected {
    fn drop(&mut self) {
        self.tracked.clear();
        if let Some(token) = self.sessions_token {
            let _ = self.manager.RemoveSessionsChanged(token);
        }
        if let Some(token) = self.current_token {
            let _ = self.manager.RemoveCurrentSessionChanged(token);
        }
    }
}

fn run(
    origin: Instant,
    output: &watch::Sender<MediaSnapshot>,
    signal: &mpsc::SyncSender<()>,
    receive: &mpsc::Receiver<()>,
    stop: &AtomicBool,
    reload: &AtomicBool,
    requests: &mpsc::Receiver<Request>,
) {
    let mut delay = Duration::from_secs(1);
    let mut next_key = 1;
    while !stop.load(Ordering::Acquire) {
        let result = Connected::connect(signal, stop).and_then(|mut source| {
            let mut sessions = source.reconcile(origin, signal, &mut next_key, &[])?;
            output.send_replace(MediaSnapshot {
                sessions: sessions.clone(),
                error: None,
            });
            delay = Duration::from_secs(1);
            while !stop.load(Ordering::Acquire) && !reload.swap(false, Ordering::AcqRel) {
                let now = Instant::now();
                let pending = source.tracked.iter().filter_map(Tracked::deadline).min();
                let poll = sessions.iter().any(can_poll).then_some(now + TIMELINE_POLL);
                let event = match pending.into_iter().chain(poll).min() {
                    Some(deadline) => receive
                        .recv_timeout(deadline.saturating_duration_since(now))
                        .is_ok(),
                    None => receive.recv().is_ok(),
                };
                if stop.load(Ordering::Acquire) || reload.swap(false, Ordering::AcqRel) {
                    break;
                }
                let changed = if event || pending.is_some_and(|deadline| Instant::now() >= deadline)
                {
                    let next = source.reconcile(origin, signal, &mut next_key, &sessions)?;
                    let changed = next != sessions;
                    sessions = next;
                    changed
                } else {
                    source.poll_timelines(&mut sessions, origin)
                };
                while let Ok(req) = requests.try_recv() {
                    let d = &req.data;
                    let mut reply =
                        serde_json::json!({"action":"handoffResult","token":d["token"],"ok":false});
                    if req.sent.elapsed() < Duration::from_secs(3) && !req.reply.is_closed() {
                        if let Some(t) = source.tracked.iter().find(|t| {
                            Some(t.key) == d["key"].as_u64()
                                && t.properties.title == d["title"]
                                && t.properties.artist == d["artist"]
                        }) {
                            if let Some(ms) = t.handoff(
                                origin,
                                d["resume"] == true,
                                d["position"].as_i64().unwrap_or(0),
                            ) {
                                reply["ok"] = true.into();
                                reply["position"] = ms.into();
                            }
                        }
                    }
                    let _ = req.reply.send(reply);
                }
                if changed {
                    output.send_replace(MediaSnapshot {
                        sessions: sessions.clone(),
                        error: None,
                    });
                }
            }
            Ok(())
        });
        if let Err(error) = result {
            output.send_replace(MediaSnapshot {
                sessions: Vec::new(),
                error: Some(format!("SMTC: {error}")),
            });
            let _ = receive.recv_timeout(delay);
            delay = (delay * 2).min(Duration::from_secs(30));
        }
    }
}

fn can_poll(snapshot: &SessionSnapshot) -> bool {
    matches!(
        snapshot.observation.playback,
        Playback::Playing | Playback::Paused
    )
}

fn bounded(value: String) -> String {
    value.chars().take(512).collect()
}

#[cfg(test)]
mod transfer_tests {
    use super::*;
    fn track() -> SessionSnapshot {
        SessionSnapshot {
            key: 4,
            aumid: "SpotifyAB.SpotifyMusic!Spotify".into(),
            is_current: true,
            metadata: Metadata {
                title: "Song".into(),
                artist: "Band".into(),
                ..Default::default()
            },
            accent_color: None,
            observation: Observation {
                position_ms: 14000,
                start_ms: 0,
                end_ms: 95000,
                playback: Playback::Playing,
                rate: Some(1.0),
                updated_unix_ms: 1200,
                received_unix_ms: 2900,
                received_mono_ms: 0,
            },
        }
    }
    #[test]
    fn pause_clock_uses_frozen_position() {
        let mut t = track();
        let origin = Instant::now();
        assert!((15700..15800).contains(&position(t.observation, origin).unwrap()));
        t.observation.playback = Playback::Paused;
        assert_eq!(position(t.observation, origin), Some(14000));
        assert!(external(&t, origin).is_none());
    }
    #[test]
    fn transfer_sources_and_incomplete_metadata() {
        let mut t = track();
        for (name, service) in [
            ("Spotify.exe", "Spotify"),
            ("SoundCloud", "SoundCloud"),
            ("MSEdge", "browser"),
        ] {
            t.aumid = name.into();
            assert_eq!(external(&t, Instant::now()).unwrap()["service"], service);
        }
        t.aumid = "Lyrics CLI".into();
        assert!(external(&t, Instant::now()).is_none());
        t.aumid = "Spotify".into();
        t.metadata.artist.clear();
        assert!(external(&t, Instant::now()).is_none());
        t.metadata.artist = "Band".into();
        t.observation.end_ms = 0;
        assert!(external(&t, Instant::now()).is_none());
    }
}
