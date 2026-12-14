use super::*;
use crate::{
    ipc::request,
    lyrics::{
        attachments::{Attachment, AttachmentSource},
        directories, lrc,
        lrclib::{LyricsCandidate, TrackQuery},
    },
    protocol::{Renderer, SettingsAction as Action, SettingsSnapshot as State, Visibility},
};
use tokio::sync::oneshot;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Item {
    Visible,
    Scale,
    Opacity,
    Position,
    Source,
    Shift,
    Retry,
    Search,
    File,
    Detach,
    Folder,
    Remove(usize),
    Demo,
    Follow,
    Render,
    Startup,
    Timer,
    Seek,
    Probe(bool),
    Pick(usize),
}
use Item::*;

struct Input {
    kind: Item,
    generation: u64,
    text: String,
}
enum ResultView {
    Updated(Box<State>),
    Found(u64, Vec<LyricsCandidate>),
    Status(String),
}
type Response<T> = oneshot::Receiver<Result<T, String>>;

#[derive(Default)]
pub(super) struct Menu {
    state: Option<Box<State>>,
    refresh: Option<Response<State>>,
    last: Option<Instant>,
    pending: Option<Response<ResultView>>,
    selected: usize,
    input: Option<Input>,
    results: Option<(u64, Vec<LyricsCandidate>)>,
    note: String,
}

fn receive<T>(slot: &mut Option<Response<T>>) -> Option<Result<T, String>> {
    let value = match slot.as_mut()?.try_recv() {
        Ok(v) => v,
        Err(oneshot::error::TryRecvError::Empty) => return None,
        Err(_) => Err("Контроллер недоступен".into()),
    };
    *slot = None;
    Some(value)
}

impl Menu {
    pub(super) fn poll(&mut self, sender: &mpsc::Sender<Message>) -> bool {
        let mut changed = false;
        if let Some(reply) = receive(&mut self.pending) {
            changed = true;
            match reply {
                Ok(ResultView::Updated(state)) => self.state = Some(state),
                Ok(ResultView::Found(g, list)) if !list.is_empty() => {
                    self.results = Some((g, list));
                    self.selected = 0;
                }
                Ok(ResultView::Found(..)) => self.note = "Нет версий с таймингами".into(),
                Ok(ResultView::Status(text)) | Err(text) => self.note = text,
            }
        }
        if let Some(reply) = receive(&mut self.refresh) {
            changed = true;
            match reply {
                Ok(s) => self.state = Some(Box::new(s)),
                Err(e) => self.note = e,
            }
        }
        if changed {
            self.selected = self.selected.min(self.rows().len().saturating_sub(1));
        }
        if self.pending.is_none()
            && self.refresh.is_none()
            && self
                .last
                .is_none_or(|t| t.elapsed() >= Duration::from_millis(500))
        {
            let (tx, rx) = oneshot::channel();
            if sender.try_send(Message::Inspect(tx)).is_ok() {
                self.refresh = Some(rx);
                self.last = Some(Instant::now());
            }
        }
        changed
    }

