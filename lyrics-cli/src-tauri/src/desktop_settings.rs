use std::ffi::OsString;
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;

use tauri::WebviewWindow;
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
    ERROR_UNSUPPORTED_TYPE, HWND,
};
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetOpenFileNameW, OFN_DONTADDTORECENT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};

const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const APP_NAME: PCWSTR = w!("lyrics-cli");
pub const BACKGROUND_FLAG: &str = "--background";

fn autostart_command() -> io::Result<Vec<u16>> {
    let exe = std::env::current_exe()?;
    let mut command = vec![b'"' as u16];
    command.extend(exe.as_os_str().encode_wide());
    command.extend(format!("\" {BACKGROUND_FLAG}\0").encode_utf16());
    Ok(command)
}

pub fn autostart_enabled() -> io::Result<bool> {
    let expected = autostart_command()?;
    let mut command = vec![0_u16; expected.len()];
    let mut bytes = size_of_val(command.as_slice()) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            APP_NAME,
            RRF_RT_REG_SZ,
            None,
            Some(command.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    match result {
        ERROR_SUCCESS => Ok(command == expected),
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_MORE_DATA | ERROR_UNSUPPORTED_TYPE => {
            Ok(false)
        }
        error => Err(io::Error::from_raw_os_error(error.0 as i32)),
    }
}

pub fn set_autostart(enabled: bool) -> io::Result<()> {
    if enabled {
        let command = autostart_command()?;
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                RUN_KEY,
                APP_NAME,
                REG_SZ.0,
                Some(command.as_ptr().cast()),
                size_of_val(command.as_slice()) as u32,
            )
        }
        .ok()
        .map_err(io::Error::other)
    } else {
        match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, APP_NAME) } {
            ERROR_SUCCESS | ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(()),
            error => Err(io::Error::from_raw_os_error(error.0 as i32)),
        }
    }
}

pub fn pick_lrc(window: &WebviewWindow) -> Result<Option<PathBuf>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?;
    let mut filename = vec![0_u16; 32_768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: HWND(owner.0),
        lpstrFilter: w!("Синхронизированный текст (*.lrc)\0*.lrc\0"),
        nFilterIndex: 1,
        lpstrFile: PWSTR(filename.as_mut_ptr()),
        nMaxFile: filename.len() as u32,
        lpstrTitle: w!("Прикрепить файл .lrc"),
        Flags: OFN_EXPLORER
            | OFN_FILEMUSTEXIST
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_DONTADDTORECENT,
        ..Default::default()
    };
    if unsafe { GetOpenFileNameW(&mut dialog) }.as_bool() {
        let length = filename
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(filename.len());
        Ok(Some(OsString::from_wide(&filename[..length]).into()))
    } else {
        let code = unsafe { CommDlgExtendedError() }.0;
        if code == 0 {
            Ok(None)
        } else {
            Err(format!("Не удалось открыть диалог .lrc (0x{code:X})"))
        }
    }
}
