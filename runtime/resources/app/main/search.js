// Поиск: песни и исполнители (каталог Deezer), по словам из песни (Genius; если не нашлось — YouTube по фразе),
// в библиотеке по сохранённым текстам, подсказки при наборе; страница исполнителя и альбома, «Похожие на …».
// Треки из каталога без ссылки — играют с YouTube по «исполнитель — название» (resolve.ensureUrl).
'use strict';
const { ipcMain, net } = require('electron');
const fs = require('fs');
const path = require('path');
const R = require('../lib/resolve');
const DZ = require('../lib/deezer');
const WA = require('../lib/webartist');
const GN = require('../lib/genius');
const VER = require('../src/versions');
const AS = require('../lib/artstats');
const { lib, USER, CACHE, S, send, remember } = require('./core');
AS.init(CACHE);

GN.useFetch((u, o) => net.fetch(u, o)); // Genius не пускает простой fetch из Node, а сетью Electron — пускает

const clip = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);
// Исполнители-однодневки из каталога (1 поклонник, без фото, «X & Y» для одного совместного трека) только мешают.
// Оставляем: с фото и хотя бы сотней поклонников (или с точным именем из запроса); одинаковые имена — самого известного
function realArtists(list, q) {
  const best = new Map();
  for (const a of list) { const k = DZ.normName(a.name), b = best.get(k); if (!b || a.fans > b.fans) best.set(k, a); }
  const nq = DZ.normName(q);
  return list.filter(a => best.get(DZ.normName(a.name)) === a)
    .filter(a => (a.noPicture ? a.fans >= 20000 : a.fans >= 100 || (!!nq && DZ.normName(a.name) === nq)));
}

ipcMain.handle('search:songs', async (_e, q, n = 30) => remember(await DZ.searchTracks(clip(q), Math.min(+n || 30, 100))));
ipcMain.handle('search:artists', async (_e, q, n = 8) => realArtists(await DZ.searchArtists(clip(q), Math.min(+n || 8, 25)), q));
ipcMain.handle('search:youtube', async (_e, q, n = 15) => remember(await R.searchYouTube(clip(q), Math.min(+n || 15, 30))));
ipcMain.handle('search:soundcloud', async (_e, q) => remember((await R.searchSoundCloud(clip(q))).tracks));

// Подсказки при наборе (lib/suggest.js): несколько песен и исполнителей из каталога и продолжения запроса из подсказок
// YouTube. Ответы помнятся 10 минут; новый набор отменяет прошлый запрос в сеть (окно ещё и само отбрасывает устаревшие).
// По исходному пусто — пробуется другая раскладка и транслит (alt — по какому варианту нашлось)
const SG = require('../lib/suggest');
const suggester = SG.createSuggester({
  deezer: { tracks: (q, signal) => DZ.searchTracks(q, 6, { signal }), artists: (q, signal) => DZ.searchArtists(q, 5, { signal }) },
  completions: (q, signal) => SG.youtubeCompletions((u, o) => net.fetch(u, o), q, signal),
});
ipcMain.handle('search:suggest', async (_e, q) => {
  q = clip(q);
  if (q.length < 2 || !S.online) return { tracks: [], artists: [], complete: [], alt: '' };
  const r = await suggester.ask(q);
  if (r.aborted) return { aborted: true, tracks: [], artists: [], complete: [], alt: '' };
  return { tracks: remember(r.tracks), artists: realArtists(r.artists, r.alt || q).slice(0, 3), complete: r.complete, alt: r.alt, cached: !!r.cached };
});

