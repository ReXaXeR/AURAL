use serde::{Deserialize, Serialize};

use crate::smtc::Metadata;
use crate::timeline::Playback;

pub const PROTOCOL_VERSION: u8 = 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum Visibility {
    #[default]
    Hidden,
    Visible,
    Editing,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Renderer {
    #[default]
    Webgl2,
    Canvas2d,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub cue_id: u64,
    pub lines: Vec<String>,
    pub start_ms: i64,
    pub end_ms: i64,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitionReason {
    #[default]
    Reset,
    Line,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Placement {
    pub anchor_x: f64,
    pub anchor_y: f64,
}

impl Default for Placement {
    fn default() -> Self {
        Self {
            anchor_x: 0.50,
            anchor_y: 0.16,
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OverlaySnapshot {
    pub show_record: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_pixels: Option<String>,
    pub protocol_version: u8,
    pub window_generation: u64,
    pub seq: u64,
    pub track_generation: u64,
    pub timeline_epoch: u64,
    pub visibility: Visibility,
    pub cue: Option<Cue>,
    pub next_cue: Option<Cue>,
    pub estimated_timing: bool,
    pub transition_reason: TransitionReason,
    pub target_mono_ms: u64,
    pub sent_mono_ms: u64,
    pub position_ms: Option<f64>,
    pub accent_color: Option<[u8; 3]>,
    pub playback_rate: f64,
    pub renderer: Renderer,
    pub scale: f64,
    pub opacity: f64,
    pub appearance_revision: u64,
    pub placement_revision: u64,
    pub edit_revision: u64,
    pub placement: Placement,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDiagnostics {
    pub hwnd: String,
    pub ex_style: u32,
    pub expected_mask: u32,
    pub topmost: bool,
    pub transparent: bool,
    pub layered: bool,
    pub no_activate: bool,
    pub tool_window: bool,
    pub visible: bool,
    pub foreground_before: String,
    pub foreground_after: String,
    pub foreground_unchanged: bool,
    pub dpi: u32,
    pub rect: [i32; 4],
    pub webview2: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderMetrics {
    pub renderer: Option<Renderer>,
    pub pending_raf: u8,
    pub raf_ticks: u32,
    pub draws: u32,
    pub fps: f64,
    pub draw_ms: f64,
    pub framebuffer: [u32; 2],
    pub particle_limit: u16,
    pub fallback: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRow {
    pub session_key: u64,
    pub aumid: String,
    pub is_current: bool,
    pub metadata: Metadata,
    pub playback: Playback,
    pub rate: Option<f64>,
    pub position_ms: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub last_updated_unix_ms: i64,
    pub received_unix_ms: i64,
    pub received_mono_ms: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceRow {
    pub seq: u64,
    pub track_generation: u64,
    pub timeline_epoch: u64,
    pub session: Option<MediaRow>,
    pub predicted_position_ms: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSnapshot {
    pub protocol_version: u8,
    pub seq: u64,
    pub track_generation: u64,
    pub timeline_epoch: u64,
    pub accent_color: Option<[u8; 3]>,
    pub config_revision: u64,
    pub media_status: String,
    pub timeline_fallback: bool,
    pub bridge_active: bool,
    pub bridge_connected: bool,
    pub bridge_error: Option<String>,
    pub lyrics_status: String,
    pub current_track_label: String,
    pub user_shift_ms: i64,
    pub has_attachment: bool,
    pub lrc_directories: Vec<String>,
    pub active_session: Option<u64>,
    pub pinned_session: Option<String>,
    pub sessions: Vec<MediaRow>,
    pub predicted_position_ms: Option<f64>,
    pub trace: Vec<TraceRow>,
    pub visibility: Visibility,
    pub enabled: bool,
    pub demo: bool,
    pub demo_follow_player: bool,
    pub renderer: Renderer,
    pub scale: f64,
    pub opacity: f64,
    pub autostart: bool,
    pub native: NativeDiagnostics,
    pub metrics: RenderMetrics,
    pub hotkey_errors: Vec<String>,
    pub surface_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SettingsAction {
    Toggle,
    Edit,
    CancelEdit,
    Demo { enabled: bool },
    Follow { enabled: bool },
    Renderer { renderer: Renderer },
    Shift { delta_ms: i64 },
    ResetShift,
    RestartTimer,
    SeekRelative { delta_ms: i64 },
    RetryLookup,
    DetachLrc { track_generation: u64 },
    AddLrcDirectory { path: String },
    RemoveLrcDirectory { path: String },
    PinSession { aumid: Option<String> },
    Appearance { scale: f64, opacity: f64 },
    Autostart { enabled: bool },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditAction {
    Begin,
    Preview,
    Drop,
    Commit,
    Cancel,
}
