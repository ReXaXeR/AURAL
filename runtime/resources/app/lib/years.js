// Год выхода песни — для умных плейлистов («вышли в 2020 году», «до 2010»). У треков из ссылок года нет: узнаём его
// в каталоге Deezer — песню по исполнителю и названию, потом её дату выхода. Медленно, по одному, в фоне.
// Версию («Speed Up», «Remix»), которой нет в каталоге, считаем по оригиналу. Не нашлось — спросим снова через 60 дней.
'use strict';
const VER = require('../src/versions');

const RETRY = 60 * 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const yearFrom = s => { const y = parseInt(String(s || '').slice(0, 4), 10); return y >= 1900 && y <= new Date().getFullYear() + 1 ? y : 0; };
// Кому искать: года нет, есть название и исполнитель (или номер в каталоге), давно не спрашивали.
// Сохранённые версии с эффектами (parent) — не песни из каталога
const needs = (t, now = Date.now()) => !!t && !t.parent && !(parseInt(t.year, 10) > 0) && !!t.title && !!(t.artist || t.dz) && now - (t.yearTry || 0) > RETRY;

// Трек → год (0 — не нашлось). dz — каталог (lib/deezer.js; в проверках — подставной)
async function lookup(t, dz = require('./deezer')) {
  let id = t.dz || 0; // из каталога (поиск, страница исполнителя) — номер уже известен
  if (!id) {
    let f = await dz.findTrack(t.artist, t.title);
    const p = VER.parse(t.title);
    if (!f && p.label && p.base) f = await dz.findTrack(t.artist, p.base);
    id = f && f.dz;
  }
  if (!id) return 0;
  const info = await dz.trackInfo(id);
  return info ? yearFrom(info.date) : 0;
}

// Пройти по библиотеке (lib/library.js). online() → false — остановиться; onBatch(список {id, year}) — сообщить окну.
// Год — не правка трека (mt не меняется), как обложки из фона: так он доходит и до телефона при синхронизации
async function fill(lib, { online = () => true, gap = 1500, onBatch = () => { }, dz, max = Infinity } = {}) {
  let checked = 0, found = 0, errs = 0, dirty = 0, batch = [];
  const flush = () => { if (dirty) { lib.save(); dirty = 0; } if (batch.length) { onBatch(batch); batch = []; } };
  for (const id of [...lib.data.order]) {
    if (checked >= max) break;
    if (!needs(lib.data.tracks[id])) continue;
    if (!online()) break;
    checked++;
    let y = 0;
    try { y = await lookup(lib.data.tracks[id], dz); errs = 0; }
    catch { if (++errs >= 5) break; await sleep(gap * 3); continue; } // каталог не отвечает — спросим этот трек в другой раз
    const t = lib.data.tracks[id];
    if (!t) continue;
    if (y) { t.year = y; delete t.yearTry; found++; batch.push({ id, year: y }); } else t.yearTry = Date.now();
    if (++dirty >= 20) flush();
    if (gap) await sleep(gap);
  }
  flush();
  return { checked, found };
}

module.exports = { needs, lookup, fill, yearFrom, RETRY };
