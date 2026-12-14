use std::cell::RefCell;

use tokio::sync::mpsc::Sender;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VK_LEFT, VK_RIGHT,
};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, SPI_SETWORKAREA,
    WINDOW_EX_STYLE, WINDOW_STYLE, WM_DISPLAYCHANGE, WM_HOTKEY, WM_NCDESTROY, WM_POWERBROADCAST,
    WM_SETTINGCHANGE, WM_WTSSESSION_CHANGE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WTS_SESSION_LOCK,
    WTS_SESSION_UNLOCK,
};

use crate::app::Message;
use crate::protocol::SettingsAction;

thread_local! {
    static TARGET: RefCell<Option<(HWND, Sender<Message>)>> = const { RefCell::new(None) };
}

const EDIT: i32 = 1;
const TOGGLE: i32 = 2;
const SHIFT_LEFT: i32 = 3;
const SHIFT_RIGHT: i32 = 4;

pub fn install(sender: Sender<Message>) -> Vec<String> {
    let hwnd = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0),
            w!("STATIC"),
            PCWSTR::null(),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            None,
            None,
            None,
            None,
        )
    };
    let hwnd = match hwnd {
        Ok(hwnd) => hwnd,
        Err(error) => return vec![format!("Окно хоткеев: {error}")],
    };
    if !unsafe { SetWindowSubclass(hwnd, Some(message), 1, 0) }.as_bool() {
        let _ = unsafe { DestroyWindow(hwnd) };
        return vec!["Не удалось открыть обработчик хоткеев".into()];
    }
    TARGET.with_borrow_mut(|target| *target = Some((hwnd, sender)));
    let mut errors: Vec<_> = [
        (EDIT, MOD_ALT | MOD_NOREPEAT, u32::from(b'L'), "Alt+L"),
        (
            TOGGLE,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            u32::from(b'H'),
            "Ctrl+Alt+H",
        ),
        (
            SHIFT_LEFT,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            u32::from(VK_LEFT.0),
            "Ctrl+Alt+←",
        ),
        (
            SHIFT_RIGHT,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            u32::from(VK_RIGHT.0),
            "Ctrl+Alt+→",
        ),
    ]
    .into_iter()
    .filter_map(|(id, modifiers, key, label)| {
        unsafe { RegisterHotKey(Some(hwnd), id, modifiers, key) }
            .err()
            .map(|error| format!("{label}: {error}"))
    })
    .collect();
    if let Err(error) = unsafe { WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) } {
        errors.push(format!("Уведомления о блокировке Windows: {error}"));
    }
    errors
}

pub fn uninstall() {
    if let Some((hwnd, _)) = TARGET.with_borrow_mut(Option::take) {
        for id in [EDIT, TOGGLE, SHIFT_LEFT, SHIFT_RIGHT] {
            let _ = unsafe { UnregisterHotKey(Some(hwnd), id) };
        }
        let _ = unsafe { WTSUnRegisterSessionNotification(hwnd) };
        let _ = unsafe { DestroyWindow(hwnd) };
    }
}

unsafe extern "system" fn message(
    hwnd: HWND,
    message_id: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    if message_id == WM_HOTKEY {
        let action = match wp.0 as i32 {
            EDIT => Some(SettingsAction::Edit),
            TOGGLE => Some(SettingsAction::Toggle),
            SHIFT_LEFT => Some(SettingsAction::Shift { delta_ms: -100 }),
            SHIFT_RIGHT => Some(SettingsAction::Shift { delta_ms: 100 }),
            _ => None,
        };
        if let Some(action) = action {
            TARGET.with_borrow(|target| {
                if let Some((_, sender)) = target {
                    let _ = sender.try_send(Message::Action(action, None));
                }
            });
            return LRESULT(0);
        }
    } else if let Some(event) = match (message_id, wp.0 as u32) {
        (WM_DISPLAYCHANGE, _) => Some(Message::RefreshHost),
        (WM_SETTINGCHANGE, action) if action == SPI_SETWORKAREA.0 => Some(Message::RefreshHost),
        (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) | (WM_POWERBROADCAST, PBT_APMSUSPEND) => {
            Some(Message::Suspend(true))
        }
        (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK)
        | (WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC) => Some(Message::Suspend(false)),
        _ => None,
    } {
        TARGET.with_borrow(|target| {
            if let Some((_, sender)) = target {
                let _ = sender.try_send(event);
            }
        });
    } else if message_id == WM_NCDESTROY {
        let _ = unsafe { RemoveWindowSubclass(hwnd, Some(message), id) };
    }
    unsafe { DefSubclassProc(hwnd, message_id, wp, lp) }
}
