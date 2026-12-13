#![windows_subsystem = "windows"]

use std::cell::RefCell;
use std::time::Instant;

use windows::core::{factory, w, Result, HSTRING, PCWSTR};
use windows::Foundation::TimeSpan;
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls,
    SystemMediaTransportControlsTimelineProperties,
};
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, DeleteObject, HGDIOBJ};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::WinRT::{
    ISystemMediaTransportControlsInterop, RoInitialize, RoUninitialize, RO_INIT_SINGLETHREADED,
};
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::Win32::UI::WindowsAndMessaging::*;

const HIT: u16 = 101;
const PLAY: u16 = 102;
const PAUSE: u16 = 103;
const SEEK: u16 = 104;
const RATE: u16 = 105;
const NEXT: u16 = 106;
const SEQUENCE: [u16; 7] = [PLAY, PAUSE, SEEK, RATE, PLAY, NEXT, PAUSE];
const TIMER: usize = 1;

thread_local! {
    static STEP: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

thread_local! {
    static SOURCE: RefCell<Option<Fixture>> = const { RefCell::new(None) };
}

struct Fixture {
    source: SystemMediaTransportControls,
    anchor: Instant,
    position: i64,
    playing: bool,
    rate: f64,
    track: u32,
    hits: u32,
}

impl Fixture {
    fn new(hwnd: HWND) -> Result<Self> {
        let interop =
            factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let source: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };
        source.SetIsEnabled(true)?;
        source.SetIsPlayEnabled(true)?;
        source.SetIsPauseEnabled(true)?;
        let fixture = Self {
            source,
            anchor: Instant::now(),
            position: 0,
            playing: false,
            rate: 1.0,
            track: 1,
            hits: 0,
        };
        fixture.metadata()?;
        fixture.update()?;
        Ok(fixture)
    }

    fn metadata(&self) -> Result<()> {
        let updater = self.source.DisplayUpdater()?;
        updater.SetType(MediaPlaybackType::Music)?;
        updater.SetAppMediaId(&HSTRING::from(format!("fixture-{}", self.track)))?;
        let info = updater.MusicProperties()?;
        info.SetTitle(&HSTRING::from(format!("Track {}", self.track)))?;
        info.SetArtist(&HSTRING::from("M0 Fixture"))?;
        info.SetAlbumTitle(&HSTRING::from("Controlled SMTC"))?;
        updater.Update()
    }

    fn update(&self) -> Result<()> {
        let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
        let ticks = |ms| TimeSpan {
            Duration: ms * 10_000,
        };
        timeline.SetStartTime(ticks(0))?;
        timeline.SetMinSeekTime(ticks(0))?;
        timeline.SetEndTime(ticks(180_000))?;
        timeline.SetMaxSeekTime(ticks(180_000))?;
        timeline.SetPosition(ticks(self.position))?;
        self.source.UpdateTimelineProperties(&timeline)?;
        self.source.SetPlaybackRate(self.rate)?;
        self.source.SetPlaybackStatus(if self.playing {
            MediaPlaybackStatus::Playing
        } else {
            MediaPlaybackStatus::Paused
        })
    }

    fn action(&mut self, command: u16) -> Result<()> {
        if self.playing {
            self.position += (self.anchor.elapsed().as_secs_f64() * 1000.0 * self.rate) as i64;
        }
        self.anchor = Instant::now();
        match command {
            PLAY => self.playing = true,
            PAUSE => self.playing = false,
            SEEK => self.position = (self.position + 15_000) % 165_000,
            RATE => self.rate = if self.rate == 1.0 { 1.25 } else { 1.0 },
            NEXT => {
                self.track += 1;
                self.position = 0;
                self.metadata()?;
            }
            _ => {}
        }
        self.update()
    }
}

fn main() -> Result<()> {
    unsafe {
        RoInitialize(RO_INIT_SINGLETHREADED)?;
    }
    let result = run();
    unsafe {
        RoUninitialize();
    }
    result
}