// ── По словам ──
// Genius находит песню по строчке текста; тот же трек ищем в каталоге — с длительностью YouTube подберёт точнее
async function byLyrics(text) {
  const q = clip(text);
  if (q.split(' ').length < 2) return { via: 'none', tracks: [], hits: {} };
  let found = [], err = '';
  try { found = (await GN.searchLyrics(q, { limit: 10 })).filter(h => !h.instrumental); } catch (e) { err = e.message; }
  if (found.length) {
    const top = found.slice(0, 8);
    const tracks = await Promise.all(top.map(async h => (await DZ.findTrack(h.artist, h.title).catch(() => null)) || {
      id: R.idOf(`genius:${h.gid}`), title: h.title, artist: h.artist, album: '', duration: 0, thumb: h.thumb,
      url: '', search: `${h.artist} - ${h.title}`, source: 'Genius', added: Date.now(),
    }));
    const hits = {};
    tracks.forEach((t, i) => { if (!hits[t.id]) hits[t.id] = { snippet: top[i].snippet, ranges: top[i].ranges, year: top[i].year, views: top[i].views }; });
    const uniq = [...new Map(tracks.map(t => [t.id, t])).values()];
    return { via: 'genius', tracks: remember(uniq), hits };
  }
  // Запасной путь: видео с этой фразой (обычно это lyric video, где текст есть в названии или описании)
  const yt = await R.searchYouTube(`"${q}"`, 10).catch(e => { if (!err) err = e.message; return []; });
  return { via: yt.length ? 'youtube' : 'none', tracks: remember(yt), hits: {}, err };
}
ipcMain.handle('search:lyrics', (_e, q) => byLyrics(q));

// ── В библиотеке по сохранённым текстам песен (lyrics/<id>.json) ──
const LYR = path.join(USER, 'lyrics');
const flat = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
let lyrIndex = null, lyrAt = 0;
function lyricsIndex() {
  if (lyrIndex && Date.now() - lyrAt < 60e3) return lyrIndex;
  const idx = new Map();
  for (const id of lib.data.order) {
    const t = lib.data.tracks[id]; if (!t) continue;
    const key = String(t.parent || id).replace(/[^\w-]/g, '');
    let d = t.myLyrics && t.myLyrics.text ? require('../lib/lyrics').fromText(t.myLyrics.text) : null; // свой текст — главнее найденного
    if (!d) try { d = JSON.parse(fs.readFileSync(path.join(LYR, key + '.json'), 'utf8')); } catch { continue; }
    const lines = d && d.found ? (d.synced ? d.synced.map(l => l[1]) : String(d.plain || '').split('\n')).map(l => l.trim()).filter(Boolean) : [];
    if (lines.length) idx.set(id, { lines, flat: lines.map(flat) });
  }
  lyrIndex = idx; lyrAt = Date.now();
  return idx;
}
// → [{ id, line }]: где в тексте встретились слова запроса (строка целиком или на стыке двух строк)
function searchLocalLyrics(q, limit = 30) {
  const f = flat(q);
  if (f.length < 4) return [];
  const out = [];
  for (const [id, d] of lyricsIndex()) {
    let at = d.flat.findIndex(l => l.includes(f));
    if (at < 0) at = d.flat.findIndex((l, i) => i + 1 < d.flat.length && `${l} ${d.flat[i + 1]}`.includes(f));
    if (at >= 0) out.push({ id, line: d.lines[at] + (d.flat[at].includes(f) ? '' : ' / ' + d.lines[at + 1]) });
    if (out.length >= limit) break;
  }
  return out;
}
ipcMain.handle('search:local', (_e, q) => searchLocalLyrics(q));
const lyricsChanged = () => { lyrIndex = null; };

