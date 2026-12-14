//! Debug-only integration probe for the packaged window and its production IPC.
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::sync::{mpsc, oneshot};

use crate::app::{Message, Services};
use crate::lyrics::lrclib::TrackQuery;
use crate::protocol::{Renderer, SettingsAction, SettingsSnapshot, Visibility};

pub fn output_path() -> Option<PathBuf> {
    let mut args = std::env::args_os();
    args.find(|arg| arg == "--m0-smoke")?;
    args.next().map(PathBuf::from)
}

pub async fn run(app: AppHandle, path: PathBuf) {
    let state = app.state::<Services>();
    let result = check(&state.sender).await;
    let report = match result {
        Ok(mut value) => {
            if std::env::args().any(|arg| arg == "--lrclib-sample") {
                value["lrclib"] = json!(state.lrclib.probe(TrackQuery::sample()).await);
            }
            value
        }
        Err(error) => json!({ "error": error }),
    };
    if let Ok(bytes) = serde_json::to_vec_pretty(&report) {
        let _ = std::fs::write(path, bytes);
    }
    let _ = state.sender.send(Message::Shutdown).await;
}

async fn inspect(sender: &mpsc::Sender<Message>) -> Result<SettingsSnapshot, String> {
    let (respond, receive) = oneshot::channel();
    sender
        .send(Message::Inspect(respond))
        .await
        .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())?
}

