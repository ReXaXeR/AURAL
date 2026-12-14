export const PROTOCOL_VERSION = 1;

export type Visibility = "Hidden" | "Visible" | "Editing";
export type RendererKind = "webgl2" | "canvas2d";

export interface Cue {
  cueId: number;
  lines: string[];
  startMs: number;
  endMs: number;
}

export interface OverlaySnapshot {
  showRecord: boolean;
  recordPixels?: string;
  protocolVersion: number;
  windowGeneration: number;
  seq: number;
  trackGeneration: number;
  timelineEpoch: number;
  visibility: Visibility;
  cue: Cue | null;
  nextCue: Cue | null;
  estimatedTiming: boolean;
  transitionReason: "reset" | "line";
  targetMonoMs: number;
  sentMonoMs: number;
  positionMs?: number | null;
  accentColor?: [number, number, number] | null;
  playbackRate?: number;
  renderer: RendererKind;
  scale: number;
  opacity: number;
  appearanceRevision: number;
  placementRevision: number;
  editRevision: number;
  placement: { anchorX: number; anchorY: number };
}

export interface NativeDiagnostics {
  hwnd: string;
  exStyle: number;
  expectedMask: number;
  topmost: boolean;
  transparent: boolean;
  layered: boolean;
  noActivate: boolean;
  toolWindow: boolean;
  visible: boolean;
  foregroundBefore: string;
  foregroundAfter: string;
  foregroundUnchanged: boolean;
  dpi: number;
  rect: [number, number, number, number];
  webview2: string;
  error: string | null;
}

export interface RenderMetrics {
  renderer: RendererKind | null;
  pendingRaf: number;
  rafTicks: number;
  draws: number;
  fps: number;
  drawMs: number;
  framebuffer: [number, number];
  particleLimit: number;
  fallback: string | null;
}

export interface MediaRow {
  sessionKey: number;
  aumid: string;
  isCurrent: boolean;
  metadata: { title: string; artist: string; album: string };
  playback: "Playing" | "Paused" | "Stopped" | "Changing" | "Closed" | "Opened";
  rate: number | null;
  positionMs: number;
  startMs: number;
  endMs: number;
  lastUpdatedUnixMs: number;
  receivedUnixMs: number;
  receivedMonoMs: number;
}

export interface TraceRow {
  seq: number;
  trackGeneration: number;
  timelineEpoch: number;
  session: MediaRow | null;
  predictedPositionMs: number | null;
}

export interface SettingsSnapshot {
  protocolVersion: number;
  seq: number;
  trackGeneration: number;
  timelineEpoch: number;
  accentColor?: [number, number, number] | null;
  configRevision: number;
  mediaStatus: string;
  timelineFallback: boolean;
  bridgeActive: boolean;
  bridgeConnected: boolean;
  bridgeError: string | null;
  lyricsStatus: string;
  currentTrackLabel: string;
  userShiftMs: number;
  hasAttachment: boolean;
  lrcDirectories: string[];
  activeSession: number | null;
  pinnedSession: string | null;
  sessions: MediaRow[];
  predictedPositionMs: number | null;
  trace: TraceRow[];
  visibility: Visibility;
  enabled: boolean;
  demo: boolean;
  demoFollowPlayer: boolean;
  renderer: RendererKind;
  scale: number;
  opacity: number;
  autostart: boolean;
  native: NativeDiagnostics;
  metrics: RenderMetrics;
  hotkeyErrors: string[];
  surfaceError: string | null;
}

export type SettingsAction =
  | { type: "toggle" | "edit" | "cancelEdit" | "resetShift" | "restartTimer" | "retryLookup" }
  | { type: "demo" | "follow" | "autostart"; enabled: boolean }
  | { type: "renderer"; renderer: RendererKind }
  | { type: "shift" | "seekRelative"; deltaMs: number }
  | { type: "detachLrc"; trackGeneration: number }
  | { type: "addLrcDirectory" | "removeLrcDirectory"; path: string }
  | { type: "pinSession"; aumid: string | null }
  | { type: "appearance"; scale: number; opacity: number };

export type EditAction = "begin" | "preview" | "drop" | "commit" | "cancel";

export interface MatchSummary {
  track: string;
  artist: string;
  durationSeconds: number;
  instrumental: boolean;
  syncedCues: number;
  hasPlainLyrics: boolean;
}

export interface LyricsCandidate extends MatchSummary {
  id: number;
  album: string;
  hasSynced: boolean;
  syncedLyrics: string | null;
}

export type Result<T> = { Ok: T } | { Err: string };

export interface ProbeResult {
  get: Result<MatchSummary | null>;
  search: Result<MatchSummary[]>;
}