    fn rows(&self) -> Vec<(Item, String, String)> {
        let Some(s) = &self.state else { return vec![] };
        if let Some((_, list)) = &self.results {
            return list
                .iter()
                .enumerate()
                .map(|(i, c)| (Pick(i), c.label(), String::new()))
                .collect();
        }
        let flag = |b: bool| {
            if b {
                "Вкл".to_owned()
            } else {
                "Выкл".to_owned()
            }
        };
        let mut rows = Vec::new();
        let mut row = |item, name: &str, value: String| rows.push((item, name.to_owned(), value));
        row(Visible, "Показывать текст", flag(s.enabled));
        row(Scale, "Размер", format!("‹ {:.0}% ›", s.scale * 100.));
        row(
            Opacity,
            "Непрозрачность",
            format!("‹ {:.0}% ›", s.opacity * 100.),
        );
        row(
            Position,
            "Положение текста",
            if s.visibility == Visibility::Editing {
                "Готово"
            } else {
                "Настроить"
            }
            .into(),
        );
        row(
            Source,
            "Источник",
            s.pinned_session.clone().unwrap_or_else(|| "Авто".into()),
        );
        row(
            Shift,
            "Сдвиг текста",
            format!("‹ {:+} мс ›", s.user_shift_ms),
        );
        row(Retry, "Найти текст заново", "Enter".into());
        row(Search, "Поиск в LRCLIB", "Enter".into());
        row(File, "Привязать файл .lrc", "Enter".into());
        row(
            Detach,
            "Отвязать текст",
            if s.has_attachment { "Enter" } else { "—" }.into(),
        );
        row(Demo, "Демо", flag(s.demo));
        row(Follow, "Пауза демо с плеером", flag(s.demo_follow_player));
        row(
            Render,
            "Отрисовка",
            if s.renderer == Renderer::Webgl2 {
                "WebGL 2"
            } else {
                "Canvas 2D"
            }
            .into(),
        );
        row(Startup, "Автозапуск Windows", flag(s.autostart));
        row(Probe(false), "Проверить LRCLIB", "Текущий трек".into());
        row(Probe(true), "Проверить LRCLIB", "Пример".into());
        if s.timeline_fallback {
            row(Timer, "Сбросить таймер", "Enter".into());
            row(
                Seek,
                "Таймер",
                format!(
                    "‹ {:.1} с ›",
                    s.predicted_position_ms.unwrap_or_default() / 1000.
                ),
            );
        }
        row(Folder, "Добавить папку LRC", "Enter".into());
        for (i, path) in s.lrc_directories.iter().enumerate() {
            row(Remove(i), path, "Удалить".into());
        }
        rows
    }

    pub(super) fn draw(
        &self,
        w: usize,
        h: usize,
        [accent, dim, text, bg, info]: [Color; 5],
        mut line: impl FnMut(Color, Color, String) -> io::Result<()>,
    ) -> io::Result<()> {
        let rows = self.rows();
        let title = if self.results.is_some() {
            "LRCLIB  /  Выберите текст"
        } else {
            "F6  /  ОВЕРЛЕЙ"
        };
        line(
            accent,
            bg,
            format!(
                "  {title}     {} / {}",
                (self.selected + 1).min(rows.len()),
                rows.len()
            ),
        )?;
        let s = self.state.as_deref();
        line(
            text,
            bg,
            format!(
                "  {}",
                s.map(|s| s.current_track_label.as_str())
                    .filter(|t| !t.is_empty())
                    .unwrap_or("Ожидание трека")
            ),
        )?;
        line(
            dim,
            bg,
            format!(
                "  {}",
                s.map(|s| s.lyrics_status.as_str()).unwrap_or("Загрузка…")
            ),
        )?;
        line(dim, bg, "─".repeat(w))?;
        let count = h - 8;
        let first = self
            .selected
            .saturating_sub(count / 2)
            .min(rows.len().saturating_sub(count));
        for i in first..first + count {
            if let Some((_, label, value)) = rows.get(i) {
                let active = i == self.selected;
                let label = pad(
                    label,
                    if value.is_empty() {
                        w - 4
                    } else {
                        (w / 2).min(34)
                    },
                );
                line(
                    if active { bg } else { text },
                    if active { accent } else { bg },
                    format!(" {} {label}  {value}", if active { "›" } else { " " }),
                )?;
            } else {
                line(text, bg, String::new())?
            }
        }
        line(dim, bg, "─".repeat(w))?;
        let item = rows.get(self.selected).map(|r| r.0);
        let hint = match item {
            Some(Shift) => "← →  ±100 мс    Enter  Сбросить",
            Some(Seek) => "← →  ±5 секунд",
            Some(Position) => "Enter / Alt+L  Переместите области мышью",
            Some(Source) => "← →  Выбор приложения Windows или авто",
            Some(Remove(_)) => "Delete  Убрать папку из списка",
            Some(Pick(_)) => "Enter  Привязать версию к треку",
            Some(Scale | Opacity) => "← →  Изменить на 5%    Enter  100%",
            _ => "↑ ↓  Выбор    Enter  Применить",
        };
        let status = if self.pending.is_some() {
            "Выполняется…"
        } else if !self.note.is_empty() {
            &self.note
        } else {
            s.and_then(|s| {
                s.surface_error
                    .as_deref()
                    .or_else(|| s.hotkey_errors.first().map(String::as_str))
                    .or(s.bridge_error.as_deref())
                    .or(Some(&s.media_status))
            })
            .unwrap_or_default()
        };
        line(info, bg, format!("  {status}"))?;
        if let Some(input) = &self.input {
            let prompt = match input.kind {
                Search => "Исполнитель и название",
                Folder => "Путь к папке",
                _ => "Путь к файлу .lrc",
            };
            let tail = crop(&input.text.chars().rev().collect::<String>(), w - 6)
                .chars()
                .rev()
                .collect::<String>();
            line(accent, bg, format!("  › {tail}▏"))?;
            line(dim, bg, format!("  {prompt}   Enter  OK   Esc  Назад"))
        } else {
            line(accent, bg, format!("  {hint}"))?;
            line(dim, bg, "  ↑ ↓  Выбор   Esc  Назад   F6  Плеер".into())
        }
    }

