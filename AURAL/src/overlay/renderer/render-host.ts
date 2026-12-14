import type { OverlaySnapshot, RendererKind, RenderMetrics } from "../../shared/protocol";
import { CanvasFallback } from "./canvas-fallback";
import { PARTICLE_LIMIT, type Renderer, type Size } from "./effect-preset";
import { Overtone } from "./overtone";
import { WebglRenderer } from "./webgl";

const FRAME_INTERVAL = 1000 / 60;
const MAX_PIXELS = 2_600_000;

type SnapshotWithTiming = OverlaySnapshot & {
  positionMs?: number | null;
  playbackRate?: number;
  accentColor?: [number, number, number] | null;
  scale?: number;
  opacity?: number;
};

export class RenderHost {
  private readonly webgl = document.createElement("canvas");
  private readonly canvas2d = document.createElement("canvas");
  private readonly preset = new Overtone();
  private readonly observer: ResizeObserver;
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private renderer: Renderer | null = null;
  private kind: RendererKind | null = null;
  private requested: RendererKind = "webgl2";
  private fallback: string | null = null;
  private webglBlocked = false;
  private restores = 0;
  private snapshot: SnapshotWithTiming | null = null;
  private size: Size = { width: 1, height: 1, ratio: 1 };
  private frameId: number | null = null;
  private drawAfter = 0;
  private rafTicks = 0;
  private draws = 0;
  private transitionDraws = 0;
  private transitionCpu = 0;
  private transitionStart = 0;
  private lastReport = 0;

  constructor(
    private readonly surface: HTMLElement,
    private readonly report: (metrics: RenderMetrics) => void,
  ) {
    surface.replaceChildren(this.webgl, this.canvas2d);
    this.webgl.addEventListener("webglcontextlost", this.contextLost);
    this.webgl.addEventListener("webglcontextrestored", this.contextRestored);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(surface);
    this.resize();
  }

  update(rawSnapshot: OverlaySnapshot): void {
    const snapshot = rawSnapshot as SnapshotWithTiming;
    const previous = this.snapshot;
    this.snapshot = snapshot;

    const rendererChanged = !this.renderer || this.requested !== snapshot.renderer;
    if (rendererChanged) {
      this.requested = snapshot.renderer;
      this.configureRenderer();
    }

    const now = performance.now();
    const appearanceChanged = previous !== null && (
      previous.appearanceRevision !== snapshot.appearanceRevision
      || previous.scale !== snapshot.scale
      || previous.opacity !== snapshot.opacity
    );
    if (snapshot.scale !== undefined || snapshot.opacity !== undefined) {
      this.preset.setAppearance(snapshot.scale ?? 1.0, snapshot.opacity ?? 1.0);
    }
    if (snapshot.accentColor !== undefined) {
      this.preset.setAccentColor(snapshot.accentColor ?? null);
    }
    if (snapshot.positionMs !== undefined) {
      this.preset.onClockSync(snapshot.positionMs ?? null, snapshot.playbackRate ?? 1, now);
    }

    const reset = rendererChanged
      || !previous
      || previous.visibility !== snapshot.visibility
      || previous.windowGeneration !== snapshot.windowGeneration
      || (snapshot.transitionReason === "reset" && (
        previous.cue?.cueId !== snapshot.cue?.cueId
        || previous.trackGeneration !== snapshot.trackGeneration
        || previous.timelineEpoch !== snapshot.timelineEpoch
      ));

    if (snapshot.visibility === "Hidden") {
      this.stop();
      this.preset.reset();
      if (previous?.visibility !== "Hidden") this.renderer?.clear();
      this.reportMetrics();
      return;
    }

    if (!snapshot.cue) {
      if (previous?.cue && !reset && snapshot.visibility === "Visible" && !this.reducedMotion.matches) {
        // Gently dissolve the outgoing line into falling letters when entering an instrumental gap
        const seed = previous.cue.cueId ^ (snapshot.trackGeneration * 65537);
        this.preset.dissolveCurrent(now, seed);
        this.startLoop(now);
      } else {
        this.stop();
        this.preset.reset();
        this.renderer?.clear();
      }
      this.reportMetrics();
      return;
    }

    const cueChanged = previous?.cue?.cueId !== snapshot.cue.cueId;
    if (reset || cueChanged) {
      this.present(snapshot, !reset && cueChanged, true);
    } else if (appearanceChanged) {
      this.drawSafely(now);
    }
  }

