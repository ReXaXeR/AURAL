import type { Cue } from "../../shared/protocol";

export type RgbColor = [number, number, number];

export interface Size {
  width: number;
  height: number;
  ratio: number;
}

/** Coordinates of a single cached terminal glyph inside the shared TerminalAtlas. */
export interface AtlasEntry {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  advance: number;
  pad: number;
  baseline: number;
}

export interface LetterAtlasSurface {
  readonly normalCanvas: HTMLCanvasElement;
  readonly accentCanvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly ratio: number;
  readonly version: number;
  readonly accentRgb: RgbColor;
}

/** A single rendered terminal glyph (active line, cursor, decoding char, or falling ASCII shard). */
export interface RenderLetter {
  entry: AtlasEntry;
  /** Center X in CSS pixels. */
  x: number;
  /** Center Y in CSS pixels. */
  y: number;
  /** Rotation in radians (0 for crisp terminal alignment). */
  rotation: number;
  /** Uniform scale. */
  scale: number;
  /** Overall opacity [0..1]. */
  opacity: number;
  /** Blend factor [0..1] between soft phosphor text (0) and vivid cover-accent glow (1). */
  accent: number;
  /** Extra luminous scan flash [0..1]. */
  flash: number;
}

/** Tiny phosphor pixel spark tinted with the track's cover accent color. */
export interface Spark {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  warmth: number;
}

export interface EffectFrame {
  atlas: LetterAtlasSurface;
  letters: readonly RenderLetter[];
  sparks: readonly Spark[];
  animate: boolean;
}

export interface CueTiming {
  startAtMs: number;
  positionMs?: number | null;
  playbackRate?: number;
  estimatedTiming?: boolean;
}

export interface EffectPreset {
  readonly id: string;
  readonly version: number;
  setAccentColor(rgb: RgbColor | null): void;
  setAppearance(scale: number, opacity: number): void;
  onCueChange(cue: Cue, seed: number, timing: CueTiming, animate: boolean, dissolve: boolean): void;
  onClockSync(positionMs: number | null, playbackRate: number, now: number): void;
  prepare(cue: Cue): void;
  onResize(size: Size): void;
  render(now: number): EffectFrame;
  reset(): void;
  dispose(): void;
}

export interface Renderer {
  resize(size: Size): void;
  draw(frame: EffectFrame): void;
  clear(): void;
  dispose(): void;
}

export const PARTICLE_LIMIT = 220;

/** Default terminal phosphor cyan-mint when a track has no album cover. */
export const DEFAULT_ACCENT: RgbColor = [122, 245, 212];

export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function smoothstep(min: number, max: number, value: number): number {
  if (max <= min) return value >= max ? 1 : 0;
  const t = clamp01((value - min) / (max - min));
  return t * t * (3 - 2 * t);
}

export function easeOutCubic(t: number): number {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}
