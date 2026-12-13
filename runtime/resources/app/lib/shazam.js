// Узнавание трека через Shazam: «отпечаток» звука считаем сами (тот же алгоритм, что в открытом SongRec),
// отправляем на сервер Shazam и получаем название, исполнителя, обложку.
'use strict';
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного
const crypto = require('crypto');

const SR = 16000, N = 2048;

// ── БПФ на 2048 точек ──
const HANN = Float64Array.from({ length: N }, (_, i) => 0.5 * (1 - Math.cos(2 * Math.PI * (i + 1) / 2049)));
const REV = new Uint16Array(N);
for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 11; b++) if (i & (1 << b)) r |= 1 << (10 - b); REV[i] = r; }
const COS = new Float64Array(N / 2), SIN = new Float64Array(N / 2);
for (let k = 0; k < N / 2; k++) { COS[k] = Math.cos(2 * Math.PI * k / N); SIN[k] = -Math.sin(2 * Math.PI * k / N); }
const RE = new Float64Array(N), IM = new Float64Array(N);
function fftPower(input, out) {
  RE.fill(0); IM.fill(0);
  for (let i = 0; i < N; i++) RE[REV[i]] = input[i];
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = 0; j < half; j++) {
        const a = i + j, b = a + half, k = j * step;
        const tr = RE[b] * COS[k] - IM[b] * SIN[k], ti = RE[b] * SIN[k] + IM[b] * COS[k];
        RE[b] = RE[a] - tr; IM[b] = IM[a] - ti; RE[a] += tr; IM[a] += ti;
      }
    }
  }
  for (let i = 0; i <= 1024; i++) out[i] = Math.max((RE[i] * RE[i] + IM[i] * IM[i]) / 131072, 1e-10);
}

// ── Поиск пиков спектра (как в SongRec signature_generator) ──
const mod = x => ((x % 256) + 256) % 256;
const NB = [-10, -7, -4, -3, 1, 2, 5, 8];
const OTHER = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249];
function peaksOf(samples) {
  const ring = new Int16Array(N); let rp = 0;
  const ffts = Array.from({ length: 256 }, () => new Float64Array(1025)); let fp = 0;
  const spread = Array.from({ length: 256 }, () => new Float64Array(1025)); let sp = 0;
  const ex = new Float64Array(N);
  const bands = [[], [], [], []];
  let nSpread = 0;
  const lg = v => Math.log(Math.max(1 / 64, v)) * 1477.3 + 6144;
  for (let off = 0; off + 128 <= samples.length; off += 128) {
    for (let i = 0; i < 128; i++) { ring[rp] = samples[off + i]; rp = (rp + 1) & 2047; }
    for (let i = 0; i < N; i++) ex[i] = ring[(i + rp) & 2047] * HANN[i];
    fftPower(ex, ffts[fp]); fp = (fp + 1) & 255;
    const s = spread[sp]; s.set(ffts[mod(fp - 1)]);
    for (let p = 0; p <= 1022; p++) s[p] = Math.max(s[p], s[p + 1], s[p + 2]);
    for (const f of [1, 3, 6]) { const prev = spread[mod(sp - f)]; for (let p = 0; p < 1025; p++) if (s[p] > prev[p]) prev[p] = s[p]; }
    sp = (sp + 1) & 255;
    nSpread++;
    if (nSpread < 46) continue;
    const f46 = ffts[mod(fp - 46)], f49 = spread[mod(sp - 49)];
    for (let bin = 10; bin < 1015; bin++) {
      const v = f46[bin];
      if (!(v >= 1 / 64 && v >= f49[bin - 1])) continue;
      let mx = 0; for (const o of NB) mx = Math.max(mx, f49[bin + o]);
      if (!(v > mx)) continue;
      for (const o of OTHER) mx = Math.max(mx, spread[mod(sp + o)][bin - 1]);
      if (!(v > mx)) continue;
      const mag = lg(v), before = lg(f46[bin - 1]), after = lg(f46[bin + 1]);
      const var1 = mag * 2 - before - after;
      const corrected = bin * 64 + (var1 ? Math.trunc((after - before) * 32 / var1) : 0);
      const hz = Math.trunc(corrected * (SR / 2 / 1024 / 64));
      const band = hz >= 250 && hz < 520 ? 0 : hz >= 520 && hz < 1450 ? 1 : hz >= 1450 && hz < 3500 ? 2 : hz >= 3500 && hz <= 5500 ? 3 : -1;
      if (band < 0) continue;
      bands[band].push([nSpread - 46, Math.min(65535, Math.max(0, Math.trunc(mag))), Math.min(65535, Math.max(0, Math.trunc(corrected)))]);
    }
  }
  return bands;
}

