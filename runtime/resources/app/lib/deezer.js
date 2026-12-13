// Каталог музыки Deezer (открытый API, без ключа и входа): поиск песен и исполнителей, страница исполнителя,
// альбомы, похожие исполнители. Звук Deezer не отдаёт (только 30 с) — такие треки играют с YouTube по
// «исполнитель — название» (поле search, как у треков из Spotify и Shazam; см. resolve.ensureUrl).
'use strict';
const crypto = require('crypto');

const API = 'https://api.deezer.com';
const idOf = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// Deezer пускает не больше 50 запросов за 5 секунд — держим запас: 40, и не больше 4 одновременно
const recent = [];
let active = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function slot() {
  for (;;) {
    const now = Date.now();
    while (recent.length && now - recent[0] > 5000) recent.shift();
    if (recent.length < 40 && active < 8) { recent.push(now); active++; return; }
    await sleep(recent.length >= 40 ? 5000 - (now - recent[0]) + 20 : 60);
  }
}

// Ответы помним 30 минут (страница исполнителя открывается снова и снова)
const cache = new Map();
const TTL = 30 * 60e3;
// signal — отмена (подсказки при наборе: набрали дальше — прошлый запрос не нужен); отменённый не повторяем
async function get(pathAndQuery, { fresh = false, signal = null } = {}) {
  const url = API + pathAndQuery;
  const c = cache.get(url);
  if (!fresh && c && Date.now() - c.at < TTL) return c.data;
  for (let attempt = 0; ; attempt++) {
    if (signal && signal.aborted) throw signal.reason || new Error('Отменено');
    await slot();
    let d;
    try {
      // ответ обычно за полсекунды; повисшее соединение (бывает у провайдеров) не ждём — сразу новое
      const limit = AbortSignal.timeout([3500, 3500, 7000][attempt] || 15000);
      const r = await fetch(url, { headers: { 'User-Agent': 'Linkbox (music player)' }, signal: signal ? AbortSignal.any([signal, limit]) : limit });
      if (!r.ok) throw new Error(`Deezer ответил ${r.status}`);
      d = await r.json();
    } catch (e) {
      if (signal && signal.aborted) throw e;
      if (attempt < 3 && !/ответил 4/.test(e.message)) { await sleep(300 * (attempt + 1)); continue; }
      throw e.name === 'TimeoutError' ? new Error('Каталог Deezer долго не отвечает — проверьте интернет') : e;
    } finally { active--; }
    if (d && d.error) {
      if (d.error.code === 4 && attempt < 3) { await sleep(2500); continue; } // «слишком много запросов»
      if (d.error.code === 800) d = { data: [], total: 0, none: true };        // «нет данных»
      else throw new Error(`Deezer: ${d.error.message || d.error.type || 'ошибка'}`);
    }
    cache.set(url, { at: Date.now(), data: d });
    if (cache.size > 600) for (const k of cache.keys()) { cache.delete(k); if (cache.size <= 450) break; }
    return d;
  }
}
const q = s => encodeURIComponent(String(s || '').trim());

// ── Превращаем ответы Deezer в треки и исполнителей Linkbox ──
function track(x, album) {
  const al = x.album || album || {};
  const artist = (x.artist && x.artist.name) || (album && album.artist && album.artist.name) || '';
  // совместная песня: все исполнители, главный первым («villian, madk1d»); искать на YouTube — по главному
  const others = [...new Set((x.contributors || []).map(c => c && c.name).filter(n => n && normName(n) !== normName(artist)))];
  return {
    id: idOf('dz:' + x.id), title: x.title || x.title_short || '', artist: [artist, ...others].filter(Boolean).join(', '), album: al.title || '',
    duration: x.duration || 0, thumb: al.cover_big || al.cover_medium || al.cover_xl || '',
    url: '', search: `${artist} - ${x.title || x.title_short || ''}`, source: 'Deezer', dz: x.id, dzAlbum: al.id || 0,
    dzArtist: (x.artist && x.artist.id) || (album && album.artist && album.artist.id) || 0,
    rank: x.rank || 0, explicit: !!x.explicit_lyrics, added: Date.now(),
  };
}
const artistOf = a => ({
  id: a.id, name: a.name || '', picture: a.picture_big || a.picture_medium || a.picture_xl || '',
  fans: a.nb_fan || 0, albums: a.nb_album || 0,
  // у «пустых» исполнителей картинка — заглушка: …/artist//500x500-000000-80-0-0.jpg
  noPicture: !a.picture_md5 && /\/artist\/\//.test(a.picture_big || a.picture_medium || ''),
});
const albumOf = a => ({
  id: a.id, title: a.title || '', cover: a.cover_big || a.cover_medium || a.cover_xl || '',
  type: a.record_type || a.type || 'album', date: a.release_date || '', year: (a.release_date || '').slice(0, 4),
  explicit: !!a.explicit_lyrics, tracks: a.nb_tracks || 0,
});

