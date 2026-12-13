'use strict';
// Эффекты на лету (Web Audio): скорость/тон, бас, эквалайзер, реверб, 8D, выравнивание громкости, кроссфейд.
// Цепочка: [audio A] → громкость трека A → gainA ┐   (громкость трека — выравнивание по LUFS, см. player.js loudDb)
//          [audio B] → громкость трека B → gainB ┴→ bass → EQ×10 → panner(8D) → ┬→ dry ─────────┬→ compressor? → out ┬→ master (громкость) → выход
//                                                         └→ convolver → wet ┘                  └→ analyser (визуалы)
// Зал (convolver) подключается, только пока реверб включён: свёртка с 3-секундным «залом» считается непрерывно и на
// нуле громкости — зря нагружала процессор (и звуковой поток) у всех, кто реверб не трогал.
const EQ_FREQ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_LABEL = ['31', '62', '125', '250', '500', '1к', '2к', '4к', '8к', '16к'];
const FX_DEFAULT = { speed: 1, keepPitch: false, reverb: 0, bass: 0, eightD: false, eightDRate: 0.12, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], normalize: true, crossfade: 0 };
const FX_PRESETS = [
  { name: 'Обычный', fx: {} },
  { name: 'Speed up', fx: { speed: 1.25 } },
  { name: 'Nightcore', fx: { speed: 1.3, bass: 3, eq: [0, 0, 0, 0, 0, 0, 1, 2, 2, 1] } },
  { name: 'Slowed + reverb', fx: { speed: 0.85, reverb: 0.4, eq: [1, 1, 0, 0, 0, 0, -1, -2, -3, -4] } },
  { name: 'Slowed', fx: { speed: 0.85 } },
  { name: 'Bass boost', fx: { bass: 9, eq: [3, 2, 1, 0, 0, 0, 0, 0, 0, 0] } },
  { name: '8D', fx: { eightD: true, eightDRate: 0.12, reverb: 0.18 } },
  { name: 'Ускорить без бурундука', fx: { speed: 1.2, keepPitch: true } },
];
const EQ_PRESETS = {
  'Ровно': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Бас': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Вокал': [-2, -2, -1, 0, 2, 3, 3, 2, 0, -1],
  'Рок': [4, 3, 1, 0, -1, 0, 1, 3, 4, 4],
  'Поп': [-1, 0, 2, 3, 3, 1, 0, -1, -1, -1],
  'Электроника': [5, 4, 1, 0, -1, 1, 0, 1, 3, 4],
  'Наушники': [3, 2, 0, -1, 0, 0, 1, 2, 3, 2],
};
const fxFull = f => ({ ...FX_DEFAULT, ...(f || {}), eq: [...((f && f.eq) || FX_DEFAULT.eq)] });
const fxIsNeutral = f => { f = fxFull(f); return f.speed === 1 && !f.reverb && !f.bass && !f.eightD && f.eq.every(v => !v); };
// Подпись версии для имени файла: «slowed + reverb», «speed up», «bass boost»…
function fxLabel(f) {
  f = fxFull(f); const p = [];
  if (f.speed > 1.001) p.push(f.keepPitch ? `x${f.speed.toFixed(2).replace(/0$/, '')}` : f.speed >= 1.28 ? 'nightcore' : 'sped up');
  if (f.speed < 0.999) p.push(f.keepPitch ? `x${f.speed.toFixed(2).replace(/0$/, '')}` : 'slowed');
  if (f.reverb > 0.05 && !f.eightD) p.push('reverb');
  if (f.bass >= 4) p.push('bass boost'); else if (f.bass > 0) p.push(`bass +${f.bass}`);
  if (f.eightD) p.push('8D');
  if (!p.length && f.eq.some(v => v)) p.push('EQ');
  return p.join(' + ') || 'свои настройки';
}