// ── Упаковка в формат Shazam ──
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function encode(bands, nSamples) {
  const parts = [];
  bands.forEach((peaks, band) => {
    if (!peaks.length) return;
    const bytes = []; let pass = 0;
    const u16 = v => bytes.push(v & 255, v >> 8), u32 = v => bytes.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
    for (const [fft, mag, freq] of peaks) {
      if (fft - pass >= 255) { bytes.push(0xff); u32(fft); pass = fft; }
      bytes.push(fft - pass); u16(mag); u16(freq); pass = fft;
    }
    parts.push([band, Buffer.from(bytes)]);
  });
  let size = 56;
  for (const [, b] of parts) size += 8 + b.length + ((4 - b.length % 4) % 4);
  const buf = Buffer.alloc(size);
  buf.writeUInt32LE(0xcafe2580, 0); buf.writeUInt32LE(size - 48, 8); buf.writeUInt32LE(0x94119c00, 12);
  buf.writeUInt32LE((3 << 27) >>> 0, 28);                              // 16 кГц
  buf.writeUInt32LE(Math.trunc(nSamples + SR * 0.24), 40);
  buf.writeUInt32LE((15 << 19) + 0x40000, 44);
  buf.writeUInt32LE(0x40000000, 48); buf.writeUInt32LE(size - 48, 52);
  let o = 56;
  for (const [band, b] of parts) {
    buf.writeUInt32LE(0x60030040 + band, o); buf.writeUInt32LE(b.length, o + 4); b.copy(buf, o + 8);
    o += 8 + b.length + ((4 - b.length % 4) % 4);
  }
  buf.writeUInt32LE(crc32(buf.subarray(8)), 4);
  return 'data:audio/vnd.shazam.sig;base64,' + buf.toString('base64');
}

// Shazam не любит частые запросы: не чаще раза в 1,3 с, на «429» — ждём и пробуем снова
let lastAsk = 0;
const sleep = ms => new Promise(res => setTimeout(res, ms));
async function ask(samples) {
  const uri = encode(peaksOf(samples), samples.length);
  for (let attempt = 0; ; attempt++) {
    const wait = lastAsk + 1300 - Date.now();
    if (wait > 0) await sleep(wait);
    lastAsk = Date.now();
    const now = Date.now(), id = () => crypto.randomUUID().toUpperCase();
    const url = `https://amp.shazam.com/discovery/v5/en/US/android/-/tag/${id()}/${id()}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&video=v3`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Language': 'en_US', 'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 11; Pixel 4 Build/RQ3A.210805.001.A1)' },
      body: JSON.stringify({ geolocation: { altitude: 300, latitude: 55.75, longitude: 37.6 }, signature: { samplems: Math.round(samples.length / SR * 1000), timestamp: now, uri }, timestamp: now, timezone: 'Europe/Moscow' }),
      signal: AbortSignal.timeout(15000),
    });
    if (r.status === 429 && attempt < 3) { await sleep(4000 * (attempt + 1)); continue; }
    if (r.status === 429) throw new Error('Shazam просит подождать — слишком много запросов, попробуйте через минуту');
    if (!r.ok) throw new Error(`Shazam ответил ${r.status}`);
    const t = (await r.json()).track;
    if (!t || !t.title) return null;
    const meta = Object.fromEntries(((t.sections || []).find(s => s.type === 'SONG') || { metadata: [] }).metadata.map(m => [m.title, m.text]));
    return {
      title: t.title, artist: t.subtitle || '', album: meta.Album || '', year: meta.Released || '',
      cover: (t.images && (t.images.coverarthq || t.images.coverart)) || '', genre: (t.genres && t.genres.primary) || '',
      shazamUrl: t.url || '', isrc: t.isrc || '',
    };
  }
}

