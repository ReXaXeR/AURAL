//! Windows owns the console procedure. A registered tab gives the player
//! its own message target for thumbnail buttons without a second taskbar icon.
use std::cell::RefCell;
use windows::{
    core::{w, Result, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        Graphics::{
            Dwm::*,
            Gdi::{CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS},
        },
        System::{
            Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
            Console::GetConsoleWindow,
        },
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};
struct Tab {
    window: HWND,
    shell: ITaskbarList3,
    playing: bool,
}
thread_local! {
 static TAB:RefCell<Option<Tab>>=const{RefCell::new(None)};
 static ART:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
}
fn icon(index: usize, playing: bool) -> Result<HICON> {
    let mut pixels = [0u32; 32 * 32];
    for row in 0..32 {
        for col in 0..32 {
            let x = if index < 2 { 31 - col } else { col };
            let y = (row as i32 - 15).abs() as usize;
            let triangle = |left: usize, width: usize| {
                x >= left && x < left + width && y * width <= (left + width - x) * 10
            };
            let on = match index {
                1 | 3 => triangle(5, 15) || ((22..26).contains(&x) && y <= 10),
                0 | 4 => triangle(2, 13) || triangle(16, 13),
                _ if playing => ((7..13).contains(&x) || (19..25).contains(&x)) && y <= 11,
                _ => triangle(8, 19),
            };
            if on {
                pixels[row * 32 + col] = if index == 2 { 0xff27df95 } else { 0xff9898bc };
            }
        }
    }
    unsafe {
        CreateIcon(
            None,
            32,
            32,
            1,
            32,
            [0u8; 128].as_ptr(),
            pixels.as_ptr().cast(),
        )
    }
}
impl Tab {
    unsafe fn buttons(&self, first: bool) -> Result<()> {
        let mut buttons = [THUMBBUTTON::default(); 5];
        let labels = [
            "Назад на 10 секунд",
            "Предыдущий трек",
            if self.playing {
                "Пауза"
            } else {
                "Играть"
            },
            "Следующий трек",
            "Вперёд на 10 секунд",
        ];
        for (i, b) in buttons.iter_mut().enumerate() {
            b.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
            b.iId = 100 + i as u32;
            b.hIcon = icon(i, self.playing)?;
            for (dst, c) in b.szTip.iter_mut().zip(labels[i].encode_utf16()) {
                *dst = c;
            }
        }
        let result = if first {
            self.shell.ThumbBarAddButtons(self.window, &buttons)
        } else {
            self.shell.ThumbBarUpdateButtons(self.window, &buttons)
        };
        for b in buttons {
            let _ = DestroyIcon(b.hIcon);
        }
        result
    }
    unsafe fn create(parent: HWND, playing: bool) -> Result<Self> {
        let shell: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
        shell.HrInit()?;
        let window = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            w!("STATIC"),
            w!("Lyrics CLI"),
            WS_POPUP,
            -32000,
            -32000,
            240,
            180,
            None,
            None,
            None,
            None,
        )?;
        let tab = Tab {
            window,
            shell,
            playing,
        };
        let init = || -> Result<()> {
            SetWindowSubclass(window, Some(handler), 1, parent.0 as usize).ok()?;
            let on = 1u32;
            for attr in [DWMWA_HAS_ICONIC_BITMAP, DWMWA_FORCE_ICONIC_REPRESENTATION] {
                DwmSetWindowAttribute(window, attr, (&on as *const u32).cast(), 4)?;
            }
            let logo = tauri::include_image!("icons/icon.png");
            let mut bgra = logo.rgba().to_vec();
            for px in bgra.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            let size = logo.width() as i32;
            let mask = vec![0u8; bgra.len() / 8];
            if let Ok(image) = CreateIcon(None, size, size, 1, 32, mask.as_ptr(), bgra.as_ptr()) {
                for kind in [0, 1] {
                    SendMessageW(
                        window,
                        WM_SETICON,
                        Some(WPARAM(kind)),
                        Some(LPARAM(image.0 as isize)),
                    );
                }
            }
            tab.shell.RegisterTab(window, parent)?;
            tab.shell.SetTabOrder(window, HWND::default())?;
            tab.shell.SetTabActive(window, parent, 0)?;
            tab.buttons(true)
        };
        if let Err(e) = init() {
            let _ = tab.shell.UnregisterTab(window);
            let _ = DestroyWindow(window);
            return Err(e);
        }
        Ok(tab)
    }
}
pub fn update((playing, title, artist): (bool, String, String)) {
    TAB.with(|cell| unsafe {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            let parent = GetConsoleWindow();
            if !IsWindowVisible(parent).as_bool() {
                return;
            }
            *slot = Tab::create(parent, playing).ok();
        }
        if let Some(tab) = slot.as_mut() {
            if tab.playing != playing {
                tab.playing = playing;
                let _ = tab.buttons(false);
            }
            let text = if title.is_empty() {
                "Lyrics CLI".into()
            } else if artist.is_empty() {
                title
            } else {
                format!("{title} — {artist}")
            };
            let text: Vec<_> = text.encode_utf16().chain([0]).collect();
            let _ = SetWindowTextW(tab.window, PCWSTR(text.as_ptr()));
            let _ = DwmInvalidateIconicBitmaps(tab.window);
        }
    });
}
pub fn cover(rgb: Vec<u8>) {
    ART.with(|art| art.replace(rgb));
    TAB.with(|slot| {
        if let Some(tab) = slot.borrow().as_ref() {
            unsafe {
                let _ = DwmInvalidateIconicBitmaps(tab.window);
            }
        }
    });
}
unsafe fn preview(hwnd: HWND, side: usize, live: bool) {
    let mut pixels = vec![0xff15151e_u32; side * side];
    ART.with(|art| {
        let rgb = art.borrow();
        for y in 0..side {
            for x in 0..side {
                let (u, v) = (x * 96 / side, y * 96 / side);
                let offset = (v * 96 + u) * 3;
                if let Some(c) = rgb.get(offset..offset + 3) {
                    pixels[y * side + x] = u32::from_be_bytes([255, c[0], c[1], c[2]]);
                } else if (u >= 46 && u <= 51 && v >= 24 && v <= 64)
                    || (u >= 46 && u <= 68 && v >= 24 && v <= 31)
                    || (u as i32 - 40).pow(2) + (v as i32 - 64).pow(2) < 120
                {
                    pixels[y * side + x] = 0xff27df95;
                }
            }
        }
    });
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = side as i32;
    info.bmiHeader.biHeight = -(side as i32);
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    let mut bits = std::ptr::null_mut();
    if let Ok(bitmap) = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) {
        std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits.cast::<u32>(), pixels.len());
        if live {
            let _ = DwmSetIconicLivePreviewBitmap(hwnd, bitmap, None, 0);
        } else {
            let _ = DwmSetIconicThumbnail(hwnd, bitmap, 0);
        }
        let _ = DeleteObject(bitmap.into());
    }
}
unsafe extern "system" fn handler(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    _: usize,
    parent: usize,
) -> LRESULT {
    let console = HWND(parent as *mut _);
    match msg {
        WM_COMMAND if (wp.0 >> 16) as u32 == THBN_CLICKED => {
            crate::player::taskbar_action((wp.0 & 65535).wrapping_sub(100))
        }
        WM_DWMSENDICONICTHUMBNAIL => preview(
            hwnd,
            ((lp.0 as usize >> 16) & 65535)
                .min(lp.0 as usize & 65535)
                .clamp(1, 384),
            false,
        ),
        WM_DWMSENDICONICLIVEPREVIEWBITMAP => preview(hwnd, 256, true),
        WM_ACTIVATE if wp.0 & 65535 != 0 => {
            if IsIconic(console).as_bool() {
                let _ = ShowWindow(console, SW_RESTORE);
            }
            let _ = SetForegroundWindow(console);
        }
        WM_CLOSE => {
            let _ = PostMessageW(Some(console), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        _ => return DefSubclassProc(hwnd, msg, wp, lp),
    }
    LRESULT(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumbnail_clicks_reach_the_player_command_channel() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        crate::player::TRAY.set(tx).unwrap();
        for (id, action, offset) in [
            (100, "seek", Some("-10")),
            (101, "prev", None),
            (102, "toggle", None),
            (103, "next", None),
            (104, "seek", Some("10")),
        ] {
            unsafe {
                handler(
                    HWND::default(),
                    WM_COMMAND,
                    WPARAM(((THBN_CLICKED as usize) << 16) | id),
                    LPARAM(0),
                    0,
                    0,
                );
            }
            let command = rx.try_recv().unwrap();
            assert_eq!(command["action"], action);
            assert_eq!(command["value"].as_str(), offset);
        }
    }
}