// ── Поиск ──
async function searchTracks(text, limit = 25, { signal = null } = {}) {
  const d = await get(`/search?q=${q(text)}&limit=${limit}`, { signal });
  return (d.data || []).filter(x => x && x.readable !== false && x.title).map(x => track(x));
}
// Популярное сейчас (чарт Deezer) — для тех, у кого библиотека ещё пустая
async function chart(limit = 30) {
  const d = await get(`/chart/0/tracks?limit=${limit}`);
  return (d.data || []).filter(x => x && x.readable !== false && x.title).map(x => track(x));
}
async function searchArtists(text, limit = 8, { signal = null } = {}) {
  const d = await get(`/search/artist?q=${q(text)}&limit=${limit}`, { signal });
  return (d.data || []).filter(a => a && a.name).map(artistOf);
}
// Точный трек по «исполнитель + название» (для находок по словам: длительность, альбом, обложка).
// Совпасть должны исполнитель и название без пометок версии; обычная версия лучше ремиксов и «live»
async function findTrack(artist, title) {
  const VER = require('../src/versions');
  const want = VER.parse(title), a = normName(VER.firstArtist(artist));
  const list = await searchTracks(`${artist} ${want.base}`, 10);
  const ok = list.filter(t => VER.parse(t.title).key === want.key && (normName(t.artist).includes(a) || a.includes(normName(t.artist))));
  return ok.find(t => VER.parse(t.title).label === want.label) || (want.label ? null : ok[0]) || null;
}

// Исполнитель по имени: точное совпадение имени (из нескольких — самый известный), иначе первый найденный
const normName = s => String(s || '').toLowerCase().replace(/ё/g, 'е').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '');
// Только тот же исполнитель (имя совпадает, можно с опечаткой в букву): первый попавшийся из поиска
// («yvng shoot» → «Young Shooter») — чужой человек. Не нашёлся — профиль соберёт lib/webartist.js
async function artistByName(name) { return (await artistsByName(name))[0] || null; }
// Все с таким именем: сначала точные (известные выше), потом с опечаткой в букву. Тёзки бывают:
// «Norman», «api» в каталоге — совсем не те, что у человека в библиотеке; кого выбрать — решает artist:get
async function artistsByName(name, max = 4) {
  const list = await searchArtists(name, 15);
  const n = normName(name);
  const same = list.filter(a => normName(a.name) === n).sort((a, b) => b.fans - a.fans);
  const { near } = require('./webartist');
  const close = list.filter(a => normName(a.name) !== n && near(a.name, name)).sort((a, b) => b.fans - a.fans);
  return [...same, ...close].slice(0, max);
}

// Полные сведения о треке: дата выхода (release_date «2019-03-08») есть только здесь, в поиске её нет
async function trackInfo(id) {
  const x = await get(`/track/${+id}`);
  if (!x || x.none || !x.id) return null;
  return { ...track(x), date: x.release_date || '', year: (x.release_date || '').slice(0, 4) };
}

// ── Страница исполнителя ──
async function artist(id) { const a = await get(`/artist/${+id}`); if (!a || a.none || !a.id) throw new Error('Исполнитель не найден'); return artistOf(a); }
async function artistTop(id, limit = 50) { const d = await get(`/artist/${+id}/top?limit=${limit}`); return (d.data || []).map(x => track(x)); }
async function related(id, limit = 16) { const d = await get(`/artist/${+id}/related?limit=${limit}`); return (d.data || []).map(artistOf); }
// Все альбомы, синглы и EP (постранично: у некоторых исполнителей их сотни)
async function artistAlbums(id) {
  const out = [];
  let next = `/artist/${+id}/albums?limit=100`;
  for (let page = 0; next && page < 6; page++) {
    const d = await get(next);
    out.push(...(d.data || []).map(albumOf));
    next = d.next ? d.next.replace(API, '') : null;
  }
  // один и тот же альбом бывает дважды (обычный и explicit) — оставляем explicit (он и есть оригинал)
  const seen = new Map();
  for (const a of out) {
    const k = normName(a.title) + '|' + a.type;
    const was = seen.get(k);
    if (!was || (a.explicit && !was.explicit)) seen.set(k, a);
  }
  return out.filter(a => seen.get(normName(a.title) + '|' + a.type) === a);
}
// Последние релизы исполнителя («Вышло новое», lib/releases.js): первая страница, самые новые — первыми, без кэша.
// В списке Deezer есть и чужие альбомы, где он только гость, — у свежих (за recentDays) узнаём главного исполнителя
async function latestAlbums(id, { limit = 50, recentDays = 45 } = {}) {
  const d = await get(`/artist/${+id}/albums?limit=${limit}`, { fresh: true });
  const list = (d.data || []).map(albumOf).filter(a => a.id && a.date).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const from = new Date(Date.now() - recentDays * 864e5).toISOString().slice(0, 10);
  for (const a of list) {
    if (a.date < from) break;
    try { const x = await get(`/album/${+a.id}`); if (x && x.artist) { a.artist = x.artist.name || ''; a.artistId = x.artist.id || 0; } } catch { }
  }
  return list;
}
async function album(id) {
  const a = await get(`/album/${+id}`);
  if (!a || a.none || !a.id) throw new Error('Альбом не найден');
  const info = { ...albumOf(a), artist: a.artist ? { id: a.artist.id, name: a.artist.name } : null, label: a.label || '', duration: a.duration || 0, fans: a.fans || 0 };
  let list = (a.tracks && a.tracks.data) || [];
  if (a.nb_tracks > list.length) { const d = await get(`/album/${+id}/tracks?limit=500`); list = d.data || list; }
  return { album: info, tracks: list.filter(x => x && x.title).map(x => track(x, a)) };
}

module.exports = { searchTracks, chart, searchArtists, findTrack, trackInfo, artistByName, artistsByName, artist, artistTop, related, artistAlbums, latestAlbums, album, track, artistOf, albumOf, normName, _cache: cache };
