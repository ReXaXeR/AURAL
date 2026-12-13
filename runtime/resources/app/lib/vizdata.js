// Спектр трека для визуалов на телефоне. Айфон не умеет одновременно разбирать звук на частоты и играть его
// в фоне (с заблокированным экраном), поэтому компьютер заранее считает, как «прыгают» полосы частот,
// а телефон рисует это по текущему времени песни (src/viz.js, framesSource).
// Считается в отдельном потоке — главный процесс (он же раздаёт звук) не подвисает.
//
// Файл .lbv: 'LBV1' · fps (1 байт) · nb — полос (1 байт) · frames (uint32 LE) · полосы [frames × nb] (0…255) · сильные доли [frames] (0/1)
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного

const SR = 22050, N = 1024, FPS = 25, NB = 40, MAX_SEC = 1200; // до 20 минут — длинные миксы дальше не считаем
// Обработка — та же, что у живого анализатора на компьютере (src/viz.js): −90…−10 дБ, автоусиление по полосам
const AGC = { win: 0.3, fall: 0.02, floor: 0.42 };

// ── Поток-вычислитель ──
if (!isMainThread && workerData && workerData.lbv) {
  compute(workerData).then(r => parentPort.postMessage({ ok: true, ...r }), e => parentPort.postMessage({ ok: false, error: e.message }));
}

function decode(src, ffmpeg) {
  return new Promise((res, rej) => {
    const p = CP.apply(spawn(ffmpeg, ['-v', 'error', '-i', src, '-vn', '-t', String(MAX_SEC), '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], { windowsHide: true }));
    const chunks = []; let err = '';
    const cap = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, 120e3);
    p.stdout.on('data', d => chunks.push(d));
    p.stderr.on('data', d => { if (err.length < 4000) err += d; });
    p.on('error', e => { clearTimeout(cap); rej(e); });
    p.on('close', c => { clearTimeout(cap); if (c === 0) return res(Buffer.concat(chunks)); rej(new Error('Не получилось разобрать звук: ' + err.trim().split('\n').pop())); });
  });
}

async function compute({ src, out, ffmpeg }) {
  const pcm = await decode(src, ffmpeg);
  const n = pcm.length >> 1, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = pcm.readInt16LE(i * 2) / 32768;
  const hop = SR / FPS, frames = Math.max(1, Math.ceil(n / hop));
  // Окно Блэкмана и таблицы БПФ
  const win = Float64Array.from({ length: N }, (_, i) => 0.42 - 0.5 * Math.cos(2 * Math.PI * i / N) + 0.08 * Math.cos(4 * Math.PI * i / N));
  const bits = Math.log2(N), rev = new Uint16Array(N);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
  const cs = new Float64Array(N / 2), sn = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) { cs[k] = Math.cos(2 * Math.PI * k / N); sn[k] = -Math.sin(2 * Math.PI * k / N); }
  const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2), v = new Float64Array(N / 2);
  // Полосы: от 32 Гц до 11 кГц логарифмически; бас для сильных долей — 35…160 Гц
  const binHz = SR / N, ranges = [];
  for (let k = 0; k < NB; k++) {
    const lo = 32 * Math.pow(11000 / 32, k / NB), hi = 32 * Math.pow(11000 / 32, (k + 1) / NB);
    const a = Math.max(1, Math.floor(lo / binHz)), b = Math.min(N / 2 - 1, Math.max(a, Math.floor(hi / binHz)));
    ranges.push([a, b]);
  }
  const lowA = Math.max(1, Math.floor(35 / binHz)), lowB = Math.ceil(160 / binHz);
  const head = 10, buf = Buffer.alloc(head + frames * NB + frames);
  buf.write('LBV1', 0, 'latin1'); buf[4] = FPS; buf[5] = NB; buf.writeUInt32LE(frames, 6);
  const pk = new Float64Array(NB).fill(0.6), hist = []; let prevLow = 0, lastBeat = -1e9;
  for (let f = 0; f < frames; f++) {
    const start = Math.round(f * hop - N / 2);
    for (let i = 0; i < N; i++) { const j = start + i; re[rev[i]] = j >= 0 && j < n ? x[j] * win[i] : 0; im[i] = 0; }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) for (let j = 0; j < half; j++) {
        const a = i + j, b = a + half, k = j * step;
        const tr = re[b] * cs[k] - im[b] * sn[k], ti = re[b] * sn[k] + im[b] * cs[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    for (let i = 1; i < N / 2; i++) {
      const m = Math.hypot(re[i], im[i]) / N;
      mag[i] = 0.2 * mag[i] + 0.8 * m; // лёгкое сглаживание между кадрами, как у анализатора
      v[i] = Math.min(1, Math.max(0, (20 * Math.log10(mag[i] + 1e-12) + 90) / 80));
    }
    const o = head + f * NB;
    for (let k = 0; k < NB; k++) {
      const [a, b] = ranges[k]; let m = 0;
      for (let i = a; i <= b; i++) if (v[i] > m) m = v[i];
      pk[k] = Math.max(m, pk[k] - AGC.fall / FPS, AGC.floor);
      buf[o + k] = Math.round(Math.min(1, Math.max(0, (m - pk[k] + AGC.win) / AGC.win)) ** 1.6 * 255);
    }
    // Сильная доля: резкий рост низких частот заметно выше обычного за последнюю секунду
    let low = 0; for (let i = lowA; i <= lowB; i++) low += v[i];
    low /= lowB - lowA + 1;
    const d = Math.max(0, low - prevLow); prevLow = low;
    hist.push(d); if (hist.length > FPS) hist.shift();
    const mean = hist.reduce((s, y) => s + y, 0) / hist.length, sd = Math.sqrt(hist.reduce((s, y) => s + (y - mean) ** 2, 0) / hist.length);
    if (d > 0.05 && d > mean + 1.6 * sd && low > 0.45 && f - lastBeat > FPS * 0.24) { buf[head + frames * NB + f] = 1; lastBeat = f; }
  }
  fs.writeFileSync(out + '.part', buf);
  fs.renameSync(out + '.part', out);
  return { frames, sec: n / SR };
}

// ── Для главного процесса: посчитать файл src → out в отдельном потоке ──
function build(src, out) {
  return new Promise((res, rej) => {
    const w = new Worker(__filename, { workerData: { lbv: true, src, out, ffmpeg: require('./bins').FFMPEG } });
    w.once('message', m => (m.ok ? res(m) : rej(new Error(m.error))));
    w.once('error', rej);
    w.once('exit', c => { if (c) rej(new Error('Расчёт визуалов прервался')); });
  });
}

module.exports = { build, FPS, NB };
