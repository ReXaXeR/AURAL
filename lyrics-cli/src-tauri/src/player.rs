//! Reads the Linkbox process through a private, per-launch Windows pipe.
//! The media clock goes directly to the existing lyrics controller.
use crate::{
    app::{self, Message},
    bridge::{self, BridgeState},
    protocol::SettingsAction,
};
use crossterm::{
    cursor,
    event::{self, Event, KeyCode as Key, KeyEventKind, KeyModifiers},
    execute, queue,
    style::{Color, Print, ResetColor, SetBackgroundColor as Bg, SetForegroundColor as Fg},
    terminal::{self, Clear, ClearType},
};
use serde_json::{json, Value as V};
use std::{
    env, fs,
    io::{self, Write},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{mpsc, watch},
};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};
use windows::Win32::System::Console::AllocConsole;

#[path = "console_settings.rs"]
mod console_settings;
use std::sync::atomic::{AtomicBool, Ordering};
static OPEN_SETTINGS: AtomicBool = AtomicBool::new(false);

pub fn open_settings(app: &AppHandle) {
    use windows::Win32::{System::Console::GetConsoleWindow, UI::WindowsAndMessaging::*};
    OPEN_SETTINGS.store(true, Ordering::Release);
    if !app.state::<Player>().started.load(Ordering::Acquire) {
        start(app.clone());
    }
    unsafe {
        let hwnd = GetConsoleWindow();
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
    }
}

pub(crate) static TRAY: std::sync::OnceLock<mpsc::UnboundedSender<V>> = std::sync::OnceLock::new();

pub fn taskbar_action(index: usize) {
    let command = match index {
        0 => json!({"action":"seek","value":"-10"}),
        1 => json!({"action":"prev"}),
        2 => json!({"action":"toggle"}),
        3 => json!({"action":"next"}),
        4 => json!({"action":"seek","value":"10"}),
        _ => return,
    };
    if let Some(tx) = TRAY.get() {
        let _ = tx.send(command);
    }
}

pub fn tray_hover(phase: &str) {
    if let Some(tx) = TRAY.get() {
        let _ = tx.send(json!({"action":"trayHover","phase":phase}));
    }
}

pub struct Player {
    pub media: watch::Receiver<crate::smtc::MediaSnapshot>,
    pub remote: crate::smtc::Remote,
    pub origin: Instant,
    pub bridge: watch::Sender<Option<BridgeState>>,
    pub started: std::sync::atomic::AtomicBool,
}
pub fn start(app: AppHandle) {
    let player = app.state::<Player>();
    if player
        .started
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return app::show_settings(&app);
    }
    let origin = player.origin;
    let media = player.media.clone();
    let remote = player.remote.clone();
    let bridge = player.bridge.clone();
    let sender = app.state::<app::Services>().sender.clone();
    unsafe {
        let _ = AllocConsole();
    }
    thread::spawn(move || {
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = TRAY.set(tx.clone());
        let (out, inbox) = std::sync::mpsc::channel();
        let controller = sender.clone();
        let reply = tx.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = engine(
                rx,
                out.clone(),
                origin,
                bridge,
                controller,
                media,
                remote,
                reply,
            )
            .await
            {
                let _ =
                    out.send(json!({"event":"notice","text":format!("Ошибка аудиодвижка · {e}")}));
            }
        });
        let result = ui(&app, &sender, tx, inbox);
        let _ = execute!(
            io::stdout(),
            ResetColor,
            terminal::EnableLineWrap,
            cursor::Show,
            terminal::LeaveAlternateScreen
        );
        let _ = terminal::disable_raw_mode();
        if let Err(err) = result {
            eprintln!("Консоль · {err}");
            thread::sleep(Duration::from_secs(3));
        }
        let _ = sender.blocking_send(Message::Shutdown);
    });
}