  private configureRenderer(): void {
    this.stop();
    this.renderer?.clear();
    this.renderer?.dispose();
    this.renderer = null;
    this.kind = null;
    if (this.requested === "webgl2" && !this.webglBlocked) {
      try {
        this.renderer = new WebglRenderer(this.webgl);
        this.kind = "webgl2";
        this.fallback = null;
      } catch (error) {
        this.webglBlocked = true;
        this.fallback = String(error);
      }
    }
    if (!this.renderer) {
      this.renderer = new CanvasFallback(this.canvas2d);
      this.kind = "canvas2d";
    }
    this.webgl.hidden = this.kind !== "webgl2";
    this.canvas2d.hidden = this.kind !== "canvas2d";
    this.renderer.resize(this.size);
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.surface;
    if (width <= 0 || height <= 0) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2.0, Math.sqrt(MAX_PIXELS / (width * height)));
    if (width === this.size.width && height === this.size.height && ratio === this.size.ratio) return;
    this.size = { width, height, ratio };
    this.stop();
    try {
      this.renderer?.resize(this.size);
      this.preset.onResize(this.size);
      if (this.snapshot && this.snapshot.visibility !== "Hidden") this.drawSafely(performance.now());
    } catch (error) {
      this.failRenderer(error);
    }
    this.reportMetrics();
  }

  private present(snapshot: SnapshotWithTiming, dissolve: boolean, motion: boolean): void {
    if (!snapshot.cue || snapshot.visibility === "Hidden") return;
    this.stop();
    if (!dissolve) this.preset.reset();
    const now = performance.now();
    const deliveryAge = Math.max(0, snapshot.sentMonoMs - snapshot.targetMonoMs);
    const animate = motion && snapshot.visibility === "Visible" && !this.reducedMotion.matches;
    const seed = snapshot.cue.cueId ^ (snapshot.trackGeneration * 65537);
    try {
      this.preset.onCueChange(
        snapshot.cue,
        seed,
        {
          startAtMs: now - deliveryAge,
          positionMs: snapshot.positionMs,
          playbackRate: snapshot.playbackRate,
          estimatedTiming: snapshot.estimatedTiming,
        },
        animate,
        dissolve && animate,
      );
      if (snapshot.nextCue) this.preset.prepare(snapshot.nextCue);
    } catch (error) {
      this.failRenderer(error);
      return;
    }
    this.startLoop(now);
    this.reportMetrics();
  }

  private startLoop(now: number): void {
    this.transitionStart = now;
    this.transitionDraws = 0;
    this.transitionCpu = 0;
    this.lastReport = now;
    this.drawAfter = now + FRAME_INTERVAL;
    this.drawSafely(now);
  }

  private stop(): void {
    if (this.frameId !== null) cancelAnimationFrame(this.frameId);
    this.frameId = null;
  }

  private tick = (now: number): void => {
    this.frameId = null;
    if (!this.snapshot || this.snapshot.visibility === "Hidden") return;
    this.rafTicks++;
    if (now + 0.6 < this.drawAfter) {
      this.frameId = requestAnimationFrame(this.tick);
      return;
    }
    const behind = Math.max(0, now - this.drawAfter);
    this.drawAfter += (1 + Math.floor(behind / FRAME_INTERVAL)) * FRAME_INTERVAL;
    this.drawSafely(now);
    if (this.frameId === null || now - this.lastReport >= 250) {
      this.lastReport = now;
      this.reportMetrics();
    }
  };

  private drawSafely(now: number): void {
    try {
      const start = performance.now();
      const frame = this.preset.render(now);
      this.renderer?.draw(frame);
      this.draws++;
      this.transitionDraws++;
      this.transitionCpu += performance.now() - start;
      if (frame.animate) this.frameId = requestAnimationFrame(this.tick);
    } catch (error) {
      this.failRenderer(error);
    }
  }

  private failRenderer(error: unknown): void {
    this.stop();
    this.fallback = String(error);
    if (this.kind === "webgl2") {
      this.webglBlocked = true;
      this.configureRenderer();
      if (this.snapshot) this.present(this.snapshot, false, false);
    } else {
      this.renderer?.clear();
      this.reportMetrics();
    }
  }

  private contextLost = (event: Event): void => {
    event.preventDefault();
    this.webglBlocked = true;
    if (this.kind === "webgl2") this.failRenderer("Потерян контекст WebGL2");
  };

  private contextRestored = (): void => {
    if (this.restores++ !== 0 || this.requested !== "webgl2") return;
    this.webglBlocked = false;
    this.configureRenderer();
    if (this.snapshot) this.present(this.snapshot, false, false);
    this.reportMetrics();
  };

  private reportMetrics(): void {
    const elapsed = this.lastReport - this.transitionStart;
    const target = this.kind === "webgl2" ? this.webgl : this.canvas2d;
    this.report({
      renderer: this.kind,
      pendingRaf: this.frameId === null ? 0 : 1,
      rafTicks: this.rafTicks,
      draws: this.draws,
      fps: elapsed > 0 ? Math.max(0, this.transitionDraws - 1) * 1000 / elapsed : 0,
      drawMs: this.transitionDraws ? this.transitionCpu / this.transitionDraws : 0,
      framebuffer: [target.width, target.height],
      particleLimit: PARTICLE_LIMIT,
      fallback: this.fallback,
    });
  }

  dispose(): void {
    this.stop();
    this.observer.disconnect();
    this.webgl.removeEventListener("webglcontextlost", this.contextLost);
    this.webgl.removeEventListener("webglcontextrestored", this.contextRestored);
    this.preset.dispose();
    this.renderer?.dispose();
  }
}