// Кривая громкости from → to: нарастание — синус, затухание — косинус (их квадраты в сумме всегда 1)
function fadeCurve(from, to, n = 64) {
  const c = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const x = k / (n - 1) * Math.PI / 2;
    c[k] = to > from ? from + (to - from) * Math.sin(x) : to + (from - to) * Math.cos(x);
  }
  return c;
}

// Запас звука на выходе. С 'playback' Chromium на Windows берёт всего 20 мс: стоит потоку звука окна опоздать
// дольше (драйвер, античит игры, занятые ядра) — в наушниках щелчок или тишина. С 0,1 с такие задержки перекрыты
// (замер на Windows, playbackStats Chromium: поток звука окна задерживали по 60 мс дважды в секунду — за 24 с
// обрывов было 993 мс, стало 93 мс). Плата — пауза и громкость отзываются на 0,1 с позже; визуалы и текст песни
// это учитывают (FX.lag)
const OUT_LATENCY = 0.1;
const FX = {
  ctx: null, els: [], gains: [], cur: 0, f: fxFull(),
  init(elA, elB) {
    const ctx = this.ctx = new AudioContext({ latencyHint: OUT_LATENCY });
    this.els = [elA, elB];
    this.bus = ctx.createGain();
    this.lg = [];
    this.gains = this.els.map(el => { const lg = ctx.createGain(), g = ctx.createGain(); ctx.createMediaElementSource(el).connect(lg); lg.connect(g); g.connect(this.bus); this.lg.push(lg); return g; });
    this.gains[1].gain.value = 0;
    this.bassF = ctx.createBiquadFilter(); this.bassF.type = 'lowshelf'; this.bassF.frequency.value = 100;
    this.eqF = EQ_FREQ.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === EQ_FREQ.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f; b.Q.value = 1.4; return b;
    });
    this.pan = ctx.createStereoPanner();
    this.lfo = ctx.createOscillator(); this.lfoGain = ctx.createGain(); this.lfoGain.gain.value = 0;
    this.lfo.connect(this.lfoGain).connect(this.pan.pan); this.lfo.start();
    this.dry = ctx.createGain(); this.wet = ctx.createGain(); this.wet.gain.value = 0;
    this.conv = null; this.convOn = false; this.convT = 0; // зал — по первому включению реверба (reverbOn)
    // При выравнивании громкости тихие треки усиливаются — ограничитель не даёт пикам «хрипеть»
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -1.5; this.comp.knee.value = 0; this.comp.ratio.value = 20; this.comp.attack.value = 0.002; this.comp.release.value = 0.12;
    this.master = ctx.createGain();
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    let n = this.bus; for (const node of [this.bassF, ...this.eqF, this.pan]) { n.connect(node); n = node; }
    n.connect(this.dry); this.pre = n;
    this.sum = ctx.createGain(); this.dry.connect(this.sum); this.wet.connect(this.sum);
    this.routeOut();
    let sleepT = 0;
    const resume = () => { clearTimeout(sleepT); if (ctx.state !== 'running') ctx.resume(); };
    // На паузе цепочка эффектов (эквалайзер, зал, анализатор) засыпает — иначе она считает тишину и ест процессор
    const sleep = () => { clearTimeout(sleepT); sleepT = setTimeout(() => { if (this.els.every(el => el.paused) && ctx.state === 'running') ctx.suspend().catch(() => { }); }, 4000); };
    this.els.forEach(el => { el.addEventListener('play', resume); el.addEventListener('pause', sleep); el.addEventListener('ended', sleep); });
  },
  routeOut() {
    // Анализатор для визуалов — после эффектов, но до громкости: сделали тише — картинка не гаснет
    if (!this.out) { this.out = this.ctx.createGain(); this.out.connect(this.master); this.out.connect(this.analyser); this.master.connect(this.ctx.destination); }
    try { this.sum.disconnect(); } catch { }
    try { this.comp.disconnect(); } catch { }
    if (this.f.normalize) { this.sum.connect(this.comp); this.comp.connect(this.out); } else this.sum.connect(this.out);
  },
  // Сколько секунд проходит от расчёта звука до наушников (по отметке самого выхода; раз в полсекунды): визуалы и
  // текст песни сдвигают себя на столько же — иначе они на эту величину опережали бы звук
  lag() {
    const c = this.ctx, now = performance.now();
    if (!c || c.state !== 'running') return this.lagV || 0;
    if (now - (this.lagAt || 0) > 500) {
      this.lagAt = now;
      let v = (c.baseLatency || 0) + (c.outputLatency || 0);
      // кадр contextTime прозвучал в performanceTime — сейчас слышно contextTime + (now − performanceTime)
      try { const ts = c.getOutputTimestamp(); if (ts && ts.contextTime > 0) v = c.currentTime - ts.contextTime - (now - ts.performanceTime) / 1000; } catch { }
      this.lagV = Math.max(0, Math.min(0.5, v));
    }
    return this.lagV;
  },
  // Зал включён — подключаем свёртку (первый раз — и создаём); выключили — отключаем, когда «хвост» уже не слышен
  reverbOn(on) {
    clearTimeout(this.convT);
    if (on) {
      if (!this.conv) { this.conv = this.ctx.createConvolver(); this.conv.buffer = this.impulse(3.2, 2.6); this.conv.connect(this.wet); }
      if (!this.convOn) { this.pre.connect(this.conv); this.convOn = true; }
    } else if (this.convOn) {
      this.convT = setTimeout(() => { if (this.convOn && !(this.f.reverb > 0)) { try { this.pre.disconnect(this.conv); } catch { } this.convOn = false; } }, 1000);
    }
  },
  // Искусственный «зал»: стерео-шум с экспоненциальным затуханием
  impulse(sec, decay) {
    const sr = this.ctx.sampleRate, len = sr * sec, buf = this.ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  },
  apply(f) {
    this.f = f = fxFull(f);
    const t = this.ctx.currentTime, s = (p, v) => p.setTargetAtTime(v, t, 0.05);
    for (const el of this.els) { el.preservesPitch = !!f.keepPitch; el.defaultPlaybackRate = f.speed; el.playbackRate = f.speed; }
    s(this.bassF.gain, f.bass);
    this.eqF.forEach((b, i) => s(b.gain, f.eq[i] || 0));
    s(this.wet.gain, f.reverb * 1.4);
    s(this.dry.gain, 1 - f.reverb * 0.45);
    this.reverbOn(f.reverb > 0);
    this.lfo.frequency.setValueAtTime(f.eightDRate, t);
    s(this.lfoGain.gain, f.eightD ? 1 : 0);
    if (!f.eightD) s(this.pan.pan, 0);
    this.routeOut();
    if (this.onApply) this.onApply();
  },
  // Громкость трека в плеере i (дБ), плавно за sec секунд
  setLoud(i, db, sec = 0) {
    const p = this.lg[i].gain, t = this.ctx.currentTime, v = Math.pow(10, db / 20);
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t);
    if (sec > 0.05) p.linearRampToValueAtTime(v, t + sec); else p.setValueAtTime(v, t);
  },
  // Плавный переход: громкость элемента i → v за sec секунд. smooth — для перехода между треками: по четверти
  // синуса/косинуса («равная мощность»). По прямой два трека посередине звучат вместе на 3 дБ тише — слышна «яма»
  fade(i, v, sec, smooth = false) {
    const g = this.gains[i].gain, t = this.ctx.currentTime, from = g.value;
    g.cancelScheduledValues(t); g.setValueAtTime(from, t);
    if (!(sec > 0)) return g.setValueAtTime(v, t);
    if (!smooth) return g.linearRampToValueAtTime(v, t + sec);
    g.setValueCurveAtTime(fadeCurve(from, v), t + 0.01, sec);
  },
};

