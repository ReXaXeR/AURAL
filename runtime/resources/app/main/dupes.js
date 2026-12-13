// Одинаковые треки (lib/dupes.js): показать группы и объединить. Лишние файлы удаляются,
// только если лежат в своей папке Linkbox и больше ни одному треку не нужны.
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const D = require('../lib/dupes');
const OFF = require('../lib/offline');
const { lib, dropCache, settings } = require('./core');
const DL = require('./downloads');
const HI = require('./history');

const hasFile = t => !!(t && t.file && fs.existsSync(t.file));
const groups = () => D.findGroups(lib.data, { ignore: settings().dupIgnore || [], hasFile });
const brief = t => ({ id: t.id, title: t.title, artist: t.artist, source: t.source, duration: t.duration, thumb: t.thumb, alt: !!t.alt, altReason: t.altReason || '', unavail: t.unavail || '',
  file: hasFile(t), liked: !!t.liked, plays: t.plays || 0, playlists: lib.data.playlists.filter(p => p.tracks.includes(t.id)).length, url: t.url || '' });

ipcMain.handle('dupes:list', () => groups().map(g => ({ ...g, tracks: g.ids.map(id => brief(lib.data.tracks[id])) })));

// list — [{ ids, keep }]; без list — все найденные группы с выбором по умолчанию
ipcMain.handle('dupes:merge', (_e, list) => {
  const todo = Array.isArray(list) ? list : groups();
  const own = OFF.roots(settings().musicDir).lib;
  const map = {}, files = [];
  let merged = 0;
  for (const g of todo) {
    const ids = (g.ids || []).filter(id => lib.data.tracks[id]);
    if (ids.length < 2 || !ids.includes(g.keep)) continue;
    const r = D.merge(lib.data, ids, g.keep, { hasFile });
    Object.assign(map, r.map); files.push(...r.files);
    r.removed.forEach(dropCache);
    merged++;
  }
  // Файлы убранных копий: только из своей папки и если ни один оставшийся трек на них не ссылается
  const used = new Set(Object.values(lib.data.tracks).map(t => t.file).filter(Boolean));
  let deleted = 0;
  for (const f of files) {
    if (used.has(f) || path.dirname(f) !== own) continue;
    try { fs.rmSync(f, { force: true }); deleted++; } catch { }
  }
  // Текст, выбранный вручную из найденных (и его сдвиг), — тоже оставленной копии, если у неё такого нет
  try {
    const LY = require('./lyrics').lyrics;
    for (const [from, to] of Object.entries(map)) { const a = LY.read(from), b = LY.read(to); if (a && a.manual && !(b && b.manual)) LY.write(to, a); }
  } catch (e) { console.error('dupes lyrics', e.message); }
  lib.save();
  if (Object.keys(map).length) { try { HI.H.remap(map); } catch (e) { console.error('history remap', e.message); } }
  DL.syncFoldersSoon(); DL.offlineStatus();
  return { merged, removed: Object.keys(map).length, deleted, map };
});

// «Это разные треки» — группу больше не предлагаем
ipcMain.handle('dupes:ignore', (_e, key) => {
  const list = [...new Set([...(settings().dupIgnore || []), String(key)])].slice(-2000);
  lib.setSettings({ dupIgnore: list });
  return list.length;
});
