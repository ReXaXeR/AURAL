use tauri::ipc::Channel;
use tauri::{Manager, State, WebviewWindow};
use tokio::sync::oneshot;

use crate::app::{on_ui, Message, Reply, Services};
use crate::desktop_settings;
use crate::lyrics::attachments::{Attachment, AttachmentSource};
use crate::lyrics::lrclib::{LyricsCandidate, ProbeResult, TrackQuery};
use crate::lyrics::{directories, lrc};
use crate::protocol::{
    EditAction, OverlaySnapshot, RenderMetrics, SettingsAction, SettingsSnapshot,
};

fn require(window: &WebviewWindow, expected: &str) -> Result<(), String> {
    if window.label() == expected {
        Ok(())
    } else {
        Err("Команда недоступна для этого окна".into())
    }
}

pub(crate) async fn request<T>(
    services: &Services,
    message: impl FnOnce(Reply<T>) -> Message,
) -> Result<T, String> {
    let (reply, result) = oneshot::channel();
    services
        .sender
        .send(message(reply))
        .await
        .map_err(|_| "Контроллер остановлен")?;
    result.await.map_err(|_| "Ответ контроллера потерян")?
}

#[tauri::command]
pub async fn subscribe_overlay(
    window: WebviewWindow,
    services: State<'_, Services>,
    channel: Channel<OverlaySnapshot>,
) -> Result<OverlaySnapshot, String> {
    require(&window, "overlay")?;
    request(&services, |reply| Message::SubscribeOverlay(channel, reply)).await
}

#[tauri::command]
pub async fn subscribe_settings(
    window: WebviewWindow,
    services: State<'_, Services>,
    channel: Channel<SettingsSnapshot>,
) -> Result<SettingsSnapshot, String> {
    require(&window, "settings")?;
    request(&services, |reply| {
        Message::SubscribeSettings(channel, reply)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_ipc_decodes_fallback_timer_actions() {
        assert!(matches!(
            serde_json::from_str::<SettingsAction>(r#"{"type":"restartTimer"}"#).unwrap(),
            SettingsAction::RestartTimer
        ));
        assert!(matches!(
            serde_json::from_str::<SettingsAction>(r#"{"type":"seekRelative","deltaMs":-5000}"#)
                .unwrap(),
            SettingsAction::SeekRelative { delta_ms: -5000 }
        ));
    }
}

#[tauri::command]
pub async fn overlay_ready(
    window: WebviewWindow,
    services: State<'_, Services>,
    generation: u64,
    seq: u64,
) -> Result<(), String> {
    require(&window, "overlay")?;
    request(&services, |reply| Message::OverlayReady {
        generation,
        seq,
        reply,
    })
    .await
}

#[tauri::command]
pub fn overlay_metrics(
    window: WebviewWindow,
    services: State<'_, Services>,
    generation: u64,
    metrics: RenderMetrics,
) -> Result<(), String> {
    require(&window, "overlay")?;
    // Telemetry is best effort. It cannot queue ahead of close/pause indefinitely.
    let _ = services.sender.try_send(Message::Metrics {
        generation,
        metrics,
    });
    Ok(())
}

#[tauri::command]
pub async fn overlay_edit(
    window: WebviewWindow,
    services: State<'_, Services>,
    generation: u64,
    revision: u64,
    action: EditAction,
) -> Result<(), String> {
    require(&window, "overlay")?;
    request(&services, |reply| Message::Edit {
        generation,
        revision,
        action,
        reply,
    })
    .await
}

#[tauri::command]
pub async fn settings_action(
    window: WebviewWindow,
    services: State<'_, Services>,
    revision: u64,
    action: SettingsAction,
) -> Result<SettingsSnapshot, String> {
    require(&window, "settings")?;
    request(&services, |reply| {
        Message::Action(action, Some((revision, reply)))
    })
    .await
}

#[tauri::command]
pub async fn test_lrclib(
    window: WebviewWindow,
    services: State<'_, Services>,
    sample: bool,
) -> Result<ProbeResult, String> {
    require(&window, "settings")?;
    let track = if sample {
        TrackQuery::sample()
    } else {
        request(&services, Message::TrackQuery).await?
    };
    services.lrclib.probe(track).await
}

#[tauri::command]
pub async fn attach_lrc(
    window: WebviewWindow,
    services: State<'_, Services>,
    track_generation: u64,
) -> Result<Option<SettingsSnapshot>, String> {
    require(&window, "settings")?;
    let app = window.app_handle().clone();
    let Some(path) = on_ui(&app, move || desktop_settings::pick_lrc(&window)).await?? else {
        return Ok(None);
    };
    let lrc = tokio::task::spawn_blocking(move || directories::read_lrc(&path))
        .await
        .map_err(|error| error.to_string())??;
    request(&services, |reply| Message::Attach {
        track_generation,
        attachment: Attachment {
            source: AttachmentSource::File,
            lrc,
        },
        reply,
    })
    .await
    .map(Some)
}

#[tauri::command]
pub async fn search_lyrics(
    window: WebviewWindow,
    services: State<'_, Services>,
    query: String,
) -> Result<Vec<LyricsCandidate>, String> {
    require(&window, "settings")?;
    services.lrclib.search_lyrics(&query).await
}

#[tauri::command]
pub async fn select_lyrics_candidate(
    window: WebviewWindow,
    services: State<'_, Services>,
    track_generation: u64,
    synced_lyrics: String,
) -> Result<SettingsSnapshot, String> {
    require(&window, "settings")?;
    let lrc =
        lrc::normalize(&synced_lyrics).map_err(|_| "У этой версии нет корректных таймингов")?;
    request(&services, |reply| Message::Attach {
        track_generation,
        attachment: Attachment {
            source: AttachmentSource::Lrclib,
            lrc,
        },
        reply,
    })
    .await
}