async fn engine(
    mut rx: mpsc::UnboundedReceiver<V>,
    out: std::sync::mpsc::Sender<V>,
    origin: Instant,
    bridge: watch::Sender<Option<BridgeState>>,
    controller: mpsc::Sender<Message>,
    media: watch::Receiver<crate::smtc::MediaSnapshot>,
    remote: crate::smtc::Remote,
    reply: mpsc::UnboundedSender<V>,
) -> io::Result<()> {
    let exe = env::current_exe()?
        .with_file_name("runtime")
        .join("AURAL.exe");
    let exe = if exe.is_file() {
        exe
    } else {
        exe.with_file_name("electron.exe")
    };
    if !exe.is_file() {
        return Err(io::Error::other(
            "Распакуйте архив целиком, рядом нужна папка runtime",
        ));
    }
    let data =
        std::path::PathBuf::from(env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?)
            .join("lyrics-cli")
            .join("Player");
    fs::create_dir_all(&data)?;
    let key = format!(
        "{:?}",
        windows::core::GUID::new().map_err(io::Error::other)?
    );
    let path = format!(r"\\.\pipe\lyrics-cli-{key}");
    let mut child = Command::new(&exe)
        .current_dir(exe.parent().unwrap())
        .env("LBX_CLI", &key)
        .env("LBX_DATA", &data)
        .env_remove("LBX_CACHE")
        .env_remove("LBX_HUB")
        .env_remove("LBX_SHOT")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let begin = Instant::now();
    let client = loop {
        match tokio::net::windows::named_pipe::ClientOptions::new().open(&path) {
            Ok(pipe) => break pipe,
            Err(e) if begin.elapsed().as_secs() >= 25 => return Err(e),
            Err(_) => {
                if child.try_wait()?.is_some() {
                    return Err(io::Error::other("Движок завершился при запуске"));
                }
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
        }
    };
    let (reader, mut writer) = tokio::io::split(client);
    let mut lines = BufReader::new(reader).lines();
    let mut active = false;
    let mut ready = false;
    let mut polling = tokio::time::interval(Duration::from_millis(500));
    polling.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut had_external = false;
    loop {
        tokio::select! {
            _=polling.tick(),if ready=>{
                let tracks:Vec<_>=media.borrow().sessions.iter().filter_map(|t|crate::smtc::external(t,origin)).collect();
                if !tracks.is_empty()||had_external{
                    had_external=!tracks.is_empty();
                    let msg=json!({"action":"external","tracks":tracks});
                    writer.write_all(format!("{msg}\n").as_bytes()).await?;
                }
            }
            line=lines.next_line()=>{
                let Some(line)=line? else { break };
                let Ok(data)=serde_json::from_str::<V>(&line) else{ continue };
                if data["event"]=="ready"{ready=true;}
                if data["event"]=="handoff"{
                    remote.request(data,reply.clone());continue;
                }
                if data["event"]=="themes" {
                    if let Ok(color)=serde_json::from_value::<[u8;3]>(data["overlay"].clone()){
                        let _=controller.send(Message::PlayerAccent(color)).await;
                    }
                }
                if data["event"]=="cover" {
                    let pixels=s(&data["rgb"]);
                    if !pixels.is_empty() && (pixels.len()!=96*96*6 || !pixels.bytes().all(|c|c.is_ascii_hexdigit())) {continue;}
                    let _=controller.send(Message::Artwork(format!("linkbox:{}",s(&data["id"])),pixels.to_owned(),data["show"]==true)).await;
                }
                if let Some(sample)=data.get("sample") {
                    let playing=sample["playing"]==true;
                    if playing || active {
                        let _=bridge::publish(sample.to_string().as_bytes(),origin,&bridge);
                        active=playing;
                    }
                }
                if out.send(data).is_err(){break;}
            }
            cmd=rx.recv()=>{
                let Some(cmd)=cmd else{ break };
                writer.write_all(format!("{cmd}\n").as_bytes()).await?;
            }
        }
    }
    Ok(())
}

fn s(x: &V) -> &str {
    x.as_str().unwrap_or("")
}
fn num(x: &V) -> usize {
    x.as_f64().unwrap_or(0.) as usize
}
fn visible_state_changed(old: &V, next: &V) -> bool {
    const FIELDS: [&str; 7] = [
        "id", "volume", "repeat", "shuffle", "wave", "loading", "count",
    ];
    const SAMPLE: [&str; 4] = ["playing", "title", "artist", "durationMs"];
    FIELDS.iter().any(|key| old[*key] != next[*key])
        || SAMPLE
            .iter()
            .any(|key| old["sample"][*key] != next["sample"][*key])
        || num(&old["sample"]["positionMs"]) / 1000 != num(&next["sample"]["positionMs"]) / 1000
}
fn clock(t: usize) -> String {
    format!("{}:{:02}", t / 60, t % 60)
}
fn crop(input: &str, w: usize) -> String {
    let mut x = 0;
    let mut res = String::new();
    for c in input.chars().filter(|c| !c.is_control()) {
        x += c.width().unwrap_or(0);
        if x > w {
            break;
        }
        res.push(c);
    }
    res
}
fn pad(input: &str, w: usize) -> String {
    let mut res = crop(input, w);
    res.push_str(&" ".repeat(w.saturating_sub(res.width())));
    res
}
// In the Windows terminal a half block provides two independently colored
// pixels. Inverse mapping keeps the circle centered throughout a revolution.
#[derive(Default)]
struct Record {
    background: [u8; 3],
    id: String,
    rgb: Vec<u8>,
    geometry: Option<(usize, usize, usize)>,
    at: Option<Instant>,
    seconds: f64,
    rate: f64,
}
impl Record {
    fn picture(&mut self, data: &V) {
        self.id = s(&data["id"]).to_string();
        self.rgb = s(&data["rgb"])
            .as_bytes()
            .chunks_exact(2)
            .filter_map(|chunk| u8::from_str_radix(std::str::from_utf8(chunk).ok()?, 16).ok())
            .collect();
    }
    fn clock(&mut self, sample: &V) {
        self.at = Some(Instant::now());
        self.seconds = num(&sample["positionMs"]) as f64 / 1000.;
        self.rate = if sample["playing"] == true {
            sample["playbackRate"].as_f64().unwrap_or(1.)
        } else {
            0.
        };
    }
    fn pixel(&self, x: f64, y: f64, sn: f64, cs: f64) -> [u8; 3] {
        let r = x * x + y * y;
        if r > 1.0 {
            return self.background;
        }
        if r > 0.94 {
            return [77, 108, 119];
        }
        if r < 0.006 {
            return [12, 19, 30];
        }
        if r < 0.013 {
            return [211, 238, 230];
        }
        let u = (47.5 + 48.0 * (cs * x + sn * y)).clamp(0., 94.999);
        let v = (47.5 + 48.0 * (cs * y - sn * x)).clamp(0., 94.999);
        let base = (v as usize * 96 + u as usize) * 3;
        let (a, b) = (u.fract(), v.fract());
        std::array::from_fn(|ch| {
            let p = |offset: usize| self.rgb[base + offset + ch] as f64;
            ((1. - b) * ((1. - a) * p(0) + a * p(3)) + b * ((1. - a) * p(288) + a * p(291))) as u8
        })
    }
    fn render(&self, buf: &mut Vec<u8>) -> io::Result<()> {
        let Some((left, top, d)) = self.geometry else {
            return Ok(());
        };
        if self.rgb.len() != 96 * 96 * 3 {
            return Ok(());
        }
        let t =
            self.seconds + self.rate * self.at.map_or(0., |at| at.elapsed().as_secs_f64().min(1.));
        let (sn, cs) = (t * std::f64::consts::TAU / 12.).sin_cos();
        let axis = |i: usize| (2. * i as f64 + 1.) / d as f64 - 1.;
        for row in 0..d / 2 {
            queue!(buf, cursor::MoveTo(left as u16, (top + row) as u16))?;
            for x in 0..d {
                let [r, g, b] = self.pixel(axis(x), axis(row * 2), sn, cs);
                let [l, m, n] = self.pixel(axis(x), axis(row * 2 + 1), sn, cs);
                write!(buf, "\x1b[38;2;{r};{g};{b};48;2;{l};{m};{n}m▀")?;
            }
            queue!(buf, ResetColor)?;
        }
        Ok(())
    }
}
#[derive(Clone, Copy, serde::Deserialize)]
struct Palette {
    bg: [u8; 3],
    text: [u8; 3],
    dim: [u8; 3],
    accent: [u8; 3],
    info: [u8; 3],
}
impl Default for Palette {
    fn default() -> Self {
        Self {
            bg: [12, 19, 30],
            text: [234, 241, 249],
            dim: [141, 161, 185],
            accent: [95, 232, 192],
            info: [246, 196, 111],
        }
    }
}
fn rgb([r, g, b]: [u8; 3]) -> Color {
    Color::Rgb { r, g, b }
}
#[derive(serde::Deserialize)]
struct OptionRow {
    id: String,
    name: String,
    colors: [Palette; 3],
}
#[derive(Default, serde::Deserialize)]
struct Themes {
    hue: usize,
    list: Vec<OptionRow>,
    index: usize,
    mode: usize,
}
#[derive(Default, Clone, Copy)]
struct Choice {
    hue: usize,
    theme: usize,
    mode: usize,
}
const MODES: [&str; 3] = ["Тёмный", "Светлый", "Чёрный"];
#[derive(Default)]
struct Screen {
    overlay: Option<console_settings::Menu>,
    themes: Themes,
    spectrum: Vec<[Palette; 3]>,
    preview: Option<Choice>,
    disc: Record,
    rows: V,
    now: V,
    selected: usize,
    top: usize,
    message: String,
    typing: String,
    destination: usize,
    input: String,
    help: bool,
    bindings: V,
    bind_index: Option<usize>,
    recording: bool,
    page: usize,
    ready: bool,
}
impl Screen {
    fn saved(&self) -> Choice {
        Choice {
            hue: self.themes.hue,
            theme: self.themes.index,
            mode: self.themes.mode,
        }
    }
    fn colors(&self, c: Choice) -> Palette {
        if c.hue != self.themes.hue
            && self
                .themes
                .list
                .get(c.theme)
                .is_some_and(|p| p.id == "custom")
        {
            if let Some(p) = self.spectrum.get(c.hue / 5) {
                return p[c.mode];
            }
        }
        self.themes
            .list
            .get(c.theme)
            .map_or_else(Palette::default, |p| p.colors[c.mode])
    }
    fn theme_key(&mut self, k: Key) -> Option<(&'static str, String)> {
        let n = self.themes.list.len();
        let c = self.preview.as_mut()?;
        match k {
            Key::Up => c.theme = (c.theme + n - 1) % n,
            Key::Down => c.theme = (c.theme + 1) % n,
            Key::Left => c.mode = (c.mode + 2) % 3,
            Key::Right => c.mode = (c.mode + 1) % 3,
            Key::Char(key @ '1'..='9') if (key as usize - '1' as usize) < n => {
                c.theme = key as usize - '1' as usize
            }
            Key::Esc | Key::F(9) => self.preview = None,
            Key::Char('+' | '=' | '-') => {
                c.theme = self.themes.list.iter().position(|p| p.id == "custom")?;
                let delta = if k == Key::Char('-') { 71 } else { 1 };
                c.hue = ((c.hue / 5 + delta) % 72) * 5;
            }
            Key::Enter => {
                let id = &self.themes.list[c.theme].id;
                let value = if id == "custom" {
                    format!("custom/{}/{}", c.mode, c.hue)
                } else {
                    format!("{id}/{}", c.mode)
                };
                self.preview = None;
                self.message = "Сохраняю тему…".into();
                return Some(("theme", value));
            }
            _ => {}
        }
        None
    }
    fn len(&self) -> usize {
        self.rows["rows"].as_array().map_or(0, Vec::len)
    }
    fn receive(&mut self, d: V) -> bool {
        let mut redraw = true;
        match s(&d["event"]) {
            "spectrum" => {
                if let Ok(v) = serde_json::from_value::<Vec<[Palette; 3]>>(d["colors"].clone()) {
                    if v.len() == 72 {
                        self.spectrum = v;
                    }
                }
            }
            "themes" => {
                if let Ok(t) = serde_json::from_value::<Themes>(d) {
                    if t.mode < 3 && t.index < t.list.len() && t.list.len() <= 9 {
                        if self.preview.is_some_and(|c| c.theme >= t.list.len()) {
                            self.preview = None;
                        }
                        self.themes = t;
                    }
                }
            }
            "state" => {
                redraw = visible_state_changed(&self.now, &d);
                self.disc.clock(&d["sample"]);
                self.now = d;
            }
            "cover" => self.disc.picture(&d),
            "rows" => {
                if d["reset"] == true {
                    if self.typing == "playlist" {
                        self.typing.clear();
                        self.input.clear();
                    }
                    self.selected = num(&d["at"]);
                    self.top = 0;
                    self.message.clear();
                }
                self.rows = d;
                self.selected = self.selected.min(self.len().saturating_sub(1));
            }
            "ready" => {
                self.ready = true;
                self.message = "F1  Все клавиши     F3  Вставить из буфера     F4  Spotify".into();
            }
            "bindings" => {
                self.message = s(&d["text"]).into();
                self.bindings = d;
            }
            "notice" => self.message = s(&d["text"]).into(),
            "paste" => {
                if self.typing.is_empty() {
                    self.typing = "input".into();
                }
                self.input.push_str(s(&d["value"]).trim());
            }
            _ => {}
        }
        redraw
    }
    fn draw(&mut self) -> io::Result<()> {
        self.draw_to(terminal::size()?, io::stdout().lock())
    }
    fn draw_to(&mut self, (cw, ch): (u16, u16), mut out: impl Write) -> io::Result<()> {
        // Selection and theme previews need RGB even when the launcher sets NO_COLOR.
        crossterm::style::force_color_output(true);
        let (w, h) = (usize::from(cw), usize::from(ch));
        self.disc.geometry = None;
        if w < 48 || h < 15 {
            return execute!(
                out,
                cursor::MoveTo(0, 0),
                Clear(ClearType::All),
                Print("Увеличьте окно до 48 × 15")
            );
        }
        let choice = self.preview.unwrap_or_else(|| self.saved());
        let colors = self.colors(choice);
        self.disc.background = colors.bg;
        let [mint, dim, white, ink, gold] = [
            colors.accent,
            colors.dim,
            colors.text,
            colors.bg,
            colors.info,
        ]
        .map(rgb);
        let mut buf = Vec::<u8>::new();
        let mut y = 0;
        let mut line = |fg, bg, text: String| -> io::Result<()> {
            queue!(
                buf,
                cursor::MoveTo(0, y),
                Bg(bg),
                Fg(fg),
                Print(pad(&text, w)),
                ResetColor
            )?;
            y += 1;
            Ok(())
        };
        if let Some(menu) = &self.overlay {
            menu.draw(w, h, [mint, dim, white, ink, gold], line)?;
            out.write_all(&buf)?;
            return out.flush();
        }
        let now = &self.now;
        let sample = &now["sample"];
        let playing = sample["playing"] == true;
        let status = if !self.ready {
            "ЗАПУСК"
        } else if now["loading"] == true {
            "ЗАГРУЗКА"
        } else if playing {
            "ИГРАЕТ"
        } else if s(&now["id"]).is_empty() {
            "ГОТОВ"
        } else {
            "ПАУЗА"
        };
        let pos = num(&sample["positionMs"]) / 1000;
        let dur = num(&sample["durationMs"]) / 1000;
        let track = if s(&now["id"]).is_empty() {
            "Выберите трек".into()
        } else {
            format!("{}  ·  {}", s(&sample["title"]), s(&sample["artist"]))
        };
        let repeat = match s(&now["repeat"]) {
            "one" => "трек",
            "all" => "все",
            _ => "выкл",
        };
        let opts = format!(
            "Звук {}%   Повтор {}{}{}",
            num(&now["volume"]),
            repeat,
            if now["shuffle"] == true {
                "   Микс"
            } else {
                ""
            },
            if now["wave"] == true {
                "   Волна"
            } else {
                ""
            }
        );
        line(
            mint,
            ink,
            format!("  LYRICS / CLI     {}     {}", status, opts),
        )?;
        line(white, ink, format!("  {track}"))?;
        let size = w - 20;
        let part = (size * pos / dur.max(1)).min(size);
        line(
            mint,
            ink,
            format!(
                "  {:>5}  {}{}  {}",
                clock(pos),
                "━".repeat(part),
                "─".repeat(size - part),
                clock(dur)
            ),
        )?;
        line(dim, ink, "".into())?;
        line(
            white,
            ink,
            if self.bind_index.is_some() {
                format!(
                    "  ГОРЯЧИЕ КЛАВИШИ    ·    {}",
                    if self.bindings["on"] == true {
                        "Включены"
                    } else {
                        "Выключены"
                    }
                )
            } else if self.preview.is_some() {
                format!(
                    "  ТЕМЫ    {}    ‹ {} фон ›",
                    self.themes.list[choice.theme].name, MODES[choice.mode]
                )
            } else if self.help {
                "  КЛАВИШИ     F1 / Esc  вернуться".into()
            } else {
                format!(
                    "  {}   ·   {} / {}",
                    s(&self.rows["label"]),
                    if self.len() > 0 { self.selected + 1 } else { 0 },
                    self.len()
                )
            },
        )?;
        // Five rows above and five below the list. Wrapping is disabled so
        // writing the last cell cannot scroll the top row off the screen.
        self.page = h - 10;
        let mut list_width = w;
        if !self.help
            && self.bind_index.is_none()
            && self.disc.id == s(&now["id"])
            && self.disc.rgb.len() == 96 * 96 * 3
            && self.page >= 6
            && w >= 60
        {
            let d = (self.page * 2).min(38).min((w - 39) / 2 * 2);
            self.disc.geometry = Some((w - d - 1, 5 + (self.page - d / 2) / 2, d));
            list_width = w - d - 4;
        }
        self.top = self
            .top
            .min(self.selected)
            .max((self.selected + 1).saturating_sub(self.page));
        let help = [
            "/ или F2    Поиск, ссылка или полный путь к файлу",
            "F3          Вставить из буфера, затем Enter",
            "F4          Spotify · вход или импорт архива",
            "F5 / F6     Импорт в браузере / настройки оверлея",
            "F7 / F8     Настроить клавиши / обложка поверх окон",
            "F9 / F10    Темы / настройки в браузере",
            "Ctrl+Alt+↑↓ Громкость плеера ±5% из любой программы",
            "1 2 3       Библиотека / избранное / плейлисты",
            "4 5 6       Очередь / история / на диске",
            "↑ ↓ Enter   Выбрать и открыть плейлист или включить трек",
            "/ 123       В открытом плейлисте выбрать песню №123",
            "Пробел      Пауза / продолжить",
            "← →   + −   Перемотка 10 с / громкость",
            "N B         Следующий / предыдущий",
            "L A E       Лайк / сохранить / в очередь",
            "P D         Добавить в плейлист / скачать",
            "S R W       Перемешать / повтор / автоволна",
            "O           Оверлей · глобально Ctrl+Alt+H",
            "Q           Выйти из плеера",
            "Поиск       yt: YouTube   sc: SoundCloud",
            "            text: по словам   lib: в библиотеке",
        ];
        let empty = [
            "",
            "  /   Найти песню или вставить ссылку",
            "  F3  Вставить ссылку или путь из буфера",
            "  F4  Импортировать музыку из Spotify",
        ];
        for offset in 0..self.page {
            let i = self.top + offset;
            if let Some(current) = self.bind_index {
                let j = current.saturating_sub(self.page - 1) + offset;
                let item = &self.bindings["list"][j];
                if item.is_null() {
                    line(dim, ink, String::new())?;
                } else {
                    let key = if j == current && self.recording {
                        "Нажмите сочетание"
                    } else if s(&item["acc"]).is_empty() {
                        "—"
                    } else {
                        s(&item["acc"])
                    };
                    let text = format!(
                        "  {}  {}  {}{}",
                        j + 1,
                        pad(s(&item["name"]), 24),
                        key,
                        if s(&item["err"]).is_empty() {
                            ""
                        } else {
                            " · занято"
                        }
                    );
                    if current == j {
                        line(ink, mint, text)?;
                    } else {
                        line(white, ink, text)?;
                    }
                }
            } else if self.preview.is_some() {
                let j = choice.theme.saturating_sub(self.page - 1) + offset;
                if let Some(theme) = self.themes.list.get(j) {
                    let swatch = rgb(self.colors(Choice { theme: j, ..choice }).accent);
                    let active = choice.theme == j;
                    let marker = if active { "›" } else { " " };
                    let saved = if j == self.themes.index
                        && choice.mode == self.themes.mode
                        && (theme.id != "custom" || choice.hue == self.themes.hue)
                    {
                        "  ✓"
                    } else {
                        ""
                    };
                    let item = format!("  {marker}  {}    ●   {}{saved}", j + 1, theme.name);
                    if active {
                        line(ink, swatch, pad(&item, list_width))?;
                    } else {
                        line(swatch, ink, item)?;
                    }
                } else {
                    line(dim, ink, String::new())?;
                }
            } else if self.help {
                line(
                    dim,
                    ink,
                    help.get(offset).map_or(String::new(), |t| format!("  {t}")),
                )?;
            } else if self.len() == 0 {
                line(dim, ink, empty.get(offset).unwrap_or(&"").to_string())?;
            } else if i >= self.len() {
                line(dim, ink, String::new())?;
            } else {
                let t = &self.rows["rows"][i];
                let active = t["id"] == now["id"];
                let mark = if active {
                    "▶"
                } else if t["liked"] == true {
                    "♥"
                } else {
                    " "
                };
                let end = if t["list"] == true {
                    "→".into()
                } else if num(&t["duration"]) == 0 {
                    "".into()
                } else {
                    clock(num(&t["duration"]))
                };
                let tw = (list_width - 20) * 55 / 100;
                let row = format!(
                    " {mark} {:>4}  {}  {}  {:>5}",
                    i + 1,
                    pad(s(&t["title"]), tw),
                    pad(s(&t["artist"]), list_width - 20 - tw),
                    end
                );
                if i == self.selected {
                    line(ink, mint, pad(&row, list_width))?;
                } else {
                    line(if active { mint } else { white }, ink, row)?;
                }
            }
        }
        line(dim, ink, "─".repeat(w))?;
        if self.bind_index.is_some() {
            line(gold, ink, format!("  {}", self.message))?;
            line(
                white,
                ink,
                "  ↑ ↓ Выбрать    Enter Задать сочетание    Del Убрать".into(),
            )?;
            line(
                dim,
                ink,
                "  Пробел Включить или выключить горячие клавиши".into(),
            )?;
            line(mint, ink, "  Esc Отмена / назад    F7 Закрыть".into())?;
            out.write_all(&buf)?;
            return out.flush();
        }
        if let Some(c) = self.preview {
            let hint = match self.themes.list[c.theme].id.as_str() {
                "cover" => "Акцент меняется вместе с обложкой трека",
                "custom" => "Свой цвет · шаг 5 градусов",
                _ => "Предпросмотр · музыка продолжает играть",
            };
            line(gold, ink, format!("  {hint}"))?;
            line(
                white,
                ink,
                "  ↑ ↓  Цвет       ← →  Фон       1–9  Палитра".into(),
            )?;
            line(dim, ink, format!("  − / +  Свой оттенок   {}°", c.hue))?;
            line(mint, ink, "  Enter  Сохранить    Esc  Отменить".into())?;
            self.disc.render(&mut buf)?;
            out.write_all(&buf)?;
            return out.flush();
        }
        if self.typing.is_empty() {
            line(gold, ink, format!("  {}", self.message))?;
        } else {
            let name = if self.typing == "playlist" {
                "Новый плейлист"
            } else {
                "Запрос"
            };
            let tail: String = self
                .input
                .chars()
                .rev()
                .take(w - 17)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            if self.typing == "playlist" && self.input.is_empty() && self.destination > 0 {
                let dst = &self.rows["destinations"][self.destination - 1];
                line(
                    gold,
                    ink,
                    format!(
                        "  В плейлист  ‹ {} ›   {} / {}",
                        s(&dst["name"]),
                        self.destination,
                        self.rows["destinations"].as_array().map_or(0, Vec::len)
                    ),
                )?;
            } else {
                line(gold, ink, format!("  {name}  › {tail}▏"))?;
            }
        }
        line(
            dim,
            ink,
            "  1 Библиотека   2 Лайки   3 Плейлисты   4 Очередь   5 История   6 На диске".into(),
        )?;
        line(
            white,
            ink,
            if self.typing.is_empty() {
                "  / Поиск   Enter Играть   Пробел Пауза   L Лайк   P В плейлист   ← → ±10 с".into()
            } else if self.typing == "playlist" {
                "  ↑ ↓ Выбрать   Введите имя для нового   Enter Добавить   Esc Назад".into()
            } else {
                "  Enter Подтвердить    Esc Отмена    F3 Вставить    Ctrl+U Очистить".into()
            },
        )?;
        line(
            mint,
            ink,
            "  F1 Помощь   F9 Темы   F4 Spotify   F5 Импорт   F10 Настройки   F6 Оверлей   F7 Бинды   F8 Обложка   Q Выход"
                .into(),
        )?;
        self.disc.render(&mut buf)?;
        out.write_all(&buf)?;
        out.flush()
    }
}

fn shortcut(code: Key, mods: KeyModifiers) -> Option<String> {
    let mut out = String::new();
    if mods.contains(KeyModifiers::CONTROL) {
        out.push_str("Ctrl+");
    }
    if mods.contains(KeyModifiers::ALT) {
        out.push_str("Alt+");
    }
    if out.is_empty() {
        return None;
    }
    if mods.contains(KeyModifiers::SHIFT) {
        out.push_str("Shift+");
    }
    let k = match code {
        Key::Char(' ') => "Space".to_string(),
        Key::Char(c) if c.is_ascii_alphanumeric() => c.to_ascii_uppercase().to_string(),
        Key::F(n) => format!("F{n}"),
        Key::Up
        | Key::Down
        | Key::Left
        | Key::Right
        | Key::Insert
        | Key::Delete
        | Key::Home
        | Key::End
        | Key::PageUp
        | Key::PageDown
        | Key::Enter
        | Key::Tab => format!("{code:?}"),
        _ => return None,
    };
    Some(out + &k)
}

fn ui(
    app: &AppHandle,
    sender: &mpsc::Sender<Message>,
    tx: mpsc::UnboundedSender<V>,
    inbox: std::sync::mpsc::Receiver<V>,
) -> io::Result<()> {
    terminal::enable_raw_mode()?;
    execute!(
        io::stdout(),
        terminal::SetTitle("Lyrics CLI"),
        terminal::EnterAlternateScreen,
        terminal::DisableLineWrap,
        cursor::Hide,
        Clear(ClearType::All)
    )?;
    let mut screen = Screen::default();
    let mut dirty = true;
    let mut viewport = terminal::size()?;
    let mut frame = Instant::now();
    let mut taskbar_state = None;
    let mut history_refresh = Instant::now();
    loop {
        // Keep the terminal scrollback from growing during long sessions.
        // Clearing the scrollback does not touch the playing track or selection.
        if history_refresh.elapsed() >= Duration::from_secs(300) {
            execute!(io::stdout(), Clear(ClearType::Purge), Clear(ClearType::All))?;
            history_refresh = Instant::now();
            dirty = true;
        }
        loop {
            match inbox.try_recv() {
                Ok(d) => {
                    let cover = d["event"] == "cover";
                    let state = d["event"] == "state";
                    dirty |= screen.receive(d);
                    if cover {
                        let rgb = screen.disc.rgb.clone();
                        let _ = app.run_on_main_thread(move || crate::taskbar::cover(rgb));
                    }
                    if state {
                        let sample = &screen.now["sample"];
                        let status = (
                            sample["playing"] == true,
                            s(&sample["title"]).to_owned(),
                            s(&sample["artist"]).to_owned(),
                        );
                        if taskbar_state.as_ref() != Some(&status) {
                            taskbar_state = Some(status.clone());
                            let _ = app.run_on_main_thread(move || crate::taskbar::update(status));
                        }
                    }
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(_) => {
                    if !screen.ready {
                        screen.draw()?;
                        thread::sleep(Duration::from_secs(7));
                    }
                    return Ok(());
                }
            }
        }
        if OPEN_SETTINGS.swap(false, Ordering::AcqRel) {
            screen.overlay.get_or_insert_with(Default::default);
            dirty = true;
        }
        if let Some(menu) = &mut screen.overlay {
            dirty |= menu.poll(sender);
        }
        // Windows may change the visible rectangle without a buffer resize event.
        let size = terminal::size()?;
        if viewport != size {
            viewport = size;
            screen.disc.geometry = None;
            dirty = true;
        }
        if dirty && !event::poll(Duration::ZERO)? {
            screen.draw()?;
            frame = Instant::now();
            dirty = false;
        }
        if !event::poll(Duration::from_millis(65))? {
            if !dirty
                && screen.disc.geometry.is_some()
                && screen.disc.rate > 0.
                && frame.elapsed() >= Duration::from_millis(60)
            {
                let mut buf = Vec::new();
                screen.disc.render(&mut buf)?;
                let mut output = io::stdout().lock();
                output.write_all(&buf)?;
                output.flush()?;
                frame = Instant::now();
            }
            continue;
        }
        dirty = true;
        let key = match event::read()? {
            Event::Key(k) if k.kind != KeyEventKind::Release => k,
            Event::Resize(..) => {
                execute!(io::stdout(), Clear(ClearType::All))?;
                continue;
            }
            _ => continue,
        };
        if let Some(menu) = &mut screen.overlay {
            if menu.key(key.code, app) {
                screen.overlay = None;
            }
            continue;
        }
        if key.code == Key::F(6) && !screen.recording {
            screen.overlay = Some(Default::default());
            continue;
        }
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let mut value = String::new();
        let action = if let Some(i) = screen.bind_index {
            let n = screen.bindings["list"].as_array().map_or(0, Vec::len);
            let mut command = "hotkeys";
            if key.code == Key::Esc || key.code == Key::F(7) {
                if !screen.recording || key.code == Key::F(7) {
                    screen.bind_index = None;
                }
                screen.recording = false;
                command = "bindCancel";
            } else if screen.recording {
                let Some(acc) = shortcut(key.code, key.modifiers) else {
                    screen.message = "Удерживайте Ctrl или Alt и нажмите клавишу".into();
                    continue;
                };
                value = format!("{i}/{acc}");
                command = "bindSet";
                screen.recording = false;
            } else if n > 0 {
                match key.code {
                    Key::Up => {
                        screen.bind_index = Some((i + n - 1) % n);
                        continue;
                    }
                    Key::Down => {
                        screen.bind_index = Some((i + 1) % n);
                        continue;
                    }
                    Key::Char(' ') => command = "bindToggle",
                    Key::Enter => {
                        screen.recording = true;
                        command = "bindStart";
                    }
                    Key::Delete => {
                        command = "bindSet";
                        value = format!("{i}/");
                    }
                    _ => continue,
                }
            }
            command
        } else if ctrl && key.code == Key::Char('c') {
            break;
        } else if screen.preview.is_some() {
            let Some((command, setting)) = screen.theme_key(key.code) else {
                continue;
            };
            value = setting;
            command
        } else if key.code == Key::F(3) || ctrl && key.code == Key::Char('v') {
            screen.help = false;
            "paste"
        } else if !screen.typing.is_empty() {
            match key.code {
                Key::Esc => {
                    screen.typing.clear();
                    screen.input.clear();
                    continue;
                }
                Key::Up | Key::Down if screen.typing == "playlist" => {
                    let n = screen.rows["destinations"].as_array().map_or(0, Vec::len) + 1;
                    screen.destination =
                        (screen.destination + if key.code == Key::Up { n - 1 } else { 1 }) % n;
                    screen.input.clear();
                    continue;
                }
                Key::Enter
                    if screen.typing == "playlist"
                        && screen.input.is_empty()
                        && screen.destination > 0 =>
                {
                    value =
                        s(&screen.rows["destinations"][screen.destination - 1]["id"]).to_owned();
                    screen.typing.clear();
                    "playlistById"
                }
                Key::Enter => {
                    value = std::mem::take(&mut screen.input);
                    let pl = screen.typing == "playlist";
                    screen.typing.clear();
                    if value.trim().is_empty() {
                        continue;
                    }
                    if pl {
                        "playlist"
                    } else {
                        "input"
                    }
                }
                Key::Backspace => {
                    screen.input.pop();
                    continue;
                }
                Key::Char('u') if ctrl => {
                    screen.input.clear();
                    continue;
                }
                Key::Char(c) if !c.is_control() && screen.input.len() < 8192 => {
                    screen.input.push(c);
                    continue;
                }
                _ => continue,
            }
        } else if screen.help {
            screen.help = false;
            continue;
        } else {
            let code = if let Key::Char(c) = key.code {
                let c = c.to_lowercase().next().unwrap_or(c);
                let k = "йцукенгшщзхъфывапролджэячсмитьбю."
                    .chars()
                    .zip("qwertyuiop[]asdfghjkl;'zxcvbnm,./".chars())
                    .find(|(a, _)| *a == c)
                    .map_or(c, |(_, b)| b);
                Key::Char(k)
            } else {
                key.code
            };
            match code {
                Key::Char('q') => break,
                Key::F(1) | Key::Char('?') => {
                    screen.help = true;
                    continue;
                }
                Key::F(2) | Key::Char('/') | Key::Char('p') => {
                    screen.typing = if code == Key::Char('p') {
                        if screen.len() == 0 || screen.rows["mode"] == "playlists" {
                            screen.message = "Сначала выберите песню".into();
                            continue;
                        }
                        screen.destination = usize::from(
                            screen.rows["destinations"]
                                .as_array()
                                .is_some_and(|v| !v.is_empty()),
                        );
                        "playlist"
                    } else {
                        "input"
                    }
                    .into();
                    continue;
                }
                Key::F(4) => "spotify",
                Key::F(5) => "import",
                Key::F(10) => "settings",
                Key::F(9) | Key::Char('t') => {
                    if !screen.themes.list.is_empty() {
                        screen.preview = Some(screen.saved());
                    } else {
                        screen.message = "Загрузка тем…".into();
                    }
                    continue;
                }
                Key::F(7) => {
                    screen.bind_index = Some(0);
                    "hotkeys"
                }
                Key::F(8) => "disc",
                Key::Char('o') => {
                    let _ = sender.try_send(Message::Action(SettingsAction::Toggle, None));
                    continue;
                }
                Key::Up | Key::PageUp | Key::Home => {
                    screen.selected = screen.selected.saturating_sub(match code {
                        Key::Up => 1,
                        Key::Home => usize::MAX,
                        _ => screen.page,
                    });
                    continue;
                }
                Key::Down | Key::PageDown | Key::End => {
                    screen.selected = (screen.selected
                        + match code {
                            Key::Down => 1,
                            Key::End => screen.len(),
                            _ => screen.page,
                        })
                    .min(screen.len().saturating_sub(1));
                    continue;
                }
                Key::Left | Key::Right => {
                    value = if code == Key::Left { "-10" } else { "10" }.into();
                    "seek"
                }
                Key::Char('-' | '+' | '=') => {
                    value = if code == Key::Char('-') { "-5" } else { "5" }.into();
                    "volume"
                }
                Key::Enter => "enter",
                Key::Char(' ') => "toggle",
                Key::Char('n') => "next",
                Key::Char('b') => "prev",
                Key::Char('1') | Key::Esc => "library",
                Key::Char('2') => "favorites",
                Key::Char('3') => "playlists",
                Key::Char('4') => "queue",
                Key::Char('5') => "history",
                Key::Char('6') => "offline",
                Key::Char('l') => "like",
                Key::Char('a') => "save",
                Key::Char('e') => "enqueue",
                Key::Char('d') => "download",
                Key::Char('r') => "repeat",
                Key::Char('s') => "shuffle",
                Key::Char('w') => "wave",
                _ => continue,
            }
        };
        let _=tx.send(json!({"action":action,"value":value,"index":screen.selected,"version":screen.rows["version"]}));
    }
    let _ = tx.send(json!({"action":"exit"}));
    thread::sleep(Duration::from_millis(160));
    Ok(())
}

#[cfg(test)]
mod record_tests {
    use super::*;
    #[test]
    fn preview_draws_both_theme_background_and_selected_row() {
        let mut screen = Screen::default();
        let mut palette = Palette::default();
        palette.bg = [11, 22, 33];
        palette.accent = [44, 55, 66];
        screen.themes.list.push(OptionRow {
            id: "test".into(),
            name: "Test".into(),
            colors: [palette; 3],
        });
        screen.preview = Some(screen.saved());
        let mut frame = Vec::new();
        screen.draw_to((100, 30), &mut frame).unwrap();
        let frame = String::from_utf8(frame).unwrap();
        assert!(frame.contains("\x1b[48;2;11;22;33m"));
        assert!(frame.contains("\x1b[48;2;44;55;66m"));
        assert!(frame.contains("\x1b[38;2;44;55;66m"));
    }
    #[test]
    fn state_repaints_only_when_visible_values_change() {
        let mut screen = Screen::default();
        let base = json!({"event":"state","id":"a","volume":50,"repeat":"off",
            "shuffle":false,"wave":true,"loading":false,"count":3,
            "sample":{"playing":true,"title":"Song","artist":"Artist",
                "durationMs":180000,"positionMs":1100}});
        assert!(screen.receive(base.clone()));
        let mut next = base.clone();
        next["sample"]["positionMs"] = json!(1800);
        assert!(!screen.receive(next.clone()));
        next["sample"]["positionMs"] = json!(2000);
        assert!(screen.receive(next.clone()));
        next["volume"] = json!(55);
        assert!(screen.receive(next));
    }
    #[test]
    fn overlay_menu_fits_minimum_size_and_replaces_disc() {
        let mut screen = Screen::default();
        screen.overlay = Some(Default::default());
        let mut frame = Vec::new();
        screen.draw_to((48, 15), &mut frame).unwrap();
        let rendered = String::from_utf8(frame).unwrap();
        assert!(rendered.contains("ОВЕРЛЕЙ"));
        assert!(rendered.contains("F6  Плеер"));
        assert!(screen.disc.geometry.is_none());
        screen.overlay = None;
        let mut player = Vec::new();
        screen.draw_to((48, 15), &mut player).unwrap();
        assert!(!String::from_utf8(player).unwrap().contains("F6  Плеер"));
    }

    #[test]
    fn theme_preview_is_reversible_and_commit_uses_the_selected_mode() {
        let mut screen = Screen::default();
        for name in ["mint", "rose", "ocean"] {
            screen.themes.list.push(OptionRow {
                id: name.into(),
                name: name.into(),
                colors: [Palette::default(); 3],
            });
        }
        screen.preview = Some(screen.saved());
        screen.theme_key(Key::Up);
        screen.theme_key(Key::Left);
        assert_eq!(screen.preview.unwrap().theme, 2);
        assert_eq!(screen.preview.unwrap().mode, 2);
        screen.theme_key(Key::Esc);
        assert!(screen.preview.is_none());
        assert_eq!(screen.saved().theme, 0);
        screen.preview = Some(screen.saved());
        screen.theme_key(Key::Char('2'));
        screen.theme_key(Key::Right);
        assert_eq!(
            screen.theme_key(Key::Enter),
            Some(("theme", "rose/1".into()))
        );
        assert!(screen.preview.is_none());
    }

    #[test]
    fn keyboard_hue_wraps_and_is_saved_only_on_enter() {
        let mut s = Screen::default();
        s.themes.list.push(OptionRow {
            id: "custom".into(),
            name: "Свой цвет".into(),
            colors: [Palette::default(); 3],
        });
        s.preview = Some(s.saved());
        assert!(s.theme_key(Key::Char('-')).is_none());
        assert_eq!(s.preview.unwrap().hue, 355);
        assert_eq!(s.saved().hue, 0);
        s.theme_key(Key::Char('+'));
        assert_eq!(s.preview.unwrap().hue, 0);
        s.theme_key(Key::Char('='));
        assert_eq!(
            s.theme_key(Key::Enter),
            Some(("theme", "custom/0/5".into()))
        );
    }

    #[test]
    fn console_shortcuts() {
        assert_eq!(
            shortcut(Key::Up, KeyModifiers::ALT | KeyModifiers::CONTROL).as_deref(),
            Some("Ctrl+Alt+Up")
        );
        assert_eq!(
            shortcut(Key::Char('z'), KeyModifiers::ALT).as_deref(),
            Some("Alt+Z")
        );
        assert_eq!(shortcut(Key::Char('a'), KeyModifiers::NONE), None);
        let mut t = Screen::default();
        t.bind_index = Some(0);
        t.receive(json!({"event":"bindings","on":true,"list":[{"name":"Громче","acc":"Ctrl+Up"}]}));
        let mut b = vec![];
        t.draw_to((90, 20), &mut b).unwrap();
        assert!(String::from_utf8(b).unwrap().contains("Ctrl+Up"));
    }
    #[test]
    fn viewport_fills_every_row_after_resize() {
        let mut screen = Screen::default();
        for (w, h) in [(164, 45), (240, 87), (48, 15), (101, 26)] {
            let mut out = Vec::new();
            screen.draw_to((w, h), &mut out).unwrap();
            let text = String::from_utf8(out).unwrap();
            assert!(text.contains("LYRICS / CLI"));
            assert!(text.contains(&"─".repeat(w as usize)));
            assert_eq!(screen.page + 10, h as usize);
            assert!(text.contains(&format!("\x1b[{h};1H")));
            assert!(!text.contains(&format!("\x1b[{};1H", h + 1)));
        }
    }
    #[test]
    fn cover_rotates_and_pauses() {
        let mut d = Record::default();
        d.picture(&json!({"id":"song","rgb":"ff6043".repeat(96*48)+&"379cf0".repeat(96*48)}));
        d.geometry = Some((55, 7, 34));
        assert_eq!(d.rgb.len(), 96 * 96 * 3);
        let mut before = Vec::new();
        d.render(&mut before).unwrap();
        d.clock(&json!({"positionMs":3000,"playing":false}));
        let mut after = Vec::new();
        d.render(&mut after).unwrap();
        assert_ne!(before, after);
        assert_eq!(d.rate, 0.);
        let mut frozen = Vec::new();
        d.render(&mut frozen).unwrap();
        assert_eq!(after, frozen);
        d.clock(&json!({"positionMs":3000,"playing":true,"playbackRate":1.25}));
        assert_eq!(d.rate, 1.25);
    }
}
