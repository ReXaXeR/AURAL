// Громкость трека «на слух» — интегральная громкость EBU R128 (LUFS), как ReplayGain у плееров и нормализация у Spotify.
// Считает ffmpeg (фильтр ebur128) — быстро, сотни секунд звука в секунду; с низким приоритетом, чтобы не мешать.
'use strict';
const os = require('os');
const { spawn } = require('child_process');
const BINS = require('./bins');

// Сводка фильтра в конце вывода ffmpeg: «Integrated loudness: I: -7.9 LUFS»
function parseLufs(text) {
  const m = String(text).match(/Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const v = m ? +m[1] : NaN;
  return Number.isFinite(v) && v > -70 && v < 5 ? Math.round(v * 10) / 10 : null;
}
// Файл → LUFS (или null: не звук, тишина, нет ffmpeg). Дольше 15 минут не слушаем — хватает
// prio — приоритет ffmpeg: 10 (ниже обычного) или 19 (только когда процессор свободен — в игровом режиме)
function measure(file, ffmpeg = BINS.FFMPEG, prio = 10) {
  return new Promise(resolve => {
    let err = '';
    const args = ['-hide_banner', '-nostats', '-t', '900', '-i', file, '-vn', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'];
    const p = spawn(ffmpeg, args, { windowsHide: true });
    try { os.setPriority(p.pid, prio); } catch { } // не мешать плееру (и игре)
    const cap = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, 120e3); // потолок: 2 минуты на замер
    p.stderr.on('data', d => { err = (err + d).slice(-3000); });
    p.on('error', () => { clearTimeout(cap); resolve(null); });
    p.on('close', () => { clearTimeout(cap); resolve(parseLufs(err)); });
  });
}

module.exports = { parseLufs, measure };
