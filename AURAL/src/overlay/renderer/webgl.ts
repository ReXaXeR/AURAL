import type { EffectFrame, LetterAtlasSurface, Renderer, Size } from "./effect-preset";
import { letterFragment, letterVertex, sparkFragment, sparkVertex } from "./webgl-shaders";

function required<T>(value: T | null, label: string): T {
  if (!value) throw new Error("WebGL2: " + label);
  return value;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = required(gl.createShader(type), "шейдер недоступен");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error("WebGL2: " + error);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const program = required(gl.createProgram(), "программа недоступна");
  const vert = compile(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compile(gl, gl.FRAGMENT_SHADER, fragSrc);
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error("WebGL2: " + error);
  }
  return program;
}

export class WebglRenderer implements Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly letterProg: WebGLProgram;
  private readonly letterViewport: WebGLUniformLocation | null;
  private readonly letterNormalLoc: WebGLUniformLocation | null;
  private readonly letterAccentLoc: WebGLUniformLocation | null;
  private readonly letterAccentColorLoc: WebGLUniformLocation | null;
  private readonly letterVao: WebGLVertexArrayObject;
  private readonly letterBuf: WebGLBuffer;

  private readonly sparkProg: WebGLProgram;
  private readonly sparkViewport: WebGLUniformLocation | null;
  private readonly sparkAccentColorLoc: WebGLUniformLocation | null;
  private readonly sparkVao: WebGLVertexArrayObject;
  private readonly sparkBuf: WebGLBuffer;

  private readonly normalTex: WebGLTexture;
  private readonly accentTex: WebGLTexture;
  private uploadedAtlasVersion = -1;
  private size: Size = { width: 1, height: 1, ratio: 1 };

  private letterData = new Float32Array(256 * 13);
  private sparkData = new Float32Array(256 * 5);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.gl = required(
      canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
      }),
      "контекст недоступен",
    );

    const gl = this.gl;
    this.letterProg = link(gl, letterVertex, letterFragment);
    this.letterViewport = gl.getUniformLocation(this.letterProg, "viewport");
    this.letterNormalLoc = gl.getUniformLocation(this.letterProg, "normalAtlas");
    this.letterAccentLoc = gl.getUniformLocation(this.letterProg, "accentAtlas");
    this.letterAccentColorLoc = gl.getUniformLocation(this.letterProg, "accentColor");

    this.letterVao = required(gl.createVertexArray(), "VAO букв недоступен");
    this.letterBuf = required(gl.createBuffer(), "буфер букв недоступен");
    gl.bindVertexArray(this.letterVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.letterBuf);
    const letterStride = 13 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, letterStride, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, letterStride, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, letterStride, 32);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, letterStride, 48);
    gl.vertexAttribDivisor(3, 1);

    this.sparkProg = link(gl, sparkVertex, sparkFragment);
    this.sparkViewport = gl.getUniformLocation(this.sparkProg, "viewport");
    this.sparkAccentColorLoc = gl.getUniformLocation(this.sparkProg, "accentColor");
    this.sparkVao = required(gl.createVertexArray(), "VAO искр недоступен");
    this.sparkBuf = required(gl.createBuffer(), "буфер искр недоступен");
    gl.bindVertexArray(this.sparkVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sparkBuf);
    const sparkStride = 5 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, sparkStride, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, sparkStride, 16);
    gl.vertexAttribDivisor(1, 1);

    this.normalTex = this.createTexture();
    this.accentTex = this.createTexture();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  private createTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = required(gl.createTexture(), "текстура недоступна");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private syncAtlas(atlas: LetterAtlasSurface): void {
    if (this.uploadedAtlasVersion === atlas.version) return;
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.normalCanvas);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.accentTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.accentCanvas);
    this.uploadedAtlasVersion = atlas.version;
  }

  resize(size: Size): void {
    this.size = size;
    this.canvas.width = Math.max(1, Math.round(size.width * size.ratio));
    this.canvas.height = Math.max(1, Math.round(size.height * size.ratio));
  }

  draw(frame: EffectFrame): void {
    this.clear();
    const gl = this.gl;
    const [ar, ag, ab] = frame.atlas.accentRgb;
    const nr = ar / 255;
    const ng = ag / 255;
    const nb = ab / 255;

    if (frame.sparks.length > 0) {
      const needed = frame.sparks.length * 5;
      if (this.sparkData.length < needed) this.sparkData = new Float32Array(needed * 2);
      let off = 0;
      for (const s of frame.sparks) {
        this.sparkData[off++] = s.x;
        this.sparkData[off++] = s.y;
        this.sparkData[off++] = s.radius;
        this.sparkData[off++] = s.alpha;
        this.sparkData[off++] = s.warmth;
      }
      gl.bindVertexArray(this.sparkVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sparkBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.sparkData.subarray(0, off), gl.DYNAMIC_DRAW);
      gl.useProgram(this.sparkProg);
      gl.uniform2f(this.sparkViewport, this.size.width, this.size.height);
      gl.uniform3f(this.sparkAccentColorLoc, nr, ng, nb);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.sparks.length);
    }

    if (frame.letters.length > 0) {
      this.syncAtlas(frame.atlas);
      const invW = 1 / frame.atlas.width;
      const invH = 1 / frame.atlas.height;
      const needed = frame.letters.length * 13;
      if (this.letterData.length < needed) this.letterData = new Float32Array(needed * 2);
      let off = 0;
      for (const l of frame.letters) {
        const e = l.entry;
        this.letterData[off++] = l.x;
        this.letterData[off++] = l.y;
        this.letterData[off++] = l.rotation;
        this.letterData[off++] = l.scale;
        this.letterData[off++] = e.sx * invW;
        this.letterData[off++] = e.sy * invH;
        this.letterData[off++] = e.sw * invW;
        this.letterData[off++] = e.sh * invH;
        this.letterData[off++] = e.sw;
        this.letterData[off++] = e.sh;
        this.letterData[off++] = l.opacity;
        this.letterData[off++] = l.accent;
        this.letterData[off++] = l.flash;
      }
      gl.bindVertexArray(this.letterVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.letterBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.letterData.subarray(0, off), gl.DYNAMIC_DRAW);
      gl.useProgram(this.letterProg);
      gl.uniform2f(this.letterViewport, this.size.width, this.size.height);
      gl.uniform3f(this.letterAccentColorLoc, nr, ng, nb);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
      gl.uniform1i(this.letterNormalLoc, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.accentTex);
      gl.uniform1i(this.letterAccentLoc, 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.letters.length);
    }
  }

  clear(): void {
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.normalTex);
    gl.deleteTexture(this.accentTex);
    gl.deleteBuffer(this.letterBuf);
    gl.deleteBuffer(this.sparkBuf);
    gl.deleteVertexArray(this.letterVao);
    gl.deleteVertexArray(this.sparkVao);
    gl.deleteProgram(this.letterProg);
    gl.deleteProgram(this.sparkProg);
  }
}
