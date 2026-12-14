import type { Cue } from "../../shared/protocol";
import {
  type CueTiming,
  type EffectFrame,
  type EffectPreset,
  type RenderLetter,
  type RgbColor,
  type Size,
  type Spark,
  clamp01,
  easeOutCubic,
  PARTICLE_LIMIT,
  smoothstep,
} from "./effect-preset";
import { type LaidOutLine, LetterAtlas } from "./glyph-raster";

const SCRAMBLE_GLYPHS = ["░", "▒", "▓", "#", "/", ":", "_", "+", "="];
const DECAY_STAGES = ["▓", "▒", "*", ":", "░", "."];
const UNDERLINE_CHAR = "─";
const PROMPT_CHAR = "›";

const ENTRY_DECODE_MS = 155;
const BLOCK_DRIFT_MS = 340;
const DETACH_STEP_MS = 19;

interface SafeRect {
  side: "left" | "right";
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface ActiveLine {
  cue: Cue;
  layout: LaidOutLine;
  side: "left" | "right";
  originX: number;
  originY: number;
  startAtMs: number;
  /** Effective karaoke duration in ms (matching term-player: clamp(dur, 400, 7500)). */
  effectiveDurMs: number;
  /** Normalized cumulative weight [0..1] end threshold for each wordIndex (chars + 1.2). */
  wordCumulativeEnd: number[];
  /** When true (estimated plain lyrics without timecodes), skip per-word karaoke highlighting. */
  estimatedTiming: boolean;
  animateReveal: boolean;
  seed: number;
}

interface FallingAscii {
  char: string;
  fontSize: number;
  originX: number;
  originY: number;
  detachAtMs: number;
  vx: number;
  vy: number;
  gravity: number;
  lifetimeMs: number;
  phase: number;
}

interface PhosphorSpark {
  spawnAtMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  lifetimeMs: number;
  radius: number;
  warmth: number;
}

interface DissolvingGroup {
  startAtMs: number;
  endAtMs: number;
  glyphs: FallingAscii[];
  sparks: PhosphorSpark[];
}

export class Overtone implements EffectPreset {
  readonly id = "terminal";
  readonly version = 4;

  private readonly atlas = new LetterAtlas();
  private size: Size = { width: 1920, height: 1080, ratio: 1 };
  private active: ActiveLine | null = null;
  private dissolving: DissolvingGroup[] = [];
  private userScale = 1.0;
  private userOpacity = 1.0;

  // Placement memory so consecutive lines never overlap and feel organically scattered
  private lastSide: "left" | "right" | null = null;
  private lastLeftY: number | null = null;
  private lastRightY: number | null = null;

  // Clock tracking for real-time song progress inside a cue
  private clockAnchorSongMs: number | null = null;
  private clockAnchorPerfMs = 0;
  private clockRate = 1;

  setAccentColor(rgb: RgbColor | null): void {
    const changed = this.atlas.setAccentColor(rgb);
    if (changed && this.active) {
      this.relayoutActive();
    }
  }

  setAppearance(scale: number, opacity: number): void {
    const nextScale = Math.max(0.7, Math.min(1.6, Number.isFinite(scale) ? scale : 1.0));
    const nextOpacity = Math.max(0.25, Math.min(1.0, Number.isFinite(opacity) ? opacity : 1.0));
    const scaleChanged = Math.abs(nextScale - this.userScale) > 0.005;
    this.userScale = nextScale;
    this.userOpacity = nextOpacity;
    if (scaleChanged && this.active) {
      this.relayoutActive();
    }
  }

  private relayoutActive(): void {
    if (!this.active) return;
    const layout = this.atlas.layoutCue(this.active.cue.lines, this.size, this.maxBlockWidth(), this.userScale);
    const { side, originX, originY } = this.pickRandomSafePlacement(layout, this.active.seed);
    this.active = {
      ...this.active,
      layout,
      side,
      originX,
      originY,
    };
  }

  prepare(cue: Cue): void {
    this.atlas.layoutCue(cue.lines, this.size, this.maxBlockWidth(), this.userScale);
  }

  onClockSync(positionMs: number | null, playbackRate: number, now: number): void {
    this.clockAnchorSongMs = positionMs;
    this.clockAnchorPerfMs = now;
    this.clockRate = playbackRate > 0 ? playbackRate : 1;
  }

