// Похожие треки, волна, подборки на главной и «Микс дня» (радио YouTube Music + по желанию Last.fm, lib/similar.js).
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const SIM = require('../lib/similar');
const { lib, USER, findTrack, remember, settings } = require('./core');

const simOpts = t => ({
  lastfmKey: (settings().lastfmKey || '').trim(),
  onYtId: ytId => { if (lib.data.tracks[t.id]) lib.update(t.id, { ytId }); else t.ytId = ytId; },
});

ipcMain.handle('similar:get', async (_e, id) => {
  const t = findTrack(id);
  if (!t) throw new Error('Трек не найден');
  const list = await SIM.similar(t, simOpts(t));
  return { name: `Похоже на «${t.title}»`, kind: 'similar', seed: id, tracks: remember(list.slice(0, 40)) };
});

// Следующая порция волны: по нескольку треков от каждого «зерна», без повторов того, что уже звучало/в очереди
ipcMain.handle('wave:more', async (_e, { seeds = [], excludeIds = [], n = 8 }) => {
  const ex = new Set(excludeIds.map(findTrack).filter(Boolean).map(SIM.trackKey));
  const tracks = [...new Set(seeds)].slice(0, 10).map(findTrack).filter(Boolean);
  const lists = [];
  let cursor = 0;
  // Ограничиваем число одновременных запросов и сохраняем исходный порядок.
  async function worker() {
    while (cursor < tracks.length) {
      const i = cursor++, t = tracks[i];
      lists[i] = await SIM.similar(t, simOpts(t)).catch(() => []);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, tracks.length) }, worker));
  // чуть перемешиваем: ближе к началу — более похожие, но не всегда одни и те же
  const pools = lists.map(l => l.map((x, i) => [i + Math.random() * 10, x]).sort((a, b) => a[0] - b[0]).map(p => p[1]));
  const out = [];
  for (let round = 0; out.length < n && pools.some(p => p.length); round++) {
    for (const p of pools) {
      while (p.length) {
        const x = p.shift(), k = x.k || SIM.trackKey(x);
        if (ex.has(k)) continue;
        ex.add(k); out.push(x); break;
      }
      if (out.length >= n) break;
    }
  }
  if (!out.length && !lists.some(l => l.length)) throw new Error('Не удалось подобрать похожие — проверьте интернет');
  return remember(out);
});

const HOME_FILE = path.join(USER, 'home.json');
let home = null;
try { home = JSON.parse(fs.readFileSync(HOME_FILE, 'utf8')); for (const sec of home.sections || []) remember(sec.tracks); } catch { home = null; }

// «Зёрна» для подборок: любимые, часто играемые и свежие треки разных исполнителей
function homeSeeds(n = 4) {
  const all = lib.data.order.map(id => lib.data.tracks[id]).filter(t => t && !t.parent);
  const week = Date.now() - 14 * 86400e3;
  const scored = all.map(t => [(t.liked ? 5 : 0) + Math.min(t.plays || 0, 20) / 2 + ((t.added || 0) > week ? 2 : 0) + Math.random() * 4, t]).sort((a, b) => b[0] - a[0]);
  const seen = new Set(), out = [];
  for (const [, t] of scored) {
    const a = (t.artist || t.title).toLowerCase();
    if (seen.has(a)) continue;
    seen.add(a); out.push(t);
    if (out.length >= n) break;
  }
  return out;
}
let homeBuilding = null;
ipcMain.handle('home:get', async (_e, force) => {
  if (!force && home && home.sections.length && Date.now() - home.at < 12 * 3600e3) return home;
  if (homeBuilding) return homeBuilding;
  homeBuilding = (async () => {
    const seeds = homeSeeds();
    const secs = await Promise.all(seeds.map(t => SIM.similar(t, { ...simOpts(t), fresh: !!force })
      .then(list => ({ seed: t.id, title: t.artist ? `Похоже на ${t.artist}` : `Похоже на «${t.title}»`, sub: `по треку «${t.title}»`, tracks: remember(list.slice(0, 14)) }))
      .catch(() => null)));
    // Библиотека пока пустая (или подборки не собрались) — популярное сейчас, чтобы было что включить с первой минуты
    if (seeds.length < 2) {
      const top = await require('../lib/deezer').chart(30).catch(() => []);
      if (top.length) secs.push({ title: 'Популярное сейчас', sub: 'чарт Deezer', tracks: remember(top) });
    }
    home = { at: Date.now(), sections: secs.filter(x => x && x.tracks.length) };
    if (home.sections.length) fs.writeFileSync(HOME_FILE, JSON.stringify(home));
    return home;
  })().finally(() => { homeBuilding = null; });
  return homeBuilding;
});

// «Микс дня» (lib/mix.js): любимое, что давно не звучало, вперемешку с новым похожим. Собирается раз в день
// (в полночь — новый) и хранится в mix.json. Без интернета — только знакомое; тогда через 20 минут пробуем снова
const MIX = require('../lib/mix');
const MIX_FILE = path.join(USER, 'mix.json');
let mix = null;
try { mix = JSON.parse(fs.readFileSync(MIX_FILE, 'utf8')); remember(mix.tracks || []); } catch { mix = null; }
let mixBuilding = null;
// Треки на выдачу: удалённые из библиотеки за день — без них
const mixOut = m => ({ day: m.day, at: m.at, full: m.full, tracks: m.ids.map(findTrack).filter(Boolean) });
ipcMain.handle('mix:get', async () => {
  const day = MIX.dayKey();
  if (mix && mix.day === day && (mix.full || Date.now() - mix.at < 20 * 60e3)) return mixOut(mix);
  if (mixBuilding) return mixBuilding;
  mixBuilding = (async () => {
    const data = lib.data, now = Date.now();
    const fam = MIX.familiar(data, { now, seed: day });
    const seeds = MIX.seeds(data, fam, { now, seed: day });
    const lists = await Promise.all(seeds.map(t => SIM.similar(t, simOpts(t)).catch(() => [])));
    const have = new Set(data.order.map(id => data.tracks[id]).filter(Boolean).map(SIM.trackKey));
    const nw = remember(MIX.fresh(lists, { n: MIX.freshCount(fam.length), have, keyOf: x => x.k || SIM.trackKey(x) }));
    const ids = MIX.weave(fam, nw.map(x => x.id), id => MIX.artistKey(findTrack(id)));
    mix = { day, at: Date.now(), full: nw.length > 0, ids, tracks: nw };
    if (ids.length) try { fs.writeFileSync(MIX_FILE, JSON.stringify(mix)); } catch { }
    return mixOut(mix);
  })().finally(() => { mixBuilding = null; });
  return mixBuilding;
});
