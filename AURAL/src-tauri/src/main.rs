#![windows_subsystem = "windows"]

mod app;
mod player;
mod bridge;
mod desktop_settings;
mod ipc;
mod lyrics;
mod protocol;
mod shortcuts;
#[cfg(debug_assertions)]
mod smoke;
mod smtc;
mod timeline;
mod tray;
mod taskbar;
mod win32_overlay;

fn main() {
    app::run();
}