  onCueChange(
    cue: Cue,
    seed: number,
    timing: CueTiming,
    animate: boolean,
    dissolve: boolean,
  ): void {
    const now = timing.startAtMs;
    if (timing.positionMs !== undefined) {
      this.onClockSync(timing.positionMs, timing.playbackRate ?? 1, now);
    }

    if (dissolve && animate && this.active) {
      this.spawnDissolve(this.active, now, seed);
      if (this.dissolving.length > 2) {
        this.dissolving.shift();
      }
    } else if (!dissolve) {
      this.dissolving = [];
    }

    const layout = this.atlas.layoutCue(cue.lines, this.size, this.maxBlockWidth(), this.userScale);
    const { side, originX, originY } = this.pickRandomSafePlacement(layout, seed);
    const { effectiveDurMs, wordCumulativeEnd } = this.computeKaraokeWords(cue, layout);

    this.active = {
      cue,
      layout,
      side,
      originX,
      originY,
      startAtMs: now,
      effectiveDurMs,
      wordCumulativeEnd,
      estimatedTiming: Boolean(timing.estimatedTiming),
      animateReveal: animate,
      seed,
    };
  }

  dissolveCurrent(now: number, seed: number): void {
    if (!this.active) return;
    this.spawnDissolve(this.active, now, seed);
    this.active = null;
  }

  onResize(size: Size): void {
    this.size = size;
    this.dissolving = [];
    if (this.active) {
      const layout = this.atlas.layoutCue(this.active.cue.lines, size, this.maxBlockWidth(), this.userScale);
      const { side, originX, originY } = this.pickRandomSafePlacement(layout, this.active.seed);
      this.active = {
        ...this.active,
        layout,
        side,
        originX,
        originY,
        animateReveal: false,
      };
    }
  }

