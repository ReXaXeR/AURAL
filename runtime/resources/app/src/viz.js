'use strict';
// Визуалы под музыку — общее ядро для компьютера (src/app.js) и телефона (web/app.js, файл отдаёт lib/phone.js).
//  • Источник: на компьютере — живой анализатор Web Audio (analyserSource: после эффектов, до громкости);
//    на телефоне — спектр трека, заранее посчитанный компьютером, по текущему времени (framesSource):
//    iOS не умеет одновременно анализировать звук и играть его в фоне.
//  • Стили: ring — круглая вращающаяся обложка, лучи спектра вокруг, искры на сильных долях;
//    aura — «дышащая» обложка с цветной тенью, лучи света и огоньки; waves — волны спектра с гребнями и линия звука.
//  • Цвета — из обложки (vizPalette).
//  • Размытое (пятна, свечение, лучи) рисуется на холсте в 4 раза меньше и растягивается: выглядит так же,
//    а работы в разы меньше — важно, если у компьютера рисует процессор, а не видеокарта.
(function (root) {
  const NB = 64; // полос спектра (от 32 Гц до 16 кГц, логарифмически)
  const SOFT = 4; // во сколько раз меньше холст для размытого
  const DEFAULT_PAL = ['#7c8cff', '#ff5a8a', '#4cc9f0'];
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const hexRgb = h => { const n = parseInt(String(h).replace('#', ''), 16) || 0; return [n >> 16, (n >> 8) & 255, n & 255]; };

  // Автоусиление по полосам: каждая полоса показывает последние 24 дБ ниже своего недавнего пика.
  // Иначе с басбустом бас всегда «в потолке», а верха еле видно. pk — пики (0..1 = −90..−10 дБ), dt — секунды
  const AGC = { win: 0.3, fall: 0.02, floor: 0.42 };
  function agc(v, pk, k, dt) {
    pk[k] = Math.max(v, pk[k] - dt * AGC.fall, AGC.floor);
    return clamp((v - pk[k] + AGC.win) / AGC.win, 0, 1) ** 1.6;
  }

  // ── Источник: живой звук ──
  // lag() — на сколько секунд звук в наушниках отстаёт от анализатора (запас выхода, src/fx.js FX.lag): картинку
  // показываем с той же задержкой, иначе она опережала бы музыку (на телефоне — без задержки)
  function analyserSource(an, { lag = null } = {}) {
    an.smoothingTimeConstant = 0.35; // сглаживаем сами (быстрая атака, медленный спад), а сильные доли так видно лучше
    an.minDecibels = -90; an.maxDecibels = -10; // с запасом сверху: громкий бас не упирается в потолок
    const pk = new Float32Array(NB).fill(0.6);
    const freq = new Uint8Array(an.frequencyBinCount), wave = new Uint8Array(an.fftSize);
    const binHz = an.context.sampleRate / an.fftSize;
    const ranges = [];
    for (let k = 0; k < NB; k++) {
      const lo = 32 * Math.pow(16000 / 32, k / NB), hi = 32 * Math.pow(16000 / 32, (k + 1) / NB);
      const a = Math.max(1, Math.floor(lo / binHz)), b = Math.min(freq.length - 1, Math.max(a, Math.floor(hi / binHz)));
      ranges.push([a, b]);
    }
    const lowA = Math.max(1, Math.floor(35 / binHz)), lowB = Math.ceil(160 / binHz);
    const beat = beatDetector();
    const fresh = (o, dt) => {
      an.getByteFrequencyData(freq); an.getByteTimeDomainData(wave);
      for (let k = 0; k < NB; k++) {
        const [a, b] = ranges[k]; let m = 0;
        for (let i = a; i <= b; i++) if (freq[i] > m) m = freq[i];
        o.bands[k] = agc(m / 255, pk, k, dt);
      }
      let low = 0; for (let i = lowA; i <= lowB; i++) low += freq[i];
      o.beat = beat(low / (lowB - lowA + 1) / 255);
      const n = o.wave.length, step = wave.length / n;
      for (let i = 0; i < n; i++) o.wave[i] = (wave[Math.floor(i * step)] - 128) / 128;
      o.hasWave = true;
    };
    // Очередь кадров для задержки: { t, bands, wave, beat }; кадры переиспользуются (без мусора на каждый кадр)
    const q = [], pool = [];
    return {
      read(o, dt) {
        const d = lag ? lag() * 1000 : 0;
        if (!(d > 15)) { q.length = 0; return fresh(o, dt); }
        const f = pool.pop() || { bands: new Float32Array(o.bands.length), wave: new Float32Array(o.wave.length) };
        fresh(f, dt); f.t = performance.now();
        q.push(f);
        // самый свежий кадр, который уже «прозвучал»; более старые — обратно в запас
        let k = -1; for (let i = 0; i < q.length && q[i].t <= f.t - d; i++) k = i;
        const show = k >= 0 ? q[k] : q[0];
        o.bands.set(show.bands); o.wave.set(show.wave); o.beat = show.beat; o.hasWave = true;
        if (k > 0) pool.push(...q.splice(0, k));
        if (q.length > 120) pool.push(...q.splice(0, q.length - 120));
      },
    };
  }
  // Сильная доля: резкий рост низких частот заметно выше обычного для последней секунды
  function beatDetector() {
    const hist = []; let prev = 0, at = 0;
    return v => {
      const d = Math.max(0, v - prev); prev = v;
      hist.push(d); if (hist.length > 60) hist.shift();
      const mean = hist.reduce((s, x) => s + x, 0) / hist.length;
      const sd = Math.sqrt(hist.reduce((s, x) => s + (x - mean) ** 2, 0) / hist.length);
      const now = performance.now();
      if (d > 0.035 && d > mean + 1.6 * sd && v > 0.45 && now - at > 240) { at = now; return true; }
      return false;
    };
  }

  // ── Источник: заранее посчитанный спектр (телефон). data: { fps, nb, frames, bands: Uint8Array(frames*nb), beats: Uint8Array(frames) }
  function framesSource(data, getTime) {
    let lastBeat = -1;
    return {
      read(o) {
        const t = getTime() * data.fps, f0 = clamp(Math.floor(t), 0, data.frames - 1), f1 = Math.min(f0 + 1, data.frames - 1), u = t - Math.floor(t);
        for (let k = 0; k < NB; k++) {
          const x = k / (NB - 1) * (data.nb - 1), j = Math.floor(x), w = x - j, j2 = Math.min(j + 1, data.nb - 1);
          const at = f => (data.bands[f * data.nb + j] * (1 - w) + data.bands[f * data.nb + j2] * w) / 255;
          o.bands[k] = at(f0) * (1 - u) + at(f1) * u;
        }
        o.beat = false;
        for (let f = Math.max(lastBeat + 1, f0 - 2); f <= f0; f++) if (data.beats[f]) { o.beat = f !== lastBeat; lastBeat = f; }
        if (f0 < lastBeat - 3) lastBeat = f0 - 1; // перемотка назад
        o.hasWave = false;
      },
    };
  }

  // ── Цвета из обложки: до трёх ярких и разных ──
  function vizPalette(img, fallback = '#7c8cff') {
    let cols = [];
    try {
      const c = document.createElement('canvas'); c.width = c.height = 36;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, 36, 36);
      const d = x.getImageData(0, 0, 36, 36).data, bins = new Map();
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
        if (mx < 50 || sat < 0.22) continue;
        const k = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5), o = bins.get(k) || { n: 0, r: 0, g: 0, b: 0, s: 0 };
        o.n++; o.r += r; o.g += g; o.b += b; o.s += sat; bins.set(k, o);
      }
      const hue = ([r, g, b]) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); if (mx === mn) return 0; const h = mx === r ? (g - b) / (mx - mn) : mx === g ? 2 + (b - r) / (mx - mn) : 4 + (r - g) / (mx - mn); return ((h * 60) + 360) % 360; };
      const cand = [...bins.values()].map(o => ({ c: [o.r / o.n, o.g / o.n, o.b / o.n], sc: o.n * (o.s / o.n) })).sort((a, b) => b.sc - a.sc);
      for (const x of cand) {
        if (cols.every(y => Math.min(Math.abs(hue(x.c) - hue(y)), 360 - Math.abs(hue(x.c) - hue(y))) > 28)) cols.push(x.c);
        if (cols.length === 3) break;
      }
    } catch { }
    // Мало цветов (чёрно-белая обложка) — достраиваем от акцента поворотом оттенка
    const base = cols[0] || hexRgb(fallback);
    if (!cols.length && Math.max(...base) - Math.min(...base) < 40) return DEFAULT_PAL.slice(); // серый акцент — берём свою яркую тройку
    const rot = (c, deg) => { // поворот оттенка в YIQ
      const a = deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
      const y = .299 * c[0] + .587 * c[1] + .114 * c[2], i = .596 * c[0] - .274 * c[1] - .322 * c[2], q = .211 * c[0] - .523 * c[1] + .312 * c[2];
      const i2 = i * cs - q * sn, q2 = i * sn + q * cs;
      return [y + .956 * i2 + .621 * q2, y - .272 * i2 - .647 * q2, y - 1.106 * i2 + 1.703 * q2];
    };
    while (cols.length < 3) cols.push(rot(base, cols.length === 1 ? 48 : -52));
    // Посветлее, чтобы светилось на тёмном
    return cols.map(c => { const m = Math.max(...c, 1), k = m < 190 ? 190 / m : 1; return '#' + c.map(v => clamp(Math.round(v * k), 0, 255).toString(16).padStart(2, '0')).join(''); });
  }

  class Visualizer {
    // opts: { anchor() → { x, y, size } | null — центр и размер обложки на холсте, floor() → y низа «Волн» (без него — низ холста),
    //         paused() → bool, onFrame(v), maxDpr }
    constructor(canvas, opts = {}) {
      this.cv = canvas; this.g = canvas.getContext('2d');
      this.opts = opts; this.src = null; this.mode = 'ring'; this.lite = false; // lite — фон за текстом песни: только пятна
      this.o = { bands: new Float32Array(NB), wave: new Float32Array(192), beat: false, hasWave: false };
      this.sm = new Float32Array(NB); this.bass = 0; this.mid = 0; this.high = 0; this.level = 0; this.glow = 0;
      this.t = 0; this.spin = 0; this.parts = []; this.running = false; this.raf = 0; this.w = 0; this.h = 0; this.amb = 0;
      this.skip = 0; this.rect = null; this.on = 0; // on — 1, пока играет; на паузе плавно гаснет к 0
      this.setPalette(DEFAULT_PAL, true);
    }
    setSource(s) { this.src = s; }
    setMode(m) { this.mode = m; this.parts = []; }
    // Новые цвета (другой трек) проявляются плавно, примерно за секунду
    setPalette(cols, now = false) { this.pal = cols; this.rgbTo = cols.map(hexRgb); if (now || !this.rgb) this.rgb = this.rgbTo.map(c => [...c]); }
    rgba(i, a) { const c = this.rgb[i % 3]; return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1).toFixed(3)})`; }
    mixRgba(u, a) { // плавно по палитре: 0 → первый цвет, 1 → третий
      const x = clamp(u, 0, 1) * 2, i = Math.min(1, Math.floor(x)), w = x - i, p = this.rgb[i], q = this.rgb[i + 1];
      return `rgba(${(p[0] + (q[0] - p[0]) * w) | 0},${(p[1] + (q[1] - p[1]) * w) | 0},${(p[2] + (q[2] - p[2]) * w) | 0},${clamp(a, 0, 1).toFixed(3)})`;
    }
    start() {
      if (this.running) return;
      this.running = true; this.last = performance.now();
      // Не чаще ~75 кадров в секунду: на мониторе 144–180 Гц рисовать каждый кадр — двойная-тройная нагрузка без видимой разницы
      this.drawAt = 0;
      const loop = ts => { if (!this.running) return; this.raf = requestAnimationFrame(loop); if (ts - this.drawAt < 1000 / 75) return; this.drawAt = ts; this.frame(ts); };
      this.raf = requestAnimationFrame(loop);
    }
    stop() { this.running = false; cancelAnimationFrame(this.raf); this.g.setTransform(1, 0, 0, 1, 0, 0); this.g.clearRect(0, 0, this.cv.width, this.cv.height); this.parts = []; }
    fit(force = false) {
      // Размер изменился — пересчитываем; иначе берём прошлый (getBoundingClientRect в каждом кадре заставляет
      // браузер пересчитывать макет — заметно на 180 Гц). Полная проверка — раз в полсекунды и по ResizeObserver.
      const now = performance.now();
      if (!force && this.rect && now - (this.fitAt || 0) < 500) { const dpr0 = Math.min(this.opts.maxDpr || 1.5, window.devicePixelRatio || 1); this.g.setTransform(dpr0, 0, 0, dpr0, 0, 0); return; }
      this.fitAt = now;
      const r = this.cv.getBoundingClientRect(), dpr = Math.min(this.opts.maxDpr || 1.5, window.devicePixelRatio || 1);
      const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      if (W !== this.cv.width || H !== this.cv.height) { this.cv.width = W; this.cv.height = H; }
      this.rect = r; this.w = r.width; this.h = r.height; this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    frame(ts) {
      const playing = !(this.opts.paused && this.opts.paused());
      // На паузе, когда всё затихло, пятнам хватит 20 кадров в секунду — меньше нагрузка
      if (!playing && this.level < 0.004 && !this.parts.length && (this.skip = (this.skip + 1) % 3)) return;
      const dt = clamp((ts - this.last) / 1000, 0, 0.05); this.last = ts; this.t += dt;
      this.on += ((playing ? 1 : 0) - this.on) * (1 - Math.pow(0.04, dt));
      this.fit();
      if (!this.w || !this.h) return;
      if (this.rgbTo !== this.rgbNow) { // плавная смена цветов
        const k = 1 - Math.pow(0.08, dt); let done = true;
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const d = this.rgbTo[i][j] - this.rgb[i][j]; if (Math.abs(d) > 0.5) { this.rgb[i][j] += d * k; done = false; } else this.rgb[i][j] = this.rgbTo[i][j]; }
        if (done) this.rgbNow = this.rgbTo;
      }
      if (this.src && playing) this.src.read(this.o, dt);
      else { this.o.bands.fill(0); this.o.wave.fill(0); this.o.beat = false; }
      // Сглаживание: быстро вверх, медленно вниз (не зависит от частоты кадров)
      const up = 1 - Math.pow(1 - 0.6, dt * 60), down = 1 - Math.pow(1 - 0.11, dt * 60);
      let b = 0, m = 0, h = 0;
      for (let k = 0; k < NB; k++) {
        const v = this.o.bands[k]; this.sm[k] += (v - this.sm[k]) * (v > this.sm[k] ? up : down);
        if (k < 8) b += this.sm[k]; else if (k < 36) m += this.sm[k]; else h += this.sm[k];
      }
      this.bass = b / 8; this.mid = m / 28; this.high = h / (NB - 36); this.level = (this.bass + this.mid + this.high) / 3;
      if (playing) this.spin = (this.spin + dt * 7) % 360;
      const a = this.opts.anchor ? this.opts.anchor() : null;
      if (this.o.beat) { this.glow = 1; if (!this.lite) this.burst(a); }
      this.glow *= Math.pow(0.02, dt);
      const g = this.g;
      g.clearRect(0, 0, this.w, this.h);
      // Размытое — на маленьком холсте, потом растянуть
      const bg = this.softLayer(); this.g = this.bgx;
      if (this.lite) this.blobs(0.45);
      else if (this.mode === 'ring') this.softRing(a);
      else if (this.mode === 'aura') this.softAura(a);
      else if (this.mode === 'waves') this.blobs(0.8);
      this.g = g;
      g.drawImage(bg, 0, 0, bg.width * SOFT, bg.height * SOFT);
      // Чёткое — в полном размере
      if (!this.lite) {
        if (this.mode === 'ring') this.drawRing(a, dt);
        else if (this.mode === 'aura') this.drawAura(a, dt);
        else if (this.mode === 'waves') this.drawWaves(a, dt);
      }
      if (this.opts.onFrame) this.opts.onFrame(this);
    }
    softLayer() {
      if (!this.bg) { this.bg = document.createElement('canvas'); this.bgx = this.bg.getContext('2d'); }
      const W = Math.max(1, Math.ceil(this.w / SOFT)), H = Math.max(1, Math.ceil(this.h / SOFT));
      if (this.bg.width !== W || this.bg.height !== H) { this.bg.width = W; this.bg.height = H; }
      this.bgx.setTransform(1, 0, 0, 1, 0, 0); this.bgx.clearRect(0, 0, W, H);
      this.bgx.setTransform(1 / SOFT, 0, 0, 1 / SOFT, 0, 0); // рисуем в тех же координатах, что и на большом
      return this.bg;
    }
    // Мягкие пятна цвета, плывут сами по себе и раздуваются от баса / середины / верхов
    blobs(k) {
      const g = this.g, W = this.w, H = this.h, M = Math.max(W, H), en = [this.bass, this.mid, this.high];
      g.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i++) {
        const ph = this.t * (0.07 + i * 0.023) + i * 2.1;
        const x = W * (0.5 + 0.36 * Math.cos(ph * 1.3 + i * 1.7)), y = H * (0.5 + 0.32 * Math.sin(ph * 1.1 + i * 0.9));
        const r = M * (0.34 + 0.06 * Math.sin(ph * 2.3)) * (0.85 + en[i] * 0.55);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, this.rgba(i, (0.15 + en[i] * 0.24 + this.glow * 0.06) * k));
        gr.addColorStop(1, this.rgba(i, 0));
        g.fillStyle = gr; g.fillRect(0, 0, W, H);
      }
      g.globalCompositeOperation = 'source-over';
    }
    halo(a, R, k) {
      const g = this.g, r2 = Math.min(R * (2 + this.bass * 0.7 + this.glow * 0.25), Math.max(this.w, this.h) * 0.75);
      const gr = g.createRadialGradient(a.x, a.y, R * 0.7, a.x, a.y, r2);
      gr.addColorStop(0, this.rgba(0, (0.3 + this.bass * 0.35 + this.glow * 0.2) * k));
      gr.addColorStop(0.55, this.rgba(1, (0.08 + this.mid * 0.12) * k));
      gr.addColorStop(1, this.rgba(2, 0));
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = gr; g.beginPath(); g.arc(a.x, a.y, r2, 0, Math.PI * 2); g.fill();
      g.globalCompositeOperation = 'source-over';
    }
    softRing(a) {
      this.blobs(0.55);
      if (a) this.halo(a, a.size / 2 + 8, 1);
    }
    drawRing(a, dt) {
      if (!a) return this.drawParts(dt);
      const g = this.g, R = a.size / 2 + 8, N = NB;
      const maxL = Math.min(a.size * 0.3, Math.min(this.w, this.h) * 0.2);
      g.lineCap = 'round'; g.lineWidth = Math.max(2, Math.PI * R / N * 0.6);
      g.globalCompositeOperation = 'lighter';
      for (let k = 0; k < N; k++) {
        const v = this.sm[k], len = 2 + v * maxL, ang = -Math.PI / 2 + (k + 0.5) / N * Math.PI;
        g.strokeStyle = this.mixRgba(k / (N - 1), 0.55 + v * 0.45);
        for (const s of [1, -1]) {
          const c = Math.cos(ang) * s, sn = Math.sin(ang);
          g.beginPath(); g.moveTo(a.x + c * (R + 5), a.y + sn * (R + 5)); g.lineTo(a.x + c * (R + 5 + len), a.y + sn * (R + 5 + len)); g.stroke();
        }
      }
      g.lineWidth = 1.5; g.strokeStyle = this.rgba(1, 0.25 + this.glow * 0.5);
      g.beginPath(); g.arc(a.x, a.y, R + 1, 0, Math.PI * 2); g.stroke();
      g.globalCompositeOperation = 'source-over';
      this.drawParts(dt);
    }
    softAura(a) {
      this.blobs(1.35);
      if (!a) return;
      // Обложка во весь экран (телефон) — свет поскромнее, иначе всё заливает и кнопки плохо видно
      const g = this.g, R = a.size / 2, k = clamp(1.4 - a.size / Math.min(this.w, this.h), 0.4, 1);
      this.rays(a, R, k);
      this.halo(a, R, 1.5 * k);
      // Цветная тень обложки: светится в такт басу (размытие тени не масштабируется вместе с холстом — делим сами)
      g.save(); g.shadowColor = this.rgba(0, 0.75 + this.glow * 0.25); g.shadowBlur = (30 + this.bass * 50 + this.glow * 20) / SOFT;
      g.fillStyle = this.rgba(0, 1); const r = Math.min(14, a.size * 0.06);
      g.beginPath(); if (g.roundRect) g.roundRect(a.x - R + 3, a.y - R + 3, a.size - 6, a.size - 6, r); else g.rect(a.x - R + 3, a.y - R + 3, a.size - 6, a.size - 6); // roundRect — с iOS 16
      g.fill(); g.restore();
    }
    drawAura(a, dt) {
      // Огоньки поднимаются снизу; чем ярче верха, тем их больше
      this.amb += dt * (3 + this.high * 26 + this.mid * 6);
      while (this.amb > 1 && this.parts.length < 160) {
        this.amb--;
        this.parts.push({ x: Math.random() * this.w, y: this.h + 10, vx: (Math.random() - 0.5) * 14, vy: -(18 + Math.random() * 50), life: 0, max: 4 + Math.random() * 4, r: 1.2 + Math.random() * 3.2, c: Math.floor(Math.random() * 3), drag: 1 });
      }
      this.drawParts(dt);
    }
    // Лучи света из-за обложки: медленно вращаются, ширина каждого — от своей полосы спектра
    rays(a, R, k = 1) {
      const g = this.g, N = 12, Rmax = Math.hypot(this.w, this.h) * 0.6, rot = this.spin * Math.PI / 180 * 0.6;
      g.globalCompositeOperation = 'lighter';
      // Два прохода — широкий бледный и узкий поярче: края лучей получаются мягкими
      for (const [wk, ak0] of [[2.4, 0.45], [1, 1]]) {
        const ak = ak0 * k;
        const gr = g.createRadialGradient(a.x, a.y, R * 0.5, a.x, a.y, Rmax);
        gr.addColorStop(0, this.rgba(1, (0.08 + this.mid * 0.12 + this.glow * 0.05) * ak));
        gr.addColorStop(0.4, this.rgba(2, (0.025 + this.mid * 0.035) * ak)); gr.addColorStop(1, this.rgba(2, 0));
        g.fillStyle = gr; g.beginPath();
        for (let i = 0; i < N; i++) {
          const c = rot + i / N * Math.PI * 2, w = (0.012 + this.sm[(i * 5 + 3) % NB] * 0.035) * wk;
          g.moveTo(a.x, a.y); g.arc(a.x, a.y, Rmax, c - w, c + w); g.closePath();
        }
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';
    }
    drawWaves(a, dt) {
      const g = this.g, W = this.w, H = this.h, pts = 56, F = this.opts.floor ? clamp(this.opts.floor(), H * 0.3, H) : H;
      g.globalCompositeOperation = 'lighter';
      for (let L = 2; L >= 0; L--) {
        const amp = Math.min(H * (0.1 + L * 0.05), F * 0.35), ys = [];
        for (let i = 0; i <= pts; i++) {
          const u = Math.abs(i / pts - 0.5) * 2, k = Math.min(NB - 1, Math.floor(u * NB * 0.8) + L * 5); // бас в середине, верха по краям; слои — со сдвигом по полосам
          const v = this.sm[k] * (1 - L * 0.15) + 0.035 * Math.sin(this.t * (0.7 + L * 0.35) + i * 0.33 + L * 1.7);
          ys.push(F - 6 - Math.max(0, v) * amp);
        }
        g.beginPath(); g.moveTo(0, F); g.lineTo(0, ys[0]);
        for (let i = 1; i <= pts; i++) { const x0 = (i - 1) / pts * W, x1 = i / pts * W; g.quadraticCurveTo(x0, ys[i - 1], (x0 + x1) / 2, (ys[i - 1] + ys[i]) / 2); }
        g.lineTo(W, ys[pts]); g.lineTo(W, F); g.closePath();
        const gr = g.createLinearGradient(0, F - amp, 0, F);
        gr.addColorStop(0, this.rgba(L, 0.34)); gr.addColorStop(1, this.rgba(L, 0.02));
        g.fillStyle = gr; g.fill();
        // Светящийся гребень волны
        g.beginPath(); g.moveTo(0, ys[0]);
        for (let i = 1; i <= pts; i++) { const x0 = (i - 1) / pts * W, x1 = i / pts * W; g.quadraticCurveTo(x0, ys[i - 1], (x0 + x1) / 2, (ys[i - 1] + ys[i]) / 2); }
        g.lineTo(W, ys[pts]);
        g.lineWidth = 6; g.strokeStyle = this.rgba(L, 0.12 + this.level * 0.1); g.stroke();
        g.lineWidth = 1.6; g.strokeStyle = this.rgba(L, 0.75 + this.glow * 0.25); g.stroke();
      }
      // Линия звука через центр (на телефоне — из спектра: настоящей формы волны там нет). На паузе гаснет —
      // ровная черта поперёк обложки ни к чему
      if (this.on < 0.01) { g.globalCompositeOperation = 'source-over'; return; }
      const n = this.o.wave.length, y0 = a ? a.y : H * 0.45, A = H * 0.11 * (0.5 + this.level);
      if (!this.o.hasWave) for (let i = 0; i < n; i++) {
        let s = 0; for (let j = 0; j < 5; j++) s += this.sm[j * 9 + 2] * Math.sin(i / n * Math.PI * 2 * (2 + j * 3) + this.t * (2 + j * 1.3));
        this.o.wave[i] = s / 3;
      }
      for (const [lw, al] of [[7, 0.12], [2, 0.85]]) {
        g.lineWidth = lw; g.strokeStyle = this.rgba(0, (al + this.glow * 0.1) * this.on); g.beginPath();
        for (let i = 0; i < n; i++) { const x = i / (n - 1) * W, y = y0 + this.o.wave[i] * A * Math.sin(i / (n - 1) * Math.PI); i ? g.lineTo(x, y) : g.moveTo(x, y); }
        g.stroke();
      }
      g.globalCompositeOperation = 'source-over';
    }
    // Искры из-под обложки на сильной доле
    burst(a) {
      if (!a || this.mode !== 'ring') return;
      const n = 10 + Math.round(this.bass * 16), R = a.size / 2 + 10;
      for (let i = 0; i < n && this.parts.length < 420; i++) {
        const ang = Math.random() * Math.PI * 2, sp = 70 + Math.random() * 230 * (0.5 + this.bass);
        this.parts.push({ x: a.x + Math.cos(ang) * R, y: a.y + Math.sin(ang) * R, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, life: 0, max: 0.7 + Math.random() * 1.1, r: 1 + Math.random() * 2.2, c: Math.floor(Math.random() * 3), drag: 0.35 });
      }
    }
    drawParts(dt) {
      const g = this.g; g.globalCompositeOperation = 'lighter';
      let j = 0;
      for (const p of this.parts) {
        p.life += dt; if (p.life >= p.max || p.y < -20) continue;
        const d = Math.pow(p.drag, dt); p.vx *= d; p.vy *= d; p.x += p.vx * dt; p.y += p.vy * dt;
        const k = 1 - p.life / p.max, al = (p.drag === 1 ? Math.min(1, p.life * 2) * k * 0.55 : k * 0.9) * (0.6 + this.level * 0.6);
        g.fillStyle = this.rgba(p.c, al); g.beginPath(); g.arc(p.x, p.y, p.r * (p.drag === 1 ? 1 + this.high : 1), 0, Math.PI * 2); g.fill();
        this.parts[j++] = p;
      }
      this.parts.length = j;
      g.globalCompositeOperation = 'source-over';
    }
  }

  root.LbxViz = { Visualizer, analyserSource, framesSource, vizPalette, NB };
})(typeof window !== 'undefined' ? window : globalThis);
