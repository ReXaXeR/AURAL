// Дозаполнение треков в фоне: исполнитель и обложки (SoundCloud и Spotify через oEmbed), длительность (из файла),
// исполнитель у треков, где его нет (повторный oEmbed, потом Shazam — только если совпало название).
'use strict';
const fs = require('fs');
const R = require('../lib/resolve');
const META = require('../lib/meta');
const BINS = require('../lib/bins');
const { normTitle } = require('../lib/dupes');
const { sleep } = require('../lib/util');
const { lib, send, S, CACHE, tempTracks } = require('./core');

// Исполнитель/обложки для SoundCloud и Spotify — в фоне, интерфейс обновляется по мере готовности
function fillMeta(tracks, opts = {}) {
  tracks = [...new Map(tracks.filter(Boolean).map(t => [t.id, t])).values()];
  if (!tracks.some(META.needs)) return Promise.resolve(0);
  return META.fill(tracks, (id, patch) => {
    const t = lib.data.tracks[id] || tempTracks.get(id);
    if (!t) return;
    Object.assign(t, patch);
    if (lib.data.tracks[id]) lib.save();
  }, batch => send('tracks:meta', batch), opts.conc, opts.gap).catch(() => 0);
}

// Длительность: в списках SoundCloud (лайки и т. п.) её нет, oEmbed её тоже не даёт — берём из файла
// (скачанного или из кэша), без запросов к сайту. Остальные получат время при скачивании или первом прослушивании
let durBusy = false;
async function fillDurations(ids) {
  if (durBusy && !ids) return;
  if (!ids) durBusy = true;
  try {
    const list = (ids || lib.data.order).map(id => lib.data.tracks[id]).filter(t => t && !t.duration);
    let batch = [];
    for (const t of list) {
      // фоновый проход (без ids) — не в игровом режиме: ffprobe на каждый файл. Включили посреди — продолжим позже
      if (!ids && require('./game').on()) { setTimeout(() => fillDurations().catch(() => { }), 30 * 60e3); break; }
      const f = (t.file && fs.existsSync(t.file) && t.file) || R.cacheFile(CACHE, t.id);
      if (!f) continue;
      const d = await BINS.durationOf(f);
      if (!d || !lib.data.tracks[t.id] || t.duration) continue;
      t.duration = d; batch.push({ id: t.id, duration: d });
      if (batch.length >= 25) { lib.save(); send('tracks:meta', batch); batch = []; }
    }
    if (batch.length) { lib.save(); send('tracks:meta', batch); }
  } finally { if (!ids) durBusy = false; }
}

// Треки без исполнителя. Чаще всего это SoundCloud, где oEmbed когда-то не ответил (например, пока сайт
// временно не пускал) — спрашиваем ещё раз, медленно, по одному. Не помогло — узнаём по звуку (Shazam),
// но берём исполнителя, только если Shazam узнал песню с тем же названием. Каждый трек — не чаще раза в неделю
let artistsBusy = false;
async function fillArtists() {
  if (artistsBusy || !S.online) return;
  // Shazam по файлу — ffmpeg на каждый трек: не в игровом режиме (включён — попробуем позже)
  const later = () => setTimeout(() => fillArtists().catch(e => console.error('fillArtists', e.message)), 30 * 60e3);
  if (require('./game').on()) return later();
  artistsBusy = true;
  try {
    const need = () => lib.data.order.map(id => lib.data.tracks[id]).filter(t => t && !t.parent && !t.artist && Date.now() - (t.artistTry || 0) > 7 * 86400e3);
    // 1. oEmbed ещё раз (по одному, раз в 1,5 с)
    const sc = need().filter(t => R.isSC(t.url));
    if (sc.length) {
      for (const t of sc) t.metaDone = false;
      await fillMeta(sc, { conc: 1, gap: 1500 });
    }
    // 2. Shazam по скачанному файлу или кэшу
    const SHZ = require('./shazam');
    let found = 0;
    for (const t of need()) {
      if (!S.online || !lib.data.tracks[t.id]) break;
      if (require('./game').on()) return later(); // остальные не отмечаем «проверенными» — их не проверяли
      const src = (t.file && fs.existsSync(t.file) && t.file) || R.cacheFile(CACHE, t.id);
      let artist = '';
      if (src) {
        const r = await SHZ.identifyQuiet(src).catch(() => null);
        const a = normTitle(t.title), b = normTitle(r && r.title);
        if (r && r.artist && a && b && (a.includes(b) || b.includes(a))) artist = r.artist;
      }
      if (!lib.data.tracks[t.id]) continue;
      lib.update(t.id, { artistTry: Date.now(), ...(artist ? { artist } : {}) });
      if (artist) { found++; send('track:changed', t); }
      await sleep(1500);
    }
    for (const t of need()) lib.update(t.id, { artistTry: Date.now() });
    if (found) console.log('fillArtists: Shazam нашёл исполнителя у', found);
  } finally { artistsBusy = false; }
}

// Год выхода (для умных плейлистов) — из каталога Deezer, по одному треку раз в 1,5 с, в фоне
let yearsBusy = false;
async function fillYears() {
  if (yearsBusy || !S.online || require('./game').on()) return;
  yearsBusy = true;
  try {
    // online() → false — остановиться: и когда включили игровой режим посреди прохода (следующий — через 6 ч)
    const r = await require('../lib/years').fill(lib, { online: () => S.online && !S.quitting && !require('./game').on(), gap: 1500, onBatch: b => send('tracks:meta', b) });
    if (r.found) console.log('fillYears: год выхода нашёлся у', r.found, 'из', r.checked);
  } finally { yearsBusy = false; }
}

function start() {
  // Уже добавленные раньше треки SoundCloud без исполнителя/обложки — дозаполняем один раз в фоне
  setTimeout(() => fillMeta(Object.values(lib.data.tracks)), 8000);
  setTimeout(() => fillDurations(), 12000);
  setTimeout(() => fillArtists().catch(e => console.error('fillArtists', e.message)), 90e3);
  setTimeout(() => fillYears().catch(e => console.error('fillYears', e.message)), 150e3);
  setInterval(() => fillYears().catch(e => console.error('fillYears', e.message)), 6 * 3600e3);
}

Object.assign(module.exports, { fillMeta, fillDurations, fillArtists, fillYears, start });