// ── Исполнитель ──
// Исполнитель из каталога Deezer; нет там (или у него пусто) — профиль по YouTube и SoundCloud (lib/webartist.js)
// У небольших исполнителей «Популярных» в каталоге одна-две песни (или ни одной) — добираем из свежих релизов
async function fillTop(top, albums) {
  if (top.length >= 5 || !albums.length) return top;
  const seen = new Set(top.map(t => DZ.normName(t.title)));
  const lists = await Promise.all(albums.filter(al => al.type !== 'compile').slice(0, 4).map(al => DZ.album(al.id).then(r => r.tracks).catch(() => [])));
  const out = top.slice();
  for (const t of lists.flat()) {
    if (out.length >= 10) break;
    const k = DZ.normName(t.title);
    if (!seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out;
}
// Тот ли это исполнитель: если в библиотеке у человека есть его песни, хоть одна должна найтись среди
// популярных или релизов (одна песня — не довод: могла не попасть в каталог)
const { songKey, sameSong } = WA;
async function sameArtist(a, titles, top, albums) {
  const want = [...new Map((titles || []).map(t => [songKey(t), t])).entries()].filter(([k]) => k);
  // одна песня — не довод для известного исполнителя (могла не попасть в каталог), но у малоизвестного тёзки
  // («Смерть», 3 поклонника, — металл-группа, а у человека мем-песня) проверяем и её
  if (!want.length || (want.length < 2 && a.fans >= 1000)) return true;
  const have = [...new Set([...top.map(t => songKey(t.title)), ...albums.map(al => songKey(al.title))])].filter(Boolean);
  if (want.some(([k]) => have.some(h => sameSong(h, k)))) return true;
  // не в популярном и не синглом — может, где-то в альбоме: ищем саму песню и смотрим, чья она
  for (const [k, t] of want.slice(0, 2)) {
    const r = await DZ.searchTracks(`${a.name} ${t}`, 8).catch(() => []);
    if (r.some(x => x.dzArtist === a.id && sameSong(songKey(x.title), k))) return true;
  }
  return false;
}
// ref: { id } — из каталога; { name, hint: { titles, sc, full } } — по имени из библиотеки: titles — его песни
// у человека, sc — его страницы SoundCloud (откуда эти песни), full — как он подписан целиком («Rauf & Faik»)
ipcMain.handle('artist:get', async (_e, ref) => {
  ref = ref || {};
  const hint = ref.hint || {};
  const load = async a => {
    const [top0, albums] = await Promise.all([DZ.artistTop(a.id, 50).catch(() => []), DZ.artistAlbums(a.id).catch(() => [])]);
    return { a, top0, albums };
  };
  const answer = async ({ a, top0, albums }) => {
    const [top, related] = await Promise.all([fillTop(top0, albums), DZ.related(a.id, 18).catch(() => [])]);
    return { artist: a, top: remember(top), albums, related: realArtists(related, '') };
  };
  if (ref.id) return answer(await load(await DZ.artist(ref.id)));
  // part — нажали на одно имя из нескольких («9mice» в «Kai Angel, 9mice»). Сначала: не дуэт ли это и не одно ли
  // это имя целиком («Rauf & Faik», «Tyler, The Creator» есть в каталоге как есть), потом — сам он, без склеек
  if (ref.part) {
    for (const n of [ref.whole, ref.pair].map(clip).filter(x => x && DZ.normName(x) !== DZ.normName(ref.name))) {
      const a = (await DZ.artistsByName(n, 5).catch(() => [])).find(x => DZ.normName(x.name) === DZ.normName(n) && x.fans >= 3000);
      if (a) return answer(await load(a));
    }
  }
  const name = clip(ref.part ? ref.name : VER.firstArtist(ref.name) || ref.name);
  if (!name) throw new Error('Исполнитель не найден');
  // имя целиком («Rauf & Faik» — это дуэт, а не «Rauf»), потом первый из нескольких
  const full = clip(ref.name), group = !ref.part && /\s(&|and|и)\s/i.test(full) && !/,|\sfeat\.?\s|\sft\.?\s|\s[xх×]\s/i.test(full);
  const names = ref.part ? [name] : [...new Set([full, ...(hint.full || []).map(clip), name].filter(Boolean))].slice(0, 3);
  let empty = null, late = false;
  const pick = (async () => {
    for (const n of names) {
      for (const a of await DZ.artistsByName(n, 3).catch(() => [])) {
        if (late) return null;
        const d = await load(a);
        if (!d.top0.length && !d.albums.length) { empty = empty || a; continue; }
        if (await sameArtist(a, hint.titles, d.top0, d.albums)) return d;
      }
    }
    return null;
  })();
  // каталог еле отвечает (бывает у провайдеров) — не держим человека: через 16 с собираем профиль сами
  const found = await Promise.race([pick, new Promise(r => setTimeout(r, 16000, null))]);
  late = true;
  if (found) return answer(found);
  // в каталоге его нет (или там тёзка) — профиль по YouTube и SoundCloud
  const w = await WA.webArtist(empty ? empty.name : group ? full : name, { ...(empty && !empty.noPicture ? { picture: empty.picture, fans: empty.fans } : {}), titles: hint.titles, sc: hint.sc, yt: hint.yt });
  if (!w.top.length && !w.more.length) throw new Error(`Не нашёл песен «${name}» ни в каталоге, ни на YouTube и SoundCloud`);
  return { ...w, top: remember(w.top), more: remember(w.more) };
});

// Все песни исполнителя: треки всех альбомов, синглов и EP → «папки» (песня + её версии), повторы убраны
const TYPE_ORDER = { album: 0, ep: 1, single: 2, compile: 3 };
async function artistAll(id) {
  id = +id;
  const topP = DZ.artistTop(id, 50).catch(() => []); // популярные — параллельно с альбомами
  const meP = DZ.artist(id).catch(() => null);
  const albums = (await DZ.artistAlbums(id)).sort((a, b) => (TYPE_ORDER[a.type] ?? 2) - (TYPE_ORDER[b.type] ?? 2) || a.date.localeCompare(b.date));
  const per = new Array(albums.length);
  let done = 0, next = 0;
  const work = async () => {
    for (let i; (i = next++) < albums.length;) {
      const r = await DZ.album(albums[i].id).catch(() => null);
      // чей релиз и сколько в нём песен: совместный сингл («Jealous» у 9mice с ним) — его песня, а чужой сборник — нет
      const mine = !!(r && r.album.artist && r.album.artist.id === id), n = r ? r.tracks.length : 0;
      per[i] = r ? r.tracks.map(t => ({ ...t, albumId: albums[i].id, year: albums[i].year, date: albums[i].date, kind: albums[i].type, mine, n })) : [];
      done++;
      send('artist:progress', { id, done, total: albums.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, albums.length) }, work));
  // Его песни: свои; совместные с его синглов и EP (главный там — другой: «Malo 2.0» у Егора Крида); с чужих альбомов —
  // только те, что в его популярных. Чужие песни со сборников — нет
  const top = await topP;
  const topKey = new Set(top.map(t => VER.parse(t.title).key));
  const his = t => !t.dzArtist || t.dzArtist === id || (t.kind !== 'compile' && (t.mine || t.n <= 4 || topKey.has(VER.parse(t.title).key)));
  const tracks = [...new Map(per.flat().filter(his).map(t => [t.id, t])).values()];
  // Популярные, что вышли на чужих релизах («ДИНАСТИЯ» — на альбоме VILLIAN): дата — с того релиза
  const have = new Set(tracks.map(t => VER.parse(t.title).key));
  const extra = top.filter(t => t.dzAlbum && !have.has(VER.parse(t.title).key)).slice(0, 20);
  for (let k = 0; k < extra.length; k += 8) {
    await Promise.all(extra.slice(k, k + 8).map(async t => {
      const r = await DZ.album(t.dzAlbum).catch(() => null);
      if (r) tracks.push({ ...t, albumId: t.dzAlbum, year: r.album.year, date: r.album.date, kind: r.album.type });
    }));
  }
  // у треков альбома каталог пишет только главного; полный состав («madk1d, VILLIAN») — из популярных, если песня там есть,
  // а в совместную с его релиза («Malo 2.0 — Егор Крид») дописываем его самого
  const me = await meP, has = (s, n) => VER.splitArtists(s).some(p => DZ.normName(p.name) === DZ.normName(n));
  const fullBy = new Map(top.filter(t => VER.splitArtists(t.artist).length > 1).map(t => [VER.parse(t.title).key, t.artist]));
  for (const t of tracks) {
    const full = fullBy.get(VER.parse(t.title).key);
    if (full && DZ.normName(VER.firstArtist(full)) === DZ.normName(VER.firstArtist(t.artist)) && VER.splitArtists(full).length > VER.splitArtists(t.artist).length) t.artist = full;
  }
  for (const t of tracks) {
    t.collab = !!(t.dzArtist && t.dzArtist !== id); delete t.mine; delete t.n;
    if (t.collab && me && me.name && t.artist && !has(t.artist, me.name)) t.artist = `${t.artist}, ${me.name}`;
  }
  const groups = VER.group(tracks, { sameArtist: true }).map(g => {
    // дата — самая ранняя из всех изданий, и повторов той же записи тоже («цена»: сингл в январе, альбом в марте)
    const all = [g.main, ...g.versions.map(v => v.t), ...g.same];
    return {
      main: g.main.id, label: g.mainLabel, base: g.base,
      versions: g.versions.map(v => ({ id: v.t.id, label: v.label })), same: g.same.length,
      rank: Math.max(...all.map(t => t.rank || 0)), album: g.main.album || '', albumId: g.main.albumId, collab: [g.main, ...g.same].every(t => t.collab),
      // дата выхода — самая ранняя из всех изданий песни (сингл, потом альбом); тип — откуда песня впервые
      date: all.map(t => t.date || '').filter(Boolean).sort()[0] || '', kind: (all.filter(t => t.date).sort((a, b) => a.date.localeCompare(b.date))[0] || g.main).kind || '',
    };
  }).map(x => ({ ...x, year: (x.date || '').slice(0, 4) }));
  return { tracks: remember(tracks), groups, albums: albums.length };
}
const allBusy = new Map(); // одна и та же страница открыта дважды — не собираем дважды
ipcMain.handle('artist:all', (_e, id) => {
  if (!allBusy.has(+id)) allBusy.set(+id, artistAll(id).finally(() => allBusy.delete(+id)));
  return allBusy.get(+id);
});
// Цифры исполнителя (подписчики на площадках, слушатели за месяц) и прослушивания его песен (lib/artstats.js);
// прослушивания приходят и по одной — событием artist:plays, чтобы список заполнялся по ходу
ipcMain.handle('artist:stats', (_e, q) => AS.stats(q || {}));
ipcMain.handle('artist:plays', (_e, list) => AS.plays(list, (k, v) => send('artist:plays', { k, ...v })));
ipcMain.handle('album:get', async (_e, id) => { const r = await DZ.album(id); return { album: r.album, tracks: remember(r.tracks) }; });

// «Похожие на X»: по нескольку лучших треков похожих исполнителей вперемешку, и немного самого X
ipcMain.handle('artist:mix', async (_e, id) => {
  const a = await DZ.artist(id);
  const rel = realArtists(await DZ.related(id, 14).catch(() => []), '').slice(0, 12);
  const lists = await Promise.all([DZ.artistTop(id, 4).catch(() => []), ...rel.map(r => DZ.artistTop(r.id, 5).catch(() => []))]);
  const out = [];
  for (let k = 0; k < 5; k++) for (const l of lists) if (l[k]) out.push(l[k]);
  if (!out.length) throw new Error('Похожих исполнителей не нашлось');
  return { name: `Похожие на ${a.name}`, kind: 'similar', tracks: remember(out), cover: a.picture };
});

Object.assign(module.exports, { byLyrics, searchLocalLyrics, lyricsChanged, artistAll });
