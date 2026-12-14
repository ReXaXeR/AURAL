use tauri::menu::{Menu, MenuItem};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::app::{show_settings, Message, Services};
use crate::protocol::SettingsAction;

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "toggle", "Показать/скрыть", true, None::<&str>)?,
            &MenuItem::with_id(app, "settings", "Настройки оверлея (F6)", true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                "edit",
                "Режим редактирования (Alt+L)",
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(app, "exit", "Выйти", true, None::<&str>)?,
        ],
    )?;
    let sender = app.state::<Services>().sender.clone();
    TrayIconBuilder::with_id("AURAL")
        .tooltip("AURAL")
        .icon(tauri::include_image!("icons/icon.png"))
        .on_tray_icon_event(|_, event| match event {
            TrayIconEvent::Enter { .. } => crate::player::tray_hover("enter"),
            TrayIconEvent::Leave { .. } => crate::player::tray_hover("leave"),
            TrayIconEvent::Click { .. } => crate::player::tray_hover("close"),
            _ => {}
        })
        .menu(&menu)
        .on_menu_event(move |app, event| {
            let message = match event.id().as_ref() {
                "settings" => {
                    show_settings(app);
                    return;
                }
                "toggle" => Message::Action(SettingsAction::Toggle, None),
                "edit" => Message::Action(SettingsAction::Edit, None),
                "exit" => Message::Shutdown,
                _ => return,
            };
            let sender = sender.clone();
            tauri::async_runtime::spawn(async move {
                let _ = sender.send(message).await;
            });
        })
        .build(app)?;
    Ok(())
}
