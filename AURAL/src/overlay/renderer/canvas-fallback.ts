import type { EffectFrame, Renderer, RgbColor, Size } from "./effect-preset";

export class CanvasFallback implements Renderer {
  private size: Size = { width: 1, height: 1, ratio: 1 };
  private readonly context: CanvasRenderingContext2D;
  private readonly sparkSprite = document.createElement("canvas");
  private sparkColorKey = "";

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("Canvas 2D недоступен");
    this.context = context;
    this.sparkSprite.width = 24;
    this.sparkSprite.height = 24;
  }

  private ensureSparkSprite(rgb: RgbColor): void {
    const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    if (key === this.sparkColorKey) return;
    this.sparkColorKey = key;
    const sctx = this.sparkSprite.getContext("2d")!;
    sctx.clearRect(0, 0, 24, 24);
    const grad = sctx.createRadialGradient(12, 12, 0, 12, 12, 12);
    grad.addColorStop(0, "rgba(255, 255, 255, 1)");
    grad.addColorStop(0.32, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.92)`);
    grad.addColorStop(0.62, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.30)`);
    grad.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 24, 24);
  }

  resize(size: Size): void {
    this.size = size;
    this.canvas.width = Math.max(1, Math.round(size.width * size.ratio));
    this.canvas.height = Math.max(1, Math.round(size.height * size.ratio));
    this.context.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
  }

  draw(frame: EffectFrame): void {
    this.clear();
    const ctx = this.context;

    if (frame.sparks.length > 0) {
      this.ensureSparkSprite(frame.atlas.accentRgb);
      for (const s of frame.sparks) {
        const r = s.radius * 3.0;
        ctx.globalAlpha = s.alpha;
        ctx.drawImage(this.sparkSprite, s.x - r, s.y - r, r * 2, r * 2);
      }
    }

    const r = frame.atlas.ratio;
    for (const l of frame.letters) {
      if (l.opacity <= 0.005) continue;
      const e = l.entry;
      ctx.save();
      ctx.translate(l.x, l.y);
      if (l.rotation !== 0) ctx.rotate(l.rotation);
      if (l.scale !== 1) ctx.scale(l.scale, l.scale);

      const hw = e.sw / 2;
      const hh = e.sh / 2;

      if (l.accent < 0.99) {
        ctx.globalAlpha = l.opacity * (1 - l.accent);
        ctx.drawImage(
          frame.atlas.normalCanvas,
          e.sx * r, e.sy * r, e.sw * r, e.sh * r,
          -hw, -hh, e.sw, e.sh,
        );
      }
      if (l.accent > 0.01) {
        ctx.globalAlpha = l.opacity * l.accent;
        ctx.drawImage(
          frame.atlas.accentCanvas,
          e.sx * r, e.sy * r, e.sw * r, e.sh * r,
          -hw, -hh, e.sw, e.sh,
        );
      }
      ctx.restore();
    }

    ctx.globalAlpha = 1;
  }

  clear(): void {
    this.context.clearRect(0, 0, this.size.width, this.size.height);
  }

  dispose(): void {
    this.clear();
  }
}
