use std::cell::RefCell;
use std::mem::size_of;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    MONITOR_DEFAULTTOPRIMARY,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::protocol::{EditAction, NativeDiagnostics, Placement, Visibility};

const REQUIRED: u32 = WS_EX_TOPMOST.0 | WS_EX_LAYERED.0 | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0;
const OWNED: u32 = REQUIRED | WS_EX_TRANSPARENT.0 | WS_EX_APPWINDOW.0;
const NO_ACTIVATE: SET_WINDOW_POS_FLAGS =
    SET_WINDOW_POS_FLAGS(SWP_NOACTIVATE.0 | SWP_NOOWNERZORDER.0);

thread_local! {
    static HOST: RefCell<Option<Host>> = const { RefCell::new(None) };
}

struct Host {
    generation: u64,
    hwnd: HWND,
    webview2: String,
    layered_alpha: bool,
    visibility: Visibility,
    placement: Placement,
    monitor: HMONITOR,
    dragging: bool,
    pending_monitor: Option<HMONITOR>,
}

pub fn local_page(url: &tauri::Url, page: &str) -> bool {
    let packaged =
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none();
    let development = cfg!(not(feature = "custom-protocol"))
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(1420);
    (packaged || development)
        && (url.path() == page || (page == "/index.html" && url.path() == "/"))
}

pub fn create(
    app: &AppHandle,
    generation: u64,
    placement: Placement,
) -> Result<NativeDiagnostics, String> {
    let redirected = std::env::args().any(|arg| arg == "--redirection-bitmap");
    let layered_alpha = !std::env::args().any(|arg| arg == "--without-layered-alpha");
    let window = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("overlay.html".into()))
        .title("lyrics-cli · Оверлей")
        .visible(false)
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .no_redirection_bitmap(!redirected)
        .disable_drag_drop_handler()
        .browser_accelerator_keys(false)
        .devtools(false)
        .on_navigation(|url| local_page(url, "/overlay.html"))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|error| error.to_string())?;
    let hwnd = hwnd(&window)?;
    let webview2 = tauri::webview_version().unwrap_or_else(|error| error.to_string());
    let monitor = unsafe { MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY) };
    let mut host = Host {
        generation,
        hwnd,
        webview2,
        layered_alpha,
        visibility: Visibility::Hidden,
        placement,
        monitor,
        dragging: false,
        pending_monitor: None,
    };
    if !unsafe { SetWindowSubclass(hwnd, Some(overlay_proc), 1, 0) }.as_bool() {
        let _ = window.destroy();
        return Err("Не удалось установить обработчик сообщений окна оверлея".into());
    }
    let diagnostics = host.apply(Visibility::Hidden);
    HOST.with_borrow_mut(|current| *current = Some(host));
    Ok(diagnostics)
}

fn forget() {
    HOST.with_borrow_mut(|host| *host = None);
}

pub fn apply(
    generation: u64,
    visibility: Visibility,
    commit: bool,
) -> Option<(NativeDiagnostics, Placement)> {
    HOST.with_borrow_mut(|host| {
        let host = host.as_mut().filter(|host| host.generation == generation)?;
        if commit {
            if let Some(monitor) = host.pending_monitor {
                host.monitor = monitor;
            }
        }
        let diagnostics = host.apply(visibility);
        Some((diagnostics, host.placement))
    })
}

pub fn edit(generation: u64, action: EditAction) -> Result<(), String> {
    HOST.with_borrow_mut(|host| {
        let host = host
            .as_mut()
            .filter(|host| host.generation == generation && host.visibility == Visibility::Editing)
            .ok_or("Режим редактирования уже завершён")?;
        match action {
            EditAction::Begin => host.dragging = true,
            EditAction::Preview | EditAction::Drop => {
                if !host.dragging {
                    return Ok(());
                }
                let cursor = cursor()?;
                let monitor = unsafe { MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST) };
                if monitor != host.pending_monitor.unwrap_or(host.monitor) {
                    host.position(work_area(monitor)?, SWP_NOZORDER)?;
                    host.pending_monitor = Some(monitor);
                }
                if matches!(action, EditAction::Drop) {
                    host.dragging = false;
                }
            }
            EditAction::Commit | EditAction::Cancel => {
                return Err("Завершение edit выполняет контроллер".into())
            }
        }
        Ok(())
    })
}

