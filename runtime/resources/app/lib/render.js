// Сохранение версии трека с эффектами (speed up, slowed + reverb, 8D…) — те же настройки, что в плеере, но через ffmpeg.
'use strict';
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного
const fs = require('fs');
const os = require('os');
const path = require('path');

const SR = 48000;
const EQ_FREQ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

// «Зал» для реверба — такой же шум с затуханием, как в плеере, в виде WAV
function impulseWav(file, sec = 3.2, decay = 2.6) {
  const n = Math.floor(SR * sec), data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const env = Math.pow(1 - i / n, decay);
    for (let c = 0; c < 2; c++) data.writeInt16LE(Math.round((Math.random() * 2 - 1) * env * 32000), i * 4 + c * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

function chain(f) {
  const a = ['aformat=channel_layouts=stereo', `aresample=${SR}`];
  if (Math.abs(f.speed - 1) > 0.001) {
    if (f.keepPitch) {
      let s = f.speed;
      while (s > 2) { a.push('atempo=2'); s /= 2; }
      while (s < 0.5) { a.push('atempo=0.5'); s /= 0.5; }
      a.push(`atempo=${s.toFixed(4)}`);
    } else a.push(`asetrate=${Math.round(SR * f.speed)}`, `aresample=${SR}`); // тон меняется вместе со скоростью
  }
  if (f.bass) a.push(`bass=f=100:g=${f.bass}:t=q:w=0.7`);
  EQ_FREQ.forEach((fr, i) => {
    const g = (f.eq || [])[i]; if (!g) return;
    if (i === 0) a.push(`bass=f=${fr}:g=${g}:t=q:w=0.7`);
    else if (i === EQ_FREQ.length - 1) a.push(`treble=f=${fr}:g=${g}:t=q:w=0.7`);
    else a.push(`equalizer=f=${fr}:t=q:w=1.4:g=${g}`);
  });
  if (f.eightD) a.push(`apulsator=mode=sine:hz=${f.eightDRate}:amount=1:offset_l=0:offset_r=0.5`, "volume=1.5"); // панорама «съедает» ~3–5 дБ
  return a.join(',');
}

function render(src, out, f, durationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lbx-fx-'));
    // Сбой (нет места, ошибка фильтра, зависли и прервали) — недописанный файл в папке музыки не оставляем: имя out
    // выбрано свободным специально для этой версии (main/tracks.js), чужого файла здесь нет
    const done = (err) => {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (err) { try { fs.rmSync(out, { force: true }); } catch { } }
      err ? reject(err) : resolve(out);
    };
    const post = [f.normalize ? 'acompressor=threshold=-24dB:ratio=4:attack=10:release=250:knee=6:makeup=2' : null, 'alimiter=limit=0.95:level=disabled'].filter(Boolean).join(',');
    const args = ['-v', 'error', '-y', '-i', src];
    let graph;
    if (f.reverb > 0.01) {
      const ir = path.join(tmp, 'ir.wav'); impulseWav(ir);
      args.push('-i', ir);
      graph = `[0:a]${chain(f)},asplit[d][w];[w][1:a]afir=irnorm=1:irgain=1[r];` +
        `[d]volume=${(1 - f.reverb * 0.45).toFixed(3)}[d2];[r]volume=${(f.reverb * 1.4).toFixed(3)}[r2];` +
        `[d2][r2]amix=inputs=2:normalize=0:duration=first,${post}[out]`;
    } else graph = `[0:a]${chain(f)},${post}[out]`;
    args.push('-filter_complex', graph, '-map', '[out]', '-vn', '-c:a', 'aac', '-b:a', '256k', '-progress', 'pipe:1', '-nostats', out);
    const p = CP.apply(spawn(require('./bins').FFMPEG, args, { windowsHide: true }));
    const total = durationSec / (f.speed || 1);
    // Потолок: рендер идёт в темпе звука, но зависший ffmpeg не должен держать окно «сохраняю…» вечно
    const cap = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, Math.max(300e3, (total || 300) * 1000));
    let err = '';
    p.stdout.on('data', d => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m && total && onProgress) onProgress(Math.min(99, +m.pop().split('=')[1] / 1e6 / total * 100));
    });
    p.stderr.on('data', d => { if (err.length < 8000) err += d; });
    p.on('error', e => { clearTimeout(cap); done(e); });
    p.on('close', code => { clearTimeout(cap); code === 0 ? done() : done(new Error(err.trim().split('\n').pop() || 'ffmpeg ' + code)); });
  });
}

module.exports = { render, chain };