    fn run(
        &mut self,
        job: impl std::future::Future<Output = Result<ResultView, String>> + Send + 'static,
    ) {
        self.refresh = None;
        self.note.clear();
        let (tx, rx) = oneshot::channel();
        self.pending = Some(rx);
        tauri::async_runtime::spawn(async move {
            let _ = tx.send(job.await);
        });
    }

    fn back(&mut self) {
        self.results = None;
        self.selected = self.rows().iter().position(|r| r.0 == Search).unwrap_or(0);
    }

    pub(super) fn key(&mut self, key: Key, app: &AppHandle) -> bool {
        if key == Key::F(6) {
            return true;
        }
        if let Some(input) = &mut self.input {
            match key {
                Key::Esc => self.input = None,
                Key::Backspace => {
                    input.text.pop();
                }
                Key::Char(c) if !c.is_control() && input.text.len() < 4096 => input.text.push(c),
                Key::Enter if !input.text.trim().is_empty() => {
                    let input = self.input.take().unwrap();
                    let revision = self.state.as_ref().unwrap().config_revision;
                    self.run(submit(app.clone(), input, revision));
                }
                _ => (),
            }
            return false;
        }
        if key == Key::Esc {
            if self.results.is_some() {
                self.back();
                return false;
            }
            if self
                .state
                .as_ref()
                .is_some_and(|s| s.visibility == Visibility::Editing)
            {
                let _ = app
                    .state::<app::Services>()
                    .sender
                    .try_send(Message::Action(Action::CancelEdit, None));
                return false;
            }
            return true;
        }
        let rows = self.rows();
        let Some(&(item, _, _)) = rows.get(self.selected) else {
            return false;
        };
        let n = rows.len();
        self.note.clear();
        match key {
            Key::Up => self.selected = (self.selected + n - 1) % n,
            Key::Down => self.selected = (self.selected + 1) % n,
            Key::Home => self.selected = 0,
            Key::End => self.selected = n - 1,
            Key::PageUp => self.selected = self.selected.saturating_sub(8),
            Key::PageDown => self.selected = (self.selected + 8).min(n - 1),
            Key::Left | Key::Right | Key::Enter | Key::Delete if self.pending.is_none() => {
                let s = self.state.as_ref().unwrap();
                let revision = s.config_revision;
                let generation = s.track_generation;
                if key == Key::Delete && !matches!(item, Remove(_)) {
                    return false;
                }
                if matches!(key, Key::Left | Key::Right)
                    && !matches!(item, Scale | Opacity | Shift | Source | Seek | Render)
                {
                    return false;
                }
                if matches!(item, Shift | Retry | Search | File | Detach | Pick(_))
                    && s.current_track_label.is_empty()
                {
                    self.note = "Сначала выберите трек".into();
                    return false;
                }
                let delta = if key == Key::Left { -1 } else { 1 };
                let adjust = |v: f64| {
                    if key == Key::Enter {
                        1.
                    } else {
                        ((v * 100.).round() + delta as f64 * 5.) / 100.
                    }
                };
                let action = match item {
                    Visible => Action::Toggle,
                    Scale => Action::Appearance {
                        scale: adjust(s.scale),
                        opacity: s.opacity,
                    },
                    Opacity => Action::Appearance {
                        scale: s.scale,
                        opacity: adjust(s.opacity),
                    },
                    Position => Action::Edit,
                    Source => {
                        let mut choices = vec![None];
                        for session in &s.sessions {
                            let id = Some(session.aumid.clone());
                            if !choices.contains(&id) {
                                choices.push(id);
                            }
                        }
                        if choices.len() == 1 && s.pinned_session.is_none() {
                            self.note = "Нет активных сессий Windows".into();
                            return false;
                        }
                        let index = choices
                            .iter()
                            .position(|p| p == &s.pinned_session)
                            .map_or(0, |i| {
                                (i as i64 + delta).rem_euclid(choices.len() as i64) as usize
                            });
                        Action::PinSession {
                            aumid: choices[index].clone(),
                        }
                    }
                    Shift if key == Key::Enter => Action::ResetShift,
                    Shift => Action::Shift {
                        delta_ms: 100 * delta,
                    },
                    Retry => Action::RetryLookup,
                    Search | File | Folder => {
                        self.input = Some(Input {
                            kind: item,
                            generation,
                            text: String::new(),
                        });
                        return false;
                    }
                    Remove(i) if key == Key::Delete => Action::RemoveLrcDirectory {
                        path: s.lrc_directories[i].clone(),
                    },
                    Remove(_) => return false,
                    Detach if s.has_attachment => Action::DetachLrc {
                        track_generation: generation,
                    },
                    Detach => return false,
                    Demo => Action::Demo { enabled: !s.demo },
                    Follow => Action::Follow {
                        enabled: !s.demo_follow_player,
                    },
                    Render => Action::Renderer {
                        renderer: if s.renderer == Renderer::Webgl2 {
                            Renderer::Canvas2d
                        } else {
                            Renderer::Webgl2
                        },
                    },
                    Startup => Action::Autostart {
                        enabled: !s.autostart,
                    },
                    Timer => Action::RestartTimer,
                    Seek => Action::SeekRelative {
                        delta_ms: delta * 5000,
                    },
                    Probe(sample) => {
                        let app = app.clone();
                        self.run(async move {
                            let services = app.state::<app::Services>();
                            let track = if sample {
                                TrackQuery::sample()
                            } else {
                                request(&services, Message::TrackQuery).await?
                            };
                            Ok(ResultView::Status(
                                services.lrclib.probe(track).await?.status(),
                            ))
                        });
                        return false;
                    }
                    Pick(i) => {
                        let (original, list) = self.results.as_ref().unwrap();
                        if *original != generation {
                            self.back();
                            self.note = "Трек изменился. Повторите поиск".into();
                            return false;
                        }
                        let input = Input {
                            kind: item,
                            generation,
                            text: list[i].synced().unwrap_or_default().to_owned(),
                        };
                        self.back();
                        self.run(submit(app.clone(), input, revision));
                        return false;
                    }
                };
                let app = app.clone();
                self.run(async move { apply(&app, action, revision).await });
            }
            _ => (),
        }
        false
    }
}

