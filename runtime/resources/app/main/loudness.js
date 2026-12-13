// Выравнивание громкости: «на слух» громкость каждого трека (LUFS — как ReplayGain у плееров и нормализация
// у Spotify) считаем по файлу — скачанному или из кэша прослушивания. Окно подгоняет усиление трека к −14 LUFS
// (src/fx.js). Считаем по одному в фоне, с низким приоритетом; трек, который сейчас играет, — без очереди.
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const R = require('../lib/resolve');
const { measure } = require('../lib/loudness');
const { lib, send, CACHE, tempTracks } = require('./core');

const findT = id => lib.data.tracks[id] || tempTracks.get(id);
const fileOf = t => (t.file && fs.existsSync(t.file) && t.file) || R.cacheFile(CACHE, t.id);
// Ключ — трек и поколение его звука (lib/resolve.js soundGen): запись сменили посреди замера — это громкость прежней,
// её не записываем (раньше новая запись получала громкость старой), а замер новой — отдельный
const busy = new Map();
const failed = new Map(); // ключ → когда не получилось (тишина, не звук): не мучаем ffmpeg на каждый запрос трека
function analyze(id) {
  const gen = R.soundGen(id), key = id + '#' + gen;
  if (busy.has(key)) return busy.get(key);
  const t = findT(id);
  if (!t) return Promise.resolve(null);
  if (typeof t.lufs === 'number') return Promise.resolve(t.lufs);
  if (Date.now() - (failed.get(key) || 0) < 10 * 60e3) return Promise.resolve(null);
  const job = (async () => {
    const f = fileOf(t);
    if (!f) return null;
    const v = await measure(f, undefined, require('./game').on() ? 19 : 10); // в игре — только свободным процессором
    if (R.soundGen(id) !== gen) return null;
    if (v == null) { failed.set(key, Date.now()); return null; }
    if (lib.data.tracks[id]) lib.update(id, { lufs: v }); else t.lufs = v;
    send('tracks:meta', [{ id, lufs: v }]);
    return v;
  })().finally(() => busy.delete(key));
  busy.set(key, job);
  return job;
}
// Трек только что лёг в кэш (послушали онлайн) — считаем сразу: окно поправит громкость прямо во время песни
const cached = id => { analyze(id).catch(() => { }); };

// Фон: вся библиотека, у чего есть файл. По одному, с паузой — чтобы не мешать
let bgBusy = false;
async function background() {
  if (bgBusy || require('./game').on()) return; // игровой режим — потом
  bgBusy = true;
  try {
    for (const id of [...lib.data.order]) {
      // включили игровой режим посреди прохода — остальное потом (следующий проход — через 30 минут). Раньше проверка
      // была только на входе, и уже начатый проход запускал ffmpeg для всей библиотеки и во время игры
      if (require('./game').on()) break;
      const t = lib.data.tracks[id];
      if (!t || typeof t.lufs === 'number' || !fileOf(t)) continue;
      await analyze(id).catch(() => null);
      await new Promise(r => setTimeout(r, 700));
    }
  } finally { bgBusy = false; }
}

ipcMain.handle('loudness:get', (_e, id) => analyze(id).catch(() => null));
function start() { setTimeout(() => background().catch(() => { }), 45e3); setInterval(() => background().catch(() => { }), 30 * 60e3); }

Object.assign(module.exports, { analyze, cached, start });