async fn action(sender: &mpsc::Sender<Message>, action: SettingsAction) -> Result<(), String> {
    sender
        .send(Message::Action(action, None))
        .await
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn is_fixture(row: &crate::protocol::MediaRow) -> bool {
    row.metadata.artist == "M0 Fixture" || row.aumid.to_ascii_lowercase().contains("m0fixture")
}

async fn sleep(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

fn window_state(snapshot: &SettingsSnapshot) -> Value {
    json!({ "visibility": snapshot.visibility, "native": snapshot.native, "render": snapshot.metrics,
        "error": snapshot.surface_error, "hotkeyErrors": snapshot.hotkey_errors })
}

async fn check(sender: &mpsc::Sender<Message>) -> Result<Value, String> {
    let began = Instant::now();
    loop {
        let snapshot = inspect(sender).await?;
        if snapshot.metrics.renderer.is_some() && snapshot.surface_error.is_none() {
            break;
        }
        if began.elapsed() >= Duration::from_secs(5) {
            return Ok(
                json!({ "error": "OverlayReady not received", "window": window_state(&snapshot) }),
            );
        }
        sleep(50).await;
    }
    let ready_ms = began.elapsed().as_millis();
    action(sender, SettingsAction::Edit).await?;
    sleep(400).await;
    let editing = inspect(sender).await?;
    action(sender, SettingsAction::Edit).await?;
    sleep(250).await;
    let edit_exit = inspect(sender).await?;
    let mut renderers = Vec::new();
    for renderer in [Renderer::Webgl2, Renderer::Canvas2d] {
        action(sender, SettingsAction::Renderer { renderer }).await?;
        action(sender, SettingsAction::Demo { enabled: true }).await?;
        sleep(3_100).await;
        let transition = inspect(sender).await?;
        sleep(740).await;
        let static_a = inspect(sender).await?;
        sleep(400).await;
        let static_b = inspect(sender).await?;
        action(sender, SettingsAction::Demo { enabled: false }).await?;
        sleep(200).await;
        let hidden_a = inspect(sender).await?;
        sleep(400).await;
        let hidden_b = inspect(sender).await?;
        renderers.push(json!({
            "requested": renderer, "transition": window_state(&transition),
            "static": window_state(&static_b), "staticTicksDelta": static_b.metrics.raf_ticks - static_a.metrics.raf_ticks,
            "staticDrawsDelta": static_b.metrics.draws - static_a.metrics.draws,
            "hidden": window_state(&hidden_b), "hiddenTicksDelta": hidden_b.metrics.raf_ticks - hidden_a.metrics.raf_ticks,
            "hiddenDrawsDelta": hidden_b.metrics.draws - hidden_a.metrics.draws,
        }));
    }
    action(sender, SettingsAction::Follow { enabled: true }).await?;
    action(sender, SettingsAction::Demo { enabled: true }).await?;
    let mut followed = Vec::new();
    let mut previous = None;
    for _ in 0..28 {
        let snapshot = inspect(sender).await?;
        let state = snapshot
            .sessions
            .iter()
            .find(|row| is_fixture(row))
            .map(|row| {
                (
                    row.playback,
                    snapshot.visibility,
                    snapshot.metrics.pending_raf,
                )
            });
        if state != previous {
            if let Some((playback, visibility, pending_raf)) = state {
                followed.push(json!({ "playback": playback, "visibility": visibility, "pendingRaf": pending_raf }));
            }
            previous = state;
        }
        sleep(125).await;
    }
    let snapshot = inspect(sender).await?;
    let idle = if std::env::args().any(|arg| arg == "--idle-minute") {
        // Hold Hidden for a full minute even if a separate player begins playback.
        action(sender, SettingsAction::Demo { enabled: false }).await?;
        sleep(250).await;
        let start = inspect(sender).await?;
        sleep(60_000).await;
        let end = inspect(sender).await?;
        Some(json!({
            "seconds": 60,
            "start": start.visibility,
            "end": end.visibility,
            "pendingRaf": end.metrics.pending_raf,
            "ticksDelta": end.metrics.raf_ticks.saturating_sub(start.metrics.raf_ticks),
            "drawsDelta": end.metrics.draws.saturating_sub(start.metrics.draws),
        }))
    } else {
        None
    };
    let trace: Vec<_> = snapshot
        .trace
        .iter()
        .filter(|row| row.session.as_ref().is_some_and(is_fixture))
        .collect();
    let checks = [
        editing.visibility == Visibility::Editing
            && editing.native.visible
            && !editing.native.transparent,
        edit_exit.visibility == Visibility::Hidden
            && edit_exit.native.transparent
            && !edit_exit.native.visible,
        idle.as_ref().is_none_or(|value| {
            value["start"] == "Hidden"
                && value["end"] == "Hidden"
                && value["pendingRaf"] == 0
                && value["ticksDelta"] == 0
                && value["drawsDelta"] == 0
        }),
        renderers.iter().all(|row| {
            row["static"]["native"]["foregroundUnchanged"] == true
                && row["static"]["native"]["visible"] == true
                && row["static"]["native"]["transparent"] == true
                && row["static"]["render"]["renderer"] == row["requested"]
                && row["static"]["render"]["draws"]
                    .as_u64()
                    .unwrap_or_default()
                    > 0
                && row["static"]["render"]["pendingRaf"] == 0
                && row["staticTicksDelta"] == 0
                && row["staticDrawsDelta"] == 0
                && row["hidden"]["native"]["visible"] == false
                && row["hidden"]["render"]["pendingRaf"] == 0
                && row["hiddenTicksDelta"] == 0
                && row["hiddenDrawsDelta"] == 0
        }),
    ];
    Ok(json!({
        "passed": checks.into_iter().all(|check| check),
        "readyMs": ready_ms, "editing": window_state(&editing), "editExit": window_state(&edit_exit),
        "renderers": renderers, "smtcFollow": followed, "fixtureTrace": trace,
        "mediaStatus": snapshot.media_status, "sessionCount": snapshot.sessions.len(), "idle": idle,
        "publicMediaFields": snapshot.trace.iter().filter_map(|row| row.session.as_ref().map(|session| json!({
            "aumid": session.aumid,
            "playback": session.playback,
            "rate": session.rate,
            "hasTitle": !session.metadata.title.is_empty(),
            "hasArtist": !session.metadata.artist.is_empty(),
            "positionMs": session.position_ms,
            "endMs": session.end_ms,
            "hasLastUpdatedTime": session.last_updated_unix_ms != 0,
            "hasPrediction": row.predicted_position_ms.is_some(),
        }))).collect::<Vec<_>>(),
    }))
}