impl Host {
    fn apply(&mut self, requested: Visibility) -> NativeDiagnostics {
        let before = unsafe { GetForegroundWindow() };
        let result = self.apply_native(requested);
        if result.is_err() {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
            self.visibility = Visibility::Hidden;
        }
        let after = unsafe { GetForegroundWindow() };
        let style = unsafe { GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE) } as u32;
        let has = |flag: WINDOW_EX_STYLE| style & flag.0 != 0;
        let rect = window_rect(self.hwnd).unwrap_or_default();
        NativeDiagnostics {
            hwnd: format_hwnd(self.hwnd),
            ex_style: style,
            expected_mask: expected(requested),
            topmost: has(WS_EX_TOPMOST),
            transparent: has(WS_EX_TRANSPARENT),
            layered: has(WS_EX_LAYERED),
            no_activate: has(WS_EX_NOACTIVATE),
            tool_window: has(WS_EX_TOOLWINDOW),
            visible: unsafe { IsWindowVisible(self.hwnd).as_bool() },
            foreground_before: format_hwnd(before),
            foreground_after: format_hwnd(after),
            foreground_unchanged: before == after,
            dpi: unsafe { GetDpiForWindow(self.hwnd) },
            rect: [rect.left, rect.top, rect.right, rect.bottom],
            webview2: self.webview2.clone(),
            error: result.err(),
        }
    }

    fn apply_native(&mut self, requested: Visibility) -> Result<(), String> {
        if requested == Visibility::Hidden {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
        }
        if requested != Visibility::Editing {
            self.dragging = false;
            self.pending_monitor = None;
        }
        let desired = expected(requested);
        let style = unsafe { GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE) } as u32;
        let updated = (style & !OWNED) | desired;
        if updated != style {
            // Readback below verifies the write. A zero return can be the prior style.
            unsafe {
                SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, updated as isize);
            }
            if self.layered_alpha && style & WS_EX_LAYERED.0 == 0 {
                unsafe { SetLayeredWindowAttributes(self.hwnd, COLORREF(0), 255, LWA_ALPHA) }
                    .map_err(|error| error.to_string())?;
            }
            unsafe {
                SetWindowPos(
                    self.hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    NO_ACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
                )
            }
            .map_err(|error| error.to_string())?;
        }
        let readback = unsafe { GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE) } as u32;
        if readback & OWNED != desired {
            return Err(format!(
                "GWL_EXSTYLE: ожидалось 0x{desired:08X}, прочитано 0x{readback:08X}"
            ));
        }
        let monitor = self.pending_monitor.unwrap_or(self.monitor);
        let (monitor, work) = work_area(monitor)
            .map(|work| (monitor, work))
            .or_else(|_| {
                let primary =
                    unsafe { MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY) };
                work_area(primary).map(|work| (primary, work))
            })?;
        self.position(work, SET_WINDOW_POS_FLAGS(0))?;
        if self.pending_monitor.is_some() {
            self.pending_monitor = Some(monitor);
        } else {
            self.monitor = monitor;
        }
        if requested != Visibility::Hidden && self.visibility == Visibility::Hidden {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
            }
        }
        self.visibility = requested;
        Ok(())
    }

    fn position(&self, work: RECT, extra: SET_WINDOW_POS_FLAGS) -> Result<(), String> {
        let [x, y, width, height] = window_geometry(work);
        unsafe {
            SetWindowPos(
                self.hwnd,
                Some(HWND_TOPMOST),
                x,
                y,
                width,
                height,
                NO_ACTIVATE | extra,
            )
        }
        .map_err(|error| error.to_string())
    }
}

fn expected(mode: Visibility) -> u32 {
    REQUIRED
        | if mode == Visibility::Editing {
            0
        } else {
            WS_EX_TRANSPARENT.0
        }
}

fn work_area(monitor: HMONITOR) -> Result<RECT, String> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..MONITORINFO::default()
    };
    unsafe { GetMonitorInfoW(monitor, &mut info) }
        .ok()
        .map_err(|error| error.to_string())?;
    Ok(info.rcWork)
}

fn window_geometry(work: RECT) -> [i32; 4] {
    [
        work.left,
        work.top,
        work.right - work.left,
        work.bottom - work.top,
    ]
}

fn cursor() -> Result<POINT, String> {
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.map_err(|error| error.to_string())?;
    Ok(point)
}

fn window_rect(hwnd: HWND) -> Result<RECT, String> {
    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|error| error.to_string())?;
    Ok(rect)
}

fn hwnd(window: &WebviewWindow) -> Result<HWND, String> {
    window
        .hwnd()
        .map(|value| HWND(value.0))
        .map_err(|error| error.to_string())
}

fn format_hwnd(hwnd: HWND) -> String {
    format!("0x{:X}", hwnd.0 as usize)
}

unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    message: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    match message {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_POINTERACTIVATE => return LRESULT(PA_NOACTIVATE as isize),
        WM_NCDESTROY => {
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(overlay_proc), id) };
        }
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, message, wp, lp) }
}

pub fn retry_navigation(app: &AppHandle, generation: u64) -> Result<(), String> {
    HOST.with_borrow_mut(|host| {
        if let Some(host) = host.as_mut() {
            host.generation = generation;
        }
    });
    let dev_url = app.config().build.dev_url.as_ref();
    let url = match dev_url {
        Some(base) if !cfg!(feature = "custom-protocol") => base.join("/overlay.html"),
        _ => tauri::Url::parse("http://tauri.localhost/overlay.html"),
    }
    .map_err(|error| error.to_string())?;
    // A canceled initial navigation can leave the WebView on about:blank.
    app.get_webview_window("overlay")
        .ok_or("Оверлей недоступен")?
        .navigate(url)
        .map_err(|error| error.to_string())
}

pub fn destroy(app: &AppHandle) {
    forget();
    if let Some(window) = app.get_webview_window("overlay") {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_and_edit_masks() {
        assert_eq!(expected(Visibility::Visible), 0x0808_00a8);
        assert_eq!(expected(Visibility::Editing), 0x0808_0088);
        assert_eq!(expected(Visibility::Hidden), expected(Visibility::Visible));
    }

    #[test]
    fn geometry_covers_the_work_area_with_signed_monitor_coordinates() {
        let work = RECT {
            left: -1920,
            top: -40,
            right: -48,
            bottom: 1040,
        };
        assert_eq!(window_geometry(work), [-1920, -40, 1872, 1080]);
    }
}