fn run() -> Result<()> {
    let light = std::env::args().any(|arg| arg == "--light");
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(w!("lyrics-cli.M0Fixture"))?;
    }
    let instance = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
    let background =
        unsafe { CreateSolidBrush(COLORREF(if light { 0x00F2F1EE } else { 0x00271C17 })) };
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance,
        hbrBackground: background,
        lpszClassName: w!("LyricsM0Fixture"),
        hCursor: unsafe { LoadCursorW(None, IDC_ARROW)? },
        ..WNDCLASSW::default()
    };
    if unsafe { RegisterClassW(&class) } == 0 {
        return Err(windows::core::Error::from_thread());
    }
    let title = if light {
        w!("M0 SMTC Fixture — Light")
    } else {
        w!("M0 SMTC Fixture — Dark")
    };
    let screen = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let hwnd = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class.lpszClassName,
            title,
            WS_OVERLAPPEDWINDOW,
            (screen - 900) / 2,
            24,
            900,
            590,
            None,
            None,
            Some(instance),
            None,
        )?
    };
    if !light {
        let fixture = Fixture::new(hwnd)?;
        SOURCE.with_borrow_mut(|current| *current = Some(fixture));
    }
    button(hwnd, instance, HIT, w!("Clicks: 0"), (220, 57, 450, 64))?;
    if !light {
        for (index, (id, label)) in [
            (PLAY, w!("Play")),
            (PAUSE, w!("Pause")),
            (SEEK, w!("Seek +15 s")),
            (RATE, w!("Rate 1 / 1.25")),
            (NEXT, w!("Next track")),
        ]
        .into_iter()
        .enumerate()
        {
            button(
                hwnd,
                instance,
                id,
                label,
                (20 + index as i32 * 172, 245, 164, 40),
            )?;
        }
    }
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
        if !light && std::env::args().any(|arg| arg == "--sequence") {
            SetTimer(Some(hwnd), TIMER, 1_600, None);
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        let _ = UnregisterClassW(class.lpszClassName, Some(instance));
        let _ = DeleteObject(HGDIOBJ(background.0));
    }
    SOURCE.with_borrow_mut(|current| *current = None);
    Ok(())
}

fn button(
    parent: HWND,
    instance: HINSTANCE,
    id: u16,
    label: PCWSTR,
    (x, y, width, height): (i32, i32, i32, i32),
) -> Result<()> {
    unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("BUTTON"),
            label,
            WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            x,
            y,
            width,
            height,
            Some(parent),
            Some(HMENU(id as usize as _)),
            Some(instance),
            None,
        )?;
    }
    Ok(())
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match message {
        WM_COMMAND => {
            let command = wp.0 as u16;
            if command == HIT {
                let hits = SOURCE.with_borrow_mut(|current| {
                    current.as_mut().map_or_else(
                        || {
                            LIGHT_HITS.with(|hits| {
                                hits.set(hits.get() + 1);
                                hits.get()
                            })
                        },
                        |source| {
                            source.hits += 1;
                            source.hits
                        },
                    )
                });
                let label = HSTRING::from(format!("Clicks: {hits}"));
                let _ = unsafe { SetWindowTextW(HWND(lp.0 as _), &label) };
            } else {
                let status = SOURCE.with_borrow_mut(|current| {
                    current.as_mut().map(|fixture| fixture.action(command))
                });
                if let Some(Err(error)) = status {
                    let label = HSTRING::from(error.to_string());
                    let _ = unsafe { SetWindowTextW(hwnd, &label) };
                }
            }
            LRESULT(0)
        }
        WM_TIMER if wp.0 == TIMER => {
            let step = STEP.with(|step| {
                let current = step.get();
                step.set(current + 1);
                current
            });
            if let Some(&command) = SEQUENCE.get(step) {
                SOURCE.with_borrow_mut(|current| {
                    if let Some(fixture) = current.as_mut() {
                        let _ = fixture.action(command);
                    }
                });
            } else if step == SEQUENCE.len() && std::env::args().any(|arg| arg == "--idle-minute") {
                unsafe {
                    SetTimer(Some(hwnd), TIMER, 65_000, None);
                }
            } else {
                let _ = unsafe { KillTimer(Some(hwnd), TIMER) };
                let _ = unsafe { DestroyWindow(hwnd) };
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            unsafe {
                PostQuitMessage(0);
            }
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, message, wp, lp) },
    }
}

thread_local! {
    static LIGHT_HITS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}