  render(now: number): EffectFrame {
    const letters: RenderLetter[] = [];
    const sparks: Spark[] = [];
    let stillAnimating = false;
    const masterOpacity = this.userOpacity;

    // 1. Dissolving lines: console ASCII degradation + gentle vertical cascade
    const aliveGroups: DissolvingGroup[] = [];
    for (const group of this.dissolving) {
      if (now >= group.endAtMs) continue;
      aliveGroups.push(group);
      stillAnimating = true;

      for (const g of group.glyphs) {
        const elapsed = now - group.startAtMs;
        const tDetach = elapsed - g.detachAtMs;

        if (tDetach < 0) {
          const preScan = smoothstep(-75, 0, tDetach);
          letters.push({
            entry: this.atlas.getGlyph(g.char, g.fontSize),
            x: g.originX,
            y: g.originY,
            rotation: 0,
            scale: 1,
            opacity: 0.90 * masterOpacity,
            accent: preScan * 0.85,
            flash: preScan * 0.45,
          });
          continue;
        }

        if (tDetach >= g.lifetimeMs) continue;

        const sec = tDetach / 1000;
        const frac = tDetach / g.lifetimeMs;

        const x = g.originX + g.vx * sec;
        const y = g.originY + g.vy * sec + 0.5 * g.gravity * sec * sec;

        let displayChar = g.char;
        let accent = 0.25;
        if (frac > 0.10) {
          const stageIdx = Math.min(
            DECAY_STAGES.length - 1,
            Math.floor(((frac - 0.10) / 0.82) * DECAY_STAGES.length),
          );
          displayChar = DECAY_STAGES[stageIdx];
          accent = 0.85 * (1 - frac * 0.55);
        }

        const edgeFade = smoothstep(0, 20, Math.min(x, this.size.width - x, y, this.size.height - y));
        const flicker = 0.82 + 0.18 * Math.sin(sec * 18 + g.phase);
        const fadeOut = 1 - smoothstep(0.32, 1.0, frac);

        letters.push({
          entry: this.atlas.getGlyph(displayChar, g.fontSize),
          x,
          y,
          rotation: 0,
          scale: 1 - 0.12 * frac,
          opacity: clamp01(fadeOut * edgeFade * flicker * masterOpacity),
          accent,
          flash: (1 - smoothstep(0, 0.14, sec)) * 0.5,
        });
      }

      for (const s of group.sparks) {
        const ageMs = now - group.startAtMs - s.spawnAtMs;
        if (ageMs < 0 || ageMs >= s.lifetimeMs) continue;
        const sec = ageMs / 1000;
        const frac = ageMs / s.lifetimeMs;
        const x = s.x + s.vx * sec;
        const y = s.y + s.vy * sec + 0.5 * s.gravity * sec * sec;
        const edge = smoothstep(0, 14, Math.min(x, this.size.width - x, y, this.size.height - y));
        const alpha = (1 - smoothstep(0.2, 1.0, frac)) * edge * 0.88 * masterOpacity;
        if (alpha > 0.01) {
          sparks.push({ x, y, radius: s.radius, alpha, warmth: s.warmth });
        }
      }
    }
    this.dissolving = aliveGroups;

    // 2. Active line: term-player (music-cli) per-word karaoke highlighting!
    //    - sung words: crisp bright phosphor
    //    - active word: vivid cover accent color + luminous terminal underline `─`
    //    - upcoming words: dimmed soft phosphor waiting for their beat
    if (this.active) {
      const active = this.active;
      const elapsedMs = this.currentLineElapsedMs(active, now);

      // Keep animating while block is entering, or while real-time karaoke word highlight is progressing.
      // For estimated plain lyrics (no timecodes), stop animating right after the entrance finishes (0 CPU idle).
      const enterLimitMs = Math.max(BLOCK_DRIFT_MS, ENTRY_DECODE_MS + 160);
      if (active.animateReveal) {
        if (active.estimatedTiming) {
          if (elapsedMs < enterLimitMs) stillAnimating = true;
        } else if (elapsedMs < active.effectiveDurMs + 160) {
          stillAnimating = true;
        }
      }

      const blockT = active.animateReveal ? easeOutCubic(elapsedMs / BLOCK_DRIFT_MS) : 1;
      const blockDriftY = (1 - blockT) * 12;
      const blockDriftX = active.side === "left" ? -(1 - blockT) * 9 : (1 - blockT) * 9;

      // Determine active word index exactly like term-player's `build_active_word_line`
      const progress = clamp01(elapsedMs / active.effectiveDurMs);
      let activeWordIdx = active.wordCumulativeEnd.length - 1;
      for (let i = 0; i < active.wordCumulativeEnd.length; i++) {
        if (progress < active.wordCumulativeEnd[i]) {
          activeWordIdx = i;
          break;
        }
      }

      // Subtle terminal prompt chevron `›` at the start of the first row
      const promptEntry = this.atlas.getGlyph(PROMPT_CHAR, active.layout.fontSize);
      const underlineEntry = this.atlas.getGlyph(UNDERLINE_CHAR, active.layout.fontSize);
      const firstLetter = active.layout.letters[0];
      if (firstLetter) {
        letters.push({
          entry: promptEntry,
          x: active.originX - promptEntry.advance * 1.15 + blockDriftX,
          y: active.originY + firstLetter.ry + blockDriftY,
          rotation: 0,
          scale: 1,
          opacity: 0.62 * blockT * masterOpacity,
          accent: 0.95,
          flash: 0,
        });
      }

      for (const letter of active.layout.letters) {
        const baseX = active.originX + letter.rx + blockDriftX;
        const baseY = active.originY + letter.ry + blockDriftY;

        if (!active.animateReveal) {
          letters.push({
            entry: letter.entry,
            x: baseX,
            y: baseY,
            rotation: 0,
            scale: 1,
            opacity: masterOpacity,
            accent: 0,
            flash: 0,
          });
          continue;
        }

        // Quick soft console ASCII decode on line entrance (first ~155ms, staggered lightly across chars)
        const charEnterDelay = Math.min(letter.charIndex * 7, 140);
        const charEnterAge = elapsedMs - charEnterDelay;
        if (charEnterAge < 0) continue;

        let entry = letter.entry;
        let isDecoding = false;
        if (charEnterAge < ENTRY_DECODE_MS) {
          isDecoding = true;
          const step = Math.floor(charEnterAge / 45);
          const idx = Math.abs((active.seed + letter.charIndex * 11 + step * 7) % SCRAMBLE_GLYPHS.length);
          entry = this.atlas.getGlyph(SCRAMBLE_GLYPHS[idx], active.layout.fontSize);
        }

        const enterAlpha = easeOutCubic(charEnterAge / 140);

        let wordOpacity = 0.94;
        let accent = 0.14;
        let flash = 0;
        let scale = 1.0;
        let showUnderline = false;

        if (!active.estimatedTiming) {
          const isCurrentWord = letter.wordIndex === activeWordIdx;
          const isSungWord = letter.wordIndex < activeWordIdx;

          // term-player 3-state styling:
          //   current word -> cover accent (1.0) + bright + underline
          //   sung word    -> crisp bright light phosphor (0.96)
          //   upcoming     -> dimmed waiting phosphor (0.46)
          wordOpacity = 0.46;
          accent = 0;

          if (isCurrentWord) {
            wordOpacity = 1.0;
            accent = 1.0;
            flash = 0.16;
            scale = 1.02;
            showUnderline = !isDecoding;
          } else if (isSungWord) {
            wordOpacity = 0.96;
            accent = 0.0;
          }
        }

        if (isDecoding) {
          accent = Math.max(accent, 0.85);
          flash = Math.max(flash, 0.35);
        }

        letters.push({
          entry,
          x: baseX,
          y: baseY,
          rotation: 0,
          scale,
          opacity: clamp01(enterAlpha * wordOpacity * masterOpacity),
          accent,
          flash,
        });

        // Luminous terminal underline `─` under every character of the active word (term-player UNDERLINED)
        if (showUnderline) {
          letters.push({
            entry: underlineEntry,
            x: baseX,
            y: baseY + active.layout.fontSize * 0.54,
            rotation: 0,
            scale: 1.08,
            opacity: clamp01(enterAlpha * 0.90 * masterOpacity),
            accent: 1.0,
            flash: 0.22,
          });
        }
      }
    }

    return {
      atlas: this.atlas,
      letters,
      sparks,
      animate: stillAnimating,
    };
  }