// Весь файл → 16 кГц моно int16 (не больше 10 минут)
function decode(file) {
  return new Promise((resolve, reject) => {
    const p = CP.apply(spawn(require('./bins').FFMPEG, ['-v', 'error', '-i', file, '-t', '600', '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], { windowsHide: true }));
    const chunks = []; let err = '';
    const cap = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, 180e3); // 10 минут звука читаются за секунды
    p.stdout.on('data', d => chunks.push(d));
    p.stderr.on('data', d => { if (err.length < 4000) err += d; });
    p.on('error', e => { clearTimeout(cap); reject(e); });
    p.on('close', code => {
      clearTimeout(cap);
      if (code !== 0) return reject(new Error(err.trim().slice(0, 200) || 'ffmpeg не прочитал файл'));
      const b = Buffer.concat(chunks);
      resolve(new Int16Array(b.buffer, b.byteOffset, b.length >> 1));
    });
  });
}

// Вернуть исходную скорость: f < 1 — замедлить (если трек ускорен), f > 1 — ускорить. Тон меняется вместе со скоростью, как в speed up/slowed
function respeed(x, f) {
  const n = Math.floor(x.length / f), y = new Int16Array(n);
  for (let i = 0; i < n; i++) { const p = i * f, k = p | 0, t = p - k; y[i] = x[k] * (1 - t) + (x[k + 1] || 0) * t; }
  return y;
}

// Кусок 12 с вокруг точки at (0…1) с поправкой скорости speed
function segment(pcm, at, speed = 1) {
  const need = Math.min(Math.round(12 * SR * speed), pcm.length);
  const s = Math.max(0, Math.min(pcm.length - need, Math.floor(at * pcm.length - need / 2)));
  const x = pcm.subarray(s, s + need);
  return speed === 1 ? x : respeed(x, speed);
}

// Сам трек — это уже speed up / slowed версия (так бывает: Shazam знает и такие «перезаливы»)
const SPEED_MARK = /(sped|speed\s*up|slowed|nightcore|daycore|reverb|ускор|замедл)/i;
const key = r => `${r.artist} ${r.title}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const plainTitle = s => s.replace(/\s*[\[(][^\])]*(sped|speed|slowed|nightcore|daycore|reverb|ускор|замедл)[^\])]*[\])]/gi, '').replace(/\s*[-–—]\s*(sped|speed|slowed|nightcore).*$/i, '').trim();
// Поправки скорости — по очереди от самых частых в TikTok (ускорение ~1,25 и замедление ~0,8)
const GRID = [0.8, 1.2, 0.85, 1.25, 0.75, 1.15, 0.9, 1.1, 1.3];

// Обычный режим: середина / начало / конец, а если не узнал — поправки скорости.
// deep — ищем именно оригинал (исходная скорость), даже если трек уже узнан: перебираем поправки, пропуская exclude и «sped up»-версии.
// У Shazam много «перезаливов» с изменённой скоростью, поэтому в deep собираем всех кандидатов и берём самый ранний по году выхода.
// quick — только обычная скорость в трёх местах песни (без перебора поправок): для фонового поиска исполнителя
async function identify(file, { onStep, deep = false, exclude = '', quick = false } = {}) {
  const pcm = await decode(file);
  const dur = pcm.length / SR;
  if (dur < 3) throw new Error('Слишком короткий звук');
  const long = dur >= 25;
  const pos = i => (long ? [0.65, 0.35, 0.5][i % 3] : 0.5); // разные места песни — где-то Shazam узнаёт лучше
  const plan = [];
  if (!deep) {
    plan.push([0.5, 1]); if (long) plan.push([0.25, 1], [0.75, 1]);
    if (!quick) GRID.forEach((sp, i) => plan.push([pos(i), sp]));
  } else GRID.forEach((sp, i) => { plan.push([pos(i), sp]); if (long && i < 4) plan.push([pos(i + 1), sp]); });
  let fallback = null;
  const cand = new Map();
  for (let i = 0; i < plan.length; i++) {
    const [at, speed] = plan[i];
    onStep && onStep(i + 1, plan.length, speed);
    const r = await ask(segment(pcm, at, speed));
    if (!r) continue;
    const res = { ...r, speed, key: key(r) };
    if (exclude && res.key === exclude) continue;
    const marked = SPEED_MARK.test(r.title);
    if (!deep) {
      // «Timeless (Sped Up)» на обычной скорости — это и есть то, что звучит; оригинал найдём по названию
      if (!marked || speed === 1) return withOriginal(res);
      if (!fallback) fallback = res; // «(Slowed)»-ремикс при поправке скорости — запомним, но поищем чистый оригинал
      continue;
    }
    if (marked) { if (!fallback) fallback = res; continue; }
    const c = cand.get(res.key);
    if (c) c.n++; else cand.set(res.key, { ...res, n: 1 });
  }
  const year = r => parseInt(r.year, 10) || 9999;
  if (cand.size) return [...cand.values()].sort((a, b) => year(a) - year(b) || b.n - a.n)[0];
  return fallback && withOriginal(fallback);
}
// Если Shazam назвал speed up / slowed версию — оригинал ищем по названию без пометок
function withOriginal(r) {
  if (SPEED_MARK.test(r.title)) {
    const t = plainTitle(r.title);
    if (t && t !== r.title) r.original = { title: t, artist: r.artist };
  }
  return r;
}

module.exports = { identify, ask, decode, peaksOf, encode, SPEED_MARK, SR };