async fn apply(app: &AppHandle, action: Action, revision: u64) -> Result<ResultView, String> {
    let s = request(&app.state::<app::Services>(), |reply| {
        Message::Action(action, Some((revision, reply)))
    })
    .await?;
    Ok(ResultView::Updated(Box::new(s)))
}

async fn submit(app: AppHandle, input: Input, revision: u64) -> Result<ResultView, String> {
    let services = app.state::<app::Services>();
    let value = input.text.trim().trim_matches('"');
    let attachment = match input.kind {
        Folder => {
            return apply(
                &app,
                Action::AddLrcDirectory { path: value.into() },
                revision,
            )
            .await
        }
        Search => {
            let mut list = services.lrclib.search_lyrics(value).await?;
            list.retain(|c| c.synced().is_some());
            return Ok(ResultView::Found(input.generation, list));
        }
        File => {
            let path = std::path::PathBuf::from(value);
            if !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("lrc"))
            {
                return Err("Укажите файл .lrc".into());
            }
            let lrc = tokio::task::spawn_blocking(move || directories::read_lrc(&path))
                .await
                .map_err(|e| e.to_string())??;
            Attachment {
                source: AttachmentSource::File,
                lrc,
            }
        }
        Pick(_) => Attachment {
            source: AttachmentSource::Lrclib,
            lrc: lrc::normalize(value).map_err(|_| "Нет корректных таймингов")?,
        },
        _ => unreachable!(),
    };
    let s = request(&services, |reply| Message::Attach {
        track_generation: input.generation,
        attachment,
        reply,
    })
    .await?;
    Ok(ResultView::Updated(Box::new(s)))
}