  reset(): void {
    this.active = null;
    this.dissolving = [];
    this.clockAnchorSongMs = null;
  }

  dispose(): void {
    this.reset();
    this.atlas.reset();
  }

  private safeZones(): [SafeRect, SafeRect] {
    const w = this.size.width;
    const h = this.size.height;
    const left: SafeRect = {
      side: "left",
      minX: Math.round(w * 0.105),
      maxX: Math.round(w * 0.41),
      minY: Math.round(h * 0.16),
      maxY: Math.round(h * 0.74),
    };
    const right: SafeRect = {
      side: "right",
      minX: Math.round(w * 0.59),
      maxX: Math.round(w * 0.905),
      minY: Math.round(h * 0.15),
      maxY: Math.round(h * 0.77),
    };
    const raw=typeof document!=="undefined"?document.body?.dataset?.zones:null;
    if(raw){
      const rects=JSON.parse(raw) as number[][];
      [left,right].forEach((r,i)=>{
        const [x,y,width,height]=rects[i];
        r.minX=Math.round(x*w);r.maxX=Math.round((x+width)*w);
        r.minY=Math.round(y*h);r.maxY=Math.round((y+height)*h);
      });
    }
    return [left, right];
  }

  private maxBlockWidth(): number {
    const [left, right] = this.safeZones();
    const zoneW = Math.min(left.maxX - left.minX, right.maxX - right.minX);
    return Math.max(180, Math.min(Math.floor(zoneW * 0.84), 460));
  }

  private pickRandomSafePlacement(
    layout: LaidOutLine,
    seed: number,
  ): { side: "left" | "right"; originX: number; originY: number } {
    const rand = lcg(seed ^ 0x51a7c3d1);
    const [left, right] = this.safeZones();

    let side: "left" | "right";
    if (!this.lastSide) {
      side = rand() < 0.5 ? "left" : "right";
    } else if (rand() < 0.78) {
      side = this.lastSide === "left" ? "right" : "left";
    } else {
      side = this.lastSide;
    }

    const zone = side === "left" ? left : right;
    const promptPad = Math.ceil(layout.fontSize * 1.1);
    const minX = zone.minX + promptPad;
    const maxX = Math.max(minX, zone.maxX - layout.width - 12);
    const originX = minX + rand() * (maxX - minX);

    const minY = zone.minY;
    const maxY = Math.max(minY, zone.maxY - layout.height - 24);
    const prevSideY = side === "left" ? this.lastLeftY : this.lastRightY;

    let originY = minY + rand() * (maxY - minY);
    if (prevSideY !== null && maxY - minY > layout.height + 64) {
      const minGap = layout.height + 58;
      for (let attempt = 0; attempt < 6; attempt++) {
        const candidate = minY + rand() * (maxY - minY);
        if (Math.abs(candidate - prevSideY) >= minGap) {
          originY = candidate;
          break;
        }
      }
    }

    this.lastSide = side;
    if (side === "left") this.lastLeftY = originY;
    else this.lastRightY = originY;

    return { side, originX, originY };
  }

