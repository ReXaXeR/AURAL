import {
  type AtlasEntry,
  DEFAULT_ACCENT,
  type LetterAtlasSurface,
  type RgbColor,
  type Size,
} from "./effect-preset";

const ATLAS_SIZE = 1024;
const MONO_FONT_STACK = `"JetBrains Mono", "Cascadia Mono", "Cascadia Code", "Consolas", "Courier New", monospace`;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function splitGraphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

export interface PositionedLetter {
  char: string;
  entry: AtlasEntry;
  /** Center X relative to block left edge (0 = left edge). */
  rx: number;
  /** Center Y relative to block top edge. */
  ry: number;
  wordIndex: number;
  charIndex: number;
  rowIndex: number;
}

export interface LaidOutLine {
  letters: PositionedLetter[];
  wordCount: number;
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
}

function mixWithWhite(rgb: RgbColor, whiteWeight: number): string {
  const r = Math.round(rgb[0] * (1 - whiteWeight) + 255 * whiteWeight);
  const g = Math.round(rgb[1] * (1 - whiteWeight) + 255 * whiteWeight);
  const b = Math.round(rgb[2] * (1 - whiteWeight) + 255 * whiteWeight);
  return `rgb(${r}, ${g}, ${b})`;
}

function rgba(rgb: RgbColor, a: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/**
 * Terminal monospace glyph atlas tinted dynamically to the current track's album cover color:
 * - `normalCanvas`: crisp light-tinted phosphor glyph + subtle dark readability shadow + cover-colored CRT bloom
 * - `accentCanvas`: vivid cover-colored neon glyph + stronger bloom (for typing head, cursor `█`, and ASCII decode/decay)
 */
export class LetterAtlas implements LetterAtlasSurface {
  readonly normalCanvas = document.createElement("canvas");
  readonly accentCanvas = document.createElement("canvas");
  readonly width = ATLAS_SIZE;
  readonly height = ATLAS_SIZE;
  ratio = 1;
  version = 0;
  accentRgb: RgbColor = [...DEFAULT_ACCENT];

  private normalCtx: CanvasRenderingContext2D;
  private accentCtx: CanvasRenderingContext2D;
  private readonly measureCtx: CanvasRenderingContext2D;
  private readonly entries = new Map<string, AtlasEntry>();
  private cursorX = 2;
  private cursorY = 2;
  private rowHeight = 0;

  constructor() {
    this.normalCtx = this.initCanvas(this.normalCanvas);
    this.accentCtx = this.initCanvas(this.accentCanvas);
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) throw new Error("Canvas 2D недоступен");
    this.measureCtx = measure;
  }

  private initCanvas(el: HTMLCanvasElement): CanvasRenderingContext2D {
    el.width = Math.round(ATLAS_SIZE * this.ratio);
    el.height = Math.round(ATLAS_SIZE * this.ratio);
    const ctx = el.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("Canvas 2D недоступен");
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
    return ctx;
  }

  setRatio(ratio: number): void {
    const clamped = Math.max(1, Math.min(2, Math.round(ratio * 4) / 4));
    if (clamped === this.ratio && this.version > 0) return;
    this.ratio = clamped;
    this.reset();
  }

  setAccentColor(rgb: RgbColor | null): boolean {
    const next: RgbColor = rgb ? [rgb[0], rgb[1], rgb[2]] : [...DEFAULT_ACCENT];
    if (
      next[0] === this.accentRgb[0]
      && next[1] === this.accentRgb[1]
      && next[2] === this.accentRgb[2]
    ) {
      return false;
    }
    this.accentRgb = next;
    this.reset();
    return true;
  }

  reset(): void {
    this.entries.clear();
    this.cursorX = 2;
    this.cursorY = 2;
    this.rowHeight = 0;
    this.normalCtx = this.initCanvas(this.normalCanvas);
    this.accentCtx = this.initCanvas(this.accentCanvas);
    this.version++;
  }

  private fontString(size: number): string {
    return `600 ${size}px ${MONO_FONT_STACK}`;
  }

  measureText(text: string, size: number): number {
    this.measureCtx.font = this.fontString(size);
    return this.measureCtx.measureText(text).width;
  }

  getGlyph(char: string, fontSize: number): AtlasEntry {
    const key = `${fontSize}|${char}`;
    const cached = this.entries.get(key);
    if (cached) return cached;

    const font = this.fontString(fontSize);
    this.measureCtx.font = font;
    const metrics = this.measureCtx.measureText(char);
    const advance = Math.max(fontSize * 0.45, metrics.width);
    const pad = Math.ceil(fontSize * 0.46);
    const sw = Math.ceil(advance + pad * 2 + 4);
    const sh = Math.ceil(fontSize * 1.32 + pad * 2);

    if (this.cursorX + sw + 2 > ATLAS_SIZE) {
      this.cursorX = 2;
      this.cursorY += this.rowHeight + 2;
      this.rowHeight = 0;
    }
    if (this.cursorY + sh + 2 > ATLAS_SIZE) {
      this.reset();
    }

    const sx = this.cursorX;
    const sy = this.cursorY;
    this.cursorX += sw + 2;
    this.rowHeight = Math.max(this.rowHeight, sh);

    const drawX = sx + sw / 2;
    const baseline = pad + fontSize * 0.94;
    const drawY = sy + baseline;

    this.drawNormalGlyph(char, font, drawX, drawY);
    this.drawAccentGlyph(char, font, drawX, drawY);

    const entry: AtlasEntry = { sx, sy, sw, sh, advance, pad, baseline };
    this.entries.set(key, entry);
    this.version++;
    return entry;
  }

  private drawNormalGlyph(char: string, font: string, x: number, y: number): void {
    const ctx = this.normalCtx;
    const rgb = this.accentRgb;
    ctx.save();
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";

    // 1. Soft dark backing shadow so terminal glyphs stay crisp over bright game skies/snow
    ctx.shadowColor = "rgba(4, 6, 12, 0.85)";
    ctx.shadowBlur = 7;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = "rgba(6, 8, 14, 0.48)";
    ctx.fillText(char, x, y);

    // 2. Wide CRT phosphor bloom in the album cover's accent color
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.shadowColor = rgba(rgb, 0.72);
    ctx.shadowBlur = 15;
    ctx.fillStyle = mixWithWhite(rgb, 0.65);
    ctx.fillText(char, x, y);

    // 3. Crisp luminous phosphor core (mostly white with subtle cover tint)
    ctx.shadowColor = rgba(rgb, 0.85);
    ctx.shadowBlur = 4;
    ctx.fillStyle = mixWithWhite(rgb, 0.82);
    ctx.fillText(char, x, y);
    ctx.restore();
  }

  private drawAccentGlyph(char: string, font: string, x: number, y: number): void {
    const ctx = this.accentCtx;
    const rgb = this.accentRgb;
    ctx.save();
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";

    // 1. Dark readability shadow
    ctx.shadowColor = "rgba(4, 6, 12, 0.82)";
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = "rgba(6, 8, 14, 0.42)";
    ctx.fillText(char, x, y);

    // 2. Intense cover-colored neon terminal bloom
    ctx.shadowOffsetY = 0;
    ctx.shadowColor = rgba(rgb, 0.95);
    ctx.shadowBlur = 18;
    ctx.fillStyle = rgba(rgb, 0.96);
    ctx.fillText(char, x, y);

    // 3. Bright saturated core
    ctx.shadowColor = mixWithWhite(rgb, 0.4);
    ctx.shadowBlur = 5;
    ctx.fillStyle = mixWithWhite(rgb, 0.25);
    ctx.fillText(char, x, y);
    ctx.restore();
  }

  /**
   * Lay out cue text into a compact multi-line terminal block that STRICTLY fits within
   * `maxBlockWidth` so long lyrics wrap onto 2-3 lines and NEVER bleed into the center crosshair.
   */
  layoutCue(rawLines: string[], size: Size, maxBlockWidth: number, scale = 1): LaidOutLine {
    this.setRatio(size.ratio);
    const safeMaxWidth = Math.max(180, maxBlockWidth);
    const joined = rawLines
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(0, 3);
    const sourceLines = joined.length > 0 ? joined : [""];

    const baseSize = Math.max(19, Math.min(26, size.width * 0.0135)) * Math.max(0.7, Math.min(1.6, scale));
    let fontSize = Math.round(Math.max(15, Math.min(44, baseSize)));
    let wrapped: string[] = [];

    for (; fontSize >= 15; fontSize -= 1) {
      wrapped = [];
      for (const line of sourceLines) {
        const words = line.split(/\s+/u).filter(Boolean);
        let current = "";
        for (const w of words) {
          const next = current ? `${current} ${w}` : w;
          if (current && this.measureText(next, fontSize) > safeMaxWidth) {
            wrapped.push(current);
            current = w;
          } else {
            current = next;
          }
        }
        if (current) wrapped.push(current);
      }
      if (wrapped.length <= 3) break;
    }

    const lineHeight = Math.round(fontSize * 1.44);
    const spaceWidth = Math.max(fontSize * 0.56, this.measureText(" ", fontSize));
    const letterSpacing = 0.5;

    const letters: PositionedLetter[] = [];
    let wordIndex = 0;
    let charIndex = 0;
    let maxRowWidth = 1;

    wrapped.forEach((row, rowIdx) => {
      const words = row.split(/\s+/u).filter(Boolean);
      let x = 0;
      const centerY = rowIdx * lineHeight + lineHeight * 0.52;

      words.forEach((word, wi) => {
        if (wi > 0) x += spaceWidth;
        const chars = splitGraphemes(word);
        for (const ch of chars) {
          const entry = this.getGlyph(ch, fontSize);
          letters.push({
            char: ch,
            entry,
            rx: x + entry.advance / 2,
            ry: centerY,
            wordIndex,
            charIndex,
            rowIndex: rowIdx,
          });
          x += entry.advance + letterSpacing;
          charIndex++;
        }
        wordIndex++;
      });

      if (x > maxRowWidth) maxRowWidth = x;
    });

    return {
      letters,
      wordCount: Math.max(1, wordIndex),
      width: maxRowWidth,
      height: Math.max(lineHeight, wrapped.length * lineHeight),
      fontSize,
      lineHeight,
    };
  }
}