// ── Панель эффектов ──
function fxPanelHtml(f, userPresets) {
  f = fxFull(f);
  const pct = v => Math.round(v * 100);
  const isP = p => { const pf = fxFull({ ...p.fx, crossfade: f.crossfade, normalize: f.normalize }); return JSON.stringify(pf) === JSON.stringify(f); };
  return `
  <div class="fx-head"><b>Эффекты</b><span class="fx-tag">${fxIsNeutral(f) ? 'без эффектов' : esc(fxLabel(f))}</span>
    <button class="ib" data-fx="close" title="Закрыть (E)">${icon('x')}</button></div>
  <div class="fx-presets">${FX_PRESETS.map((p, i) => `<button class="chip${isP(p) ? ' on' : ''}" data-fxp="b${i}">${esc(p.name)}</button>`).join('')}
    ${userPresets.map((p, i) => `<span class="chip user${isP(p) ? ' on' : ''}" data-fxp="u${i}">${esc(p.name)}<i data-fxdel="${i}" title="Удалить пресет">×</i></span>`).join('')}</div>
  <div class="fx-grid">
    <div class="fx-row"><span>Скорость</span><input type="range" data-fxr="speed" min="0.5" max="2" step="0.01" value="${f.speed}"><b>${f.speed.toFixed(2)}×</b></div>
    <label class="fx-row chk"><input type="checkbox" data-fxc="keepPitch" ${f.keepPitch ? 'checked' : ''}><span>Сохранять тон <small>(без «бурундука» и без «басовитости»)</small></span></label>
    <div class="fx-row"><span>Реверб</span><input type="range" data-fxr="reverb" min="0" max="1" step="0.01" value="${f.reverb}"><b>${pct(f.reverb)}%</b></div>
    <div class="fx-row"><span>Бас</span><input type="range" data-fxr="bass" min="0" max="15" step="0.5" value="${f.bass}"><b>+${f.bass} дБ</b></div>
    <label class="fx-row chk"><input type="checkbox" data-fxc="eightD" ${f.eightD ? 'checked' : ''}><span>8D — звук ходит по кругу <small>(в наушниках)</small></span></label>
    ${f.eightD ? `<div class="fx-row"><span>Скорость 8D</span><input type="range" data-fxr="eightDRate" min="0.03" max="0.5" step="0.01" value="${f.eightDRate}"><b>${(1 / f.eightDRate).toFixed(0)} с</b></div>` : ''}
  </div>
  <div class="fx-sub">Эквалайзер <select data-fx="eqp"><option value="">Пресет…</option>${Object.keys(EQ_PRESETS).map(k => `<option>${k}</option>`).join('')}</select></div>
  <div class="eq">${EQ_FREQ.map((_, i) => `<div class="eq-b"><b>${f.eq[i] > 0 ? '+' : ''}${f.eq[i]}</b><input type="range" data-eq="${i}" min="-12" max="12" step="1" value="${f.eq[i]}" orient="vertical"><span>${EQ_LABEL[i]}</span></div>`).join('')}</div>
  <div class="fx-sub">Воспроизведение</div>
  <div class="fx-grid">
    <div class="fx-row"><span title="Конец трека затихает, а следующий уже набирает громкость">Плавный переход</span><input type="range" data-fxr="crossfade" min="0" max="12" step="1" value="${f.crossfade}"><b>${f.crossfade ? f.crossfade + ' с' : 'выкл'}</b></div>
    <label class="fx-row chk"><input type="checkbox" data-fxc="normalize" ${f.normalize ? 'checked' : ''}><span>Выравнивать громкость <small>(все треки одинаково громко, как в Spotify)</small></span></label>
  </div>
  <div class="fx-actions">
    <button class="btn" data-fx="reset">Сбросить</button>
    <button class="btn" data-fx="savep">${icon('plus')}Сохранить пресет</button>
    <button class="btn primary" data-fx="render" ${fxIsNeutral(f) ? 'disabled' : ''}>${icon('down')}Сохранить версию файлом</button>
  </div>`;
}