  private currentLineElapsedMs(active: ActiveLine, now: number): number {
    if (this.clockAnchorSongMs !== null && active.cue.endMs > active.cue.startMs) {
      const predictedSongMs = this.clockAnchorSongMs + (now - this.clockAnchorPerfMs) * this.clockRate;
      const fromSong = predictedSongMs - active.cue.startMs;
      if (fromSong >= -120 && fromSong <= (active.cue.endMs - active.cue.startMs) + 2000) {
        return Math.max(0, fromSong);
      }
    }
    return Math.max(0, now - active.startAtMs);
  }

  /**
   * Matches term-player (`music-cli`) `build_active_word_line`:
   * each word weight = char_count + 1.2, effective duration = clamp(end - start, 400, 7500).
   */
  private computeKaraokeWords(cue: Cue, layout: LaidOutLine): {
    effectiveDurMs: number;
    wordCumulativeEnd: number[];
  } {
    const rawDur = cue.endMs > cue.startMs ? cue.endMs - cue.startMs : 3500;
    const effectiveDurMs = Math.max(400, Math.min(7500, rawDur));

    const counts = new Array<number>(layout.wordCount).fill(0);
    for (const l of layout.letters) {
      counts[l.wordIndex] = (counts[l.wordIndex] ?? 0) + 1;
    }

    const weights = counts.map((c) => Math.max(1, c) + 1.2);
    const total = Math.max(1, weights.reduce((a, b) => a + b, 0));
    const wordCumulativeEnd: number[] = [];
    let acc = 0;
    for (const w of weights) {
      acc += w;
      wordCumulativeEnd.push(acc / total);
    }
    return { effectiveDurMs, wordCumulativeEnd };
  }

  private spawnDissolve(line: ActiveLine, now: number, seed: number): void {
    const rand = lcg(seed ^ line.cue.cueId);
    const glyphs: FallingAscii[] = [];
    const sparks: PhosphorSpark[] = [];
    const totalChars = Math.max(1, line.layout.letters.length);
    const stepMs = Math.min(DETACH_STEP_MS, 380 / totalChars);
    let maxEnd = now;

    const sparkBudget = Math.floor(PARTICLE_LIMIT / 2);
    const sparksPerChar = Math.max(1, Math.min(2, Math.floor(sparkBudget / totalChars)));

    for (let i = 0; i < line.layout.letters.length; i++) {
      const letter = line.layout.letters[i];
      const ox = line.originX + letter.rx;
      const oy = line.originY + letter.ry;
      const detachAtMs = i * stepMs + rand() * 24;
      const lifetimeMs = 820 + rand() * 480;

      glyphs.push({
        char: letter.char,
        fontSize: line.layout.fontSize,
        originX: ox,
        originY: oy,
        detachAtMs,
        vx: -10 + rand() * 20,
        vy: 14 + rand() * 34,
        gravity: 115 + rand() * 70,
        lifetimeMs,
        phase: rand() * Math.PI * 2,
      });

      maxEnd = Math.max(maxEnd, now + detachAtMs + lifetimeMs);

      for (let s = 0; s < sparksPerChar; s++) {
        const sLife = 440 + rand() * 460;
        const spawnAtMs = detachAtMs + rand() * 60;
        sparks.push({
          spawnAtMs,
          x: ox + (-5 + rand() * 10),
          y: oy + (-4 + rand() * 8),
          vx: -20 + rand() * 40,
          vy: 10 + rand() * 36,
          gravity: 85 + rand() * 55,
          lifetimeMs: sLife,
          radius: 1.0 + rand() * 1.4,
          warmth: rand(),
        });
        maxEnd = Math.max(maxEnd, now + spawnAtMs + sLife);
      }
    }

    this.dissolving.push({
      startAtMs: now,
      endAtMs: maxEnd + 40,
      glyphs,
      sparks,
    });
  }
}

function lcg(seed: number): () => number {
  let state = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
