// Файл плейлиста для друга (.linkbox — обычный JSON): что в него записать и как безопасно прочитать чужой файл.
// Звук в файле не передаётся — только ссылки и названия. Окно и диалоги — main/share.js.
'use strict';
const R = require('./resolve');
const VER = require('../src/versions');
const { isWebUrl } = require('./util');

const MAX = 5000;
function safeName(s) {
  const name = (typeof s === 'string' ? s : '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '') || 'Плейлист';
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name) ? `_${name}` : name;
}
const str = (v, n = 500) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

// Трек → запись. Версия с эффектами (parent) — как исходный трек; свой файл без ссылки — по названию (у друга найдётся на YouTube)
function entry(t, tracks = {}) {
  const src = (t.parent && tracks[t.parent]) || t;
  const url = isWebUrl(src.url) ? src.url : '';
  const e = { title: src.title || '', artist: src.artist || '', album: src.album || '', duration: src.duration || 0 };
  if (url) e.url = url;
  if (isWebUrl(src.alt)) e.alt = src.alt;
  if (!url) e.search = src.search || (src.artist ? `${src.artist} - ${src.title}` : src.title);
  if (isWebUrl(src.thumb)) e.thumb = src.thumb;
  if (src.source && src.source !== 'Linkbox') e.source = src.source;
  if (src.verLabel) e.ver = src.verLabel;
  return e;
}
function pack({ name, ids, cover }, tracks) {
  return { linkbox: 'playlist', v: 1, name: name || 'Плейлист', created: new Date().toISOString(), cover: isWebUrl(cover) ? cover : '',
    tracks: ids.map(id => tracks[id]).filter(t => t && typeof t === 'object').map(t => entry(t, tracks))
      .filter(t => t.url || (typeof t.search === 'string' && t.search.trim())) };
}

// Разобрать чужой файл: только понятные поля, только веб-ссылки, разумные длины
function parse(text) {
  let d;
  try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw new Error('Это не плейлист Linkbox (файл повреждён или другого формата)'); }
  if (!d || d.linkbox !== 'playlist' || !Array.isArray(d.tracks)) throw new Error('Это не плейлист Linkbox');
  const tracks = [];
  for (const x of d.tracks.slice(0, MAX)) {
    if (!x || typeof x !== 'object') continue;
    const title = str(x.title, 300), artist = str(x.artist, 300);
    const url = isWebUrl(x.url) ? str(x.url, 2000) : '';
    const search = url ? '' : (str(x.search, 600) || (artist ? `${artist} - ${title}` : title));
    if (!title && !url && !search) continue;
    const dur = Math.max(0, Math.min(86400, Math.round(+x.duration || 0)));
    tracks.push({
      id: url ? R.idOf(url) : R.idOf(`share:${VER.norm(artist)}|${VER.norm(title || search)}`),
      title: title || 'Без названия', artist, album: str(x.album, 300), duration: dur,
      thumb: isWebUrl(x.thumb) ? str(x.thumb, 2000) : '', url, ...(search ? { search } : {}),
      ...(isWebUrl(x.alt) ? { alt: str(x.alt, 2000), altReason: 'manual' } : {}),
      source: str(x.source, 40) || (url ? 'Web' : 'Плейлист друга'), added: Date.now(),
      ...(str(x.ver, 60) ? { verLabel: str(x.ver, 60) } : {}),
    });
  }
  if (!tracks.length) throw new Error('В плейлисте нет треков');
  return { name: str(d.name, 120) || 'Плейлист друга', cover: isWebUrl(d.cover) ? str(d.cover, 2000) : '', tracks };
}

// Что из файла уже есть в библиотеке: тот же адрес (id) или та же песня (исполнитель + название + версия, длительность ±4 с)
function matchExisting(list, { tracks, order }) {
  const byKey = new Map();
  for (const id of order) { const t = tracks[id]; if (t && !t.parent) { const k = VER.versionKey(t); if (!byKey.has(k)) byKey.set(k, t); } }
  return list.map(t => {
    if (tracks[t.id]) return { t: tracks[t.id], had: true };
    const m = byKey.get(VER.versionKey(t));
    if (m && (!m.duration || !t.duration || Math.abs(m.duration - t.duration) <= 4)) return { t: m, had: true };
    return { t, had: false };
  });
}

module.exports = { MAX, safeName, entry, pack, parse, matchExisting };
