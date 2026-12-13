// Дозаполнение треков через официальный oEmbed сайтов (то, чем сайты показывают карточку трека):
//   SoundCloud — название, исполнитель, обложка (если её нет — аватарка автора), аватарка профиля;
//   Spotify — обложка (в архиве данных Spotify и в некоторых списках обложек нет).
// Быстро (~0,5 с на трек, по 8 параллельно), без входа и без ключей.
'use strict';
const { splitTitle } = require('./resolve');

async function oembed(base, url) {
  try {
    const r = await fetch(`${base}?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Linkbox/0.1' } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// SoundCloud: «Warm by Joey Pecoraro» → название «Warm», автор «Joey Pecoraro»; «Артист - Песня» разбираем как у YouTube
async function soundcloud(url) {
  const d = await oembed('https://soundcloud.com/oembed', url);
  if (!d) return null;
  const author = d.author_name || '';
  let title = d.title || '';
  if (author && title.endsWith(` by ${author}`)) title = title.slice(0, -(author.length + 4));
  const g = splitTitle(title, author);
  return { title: g.title || title, artist: g.artist || author, thumb: d.thumbnail_url || '' };
}
// Аватарка профиля или обложка плейлиста SoundCloud
async function soundcloudImage(url) { const d = await oembed('https://soundcloud.com/oembed', url); return (d && d.thumbnail_url) || ''; }

async function spotifyCover(uri) {
  const m = String(uri || '').match(/spotify:track:(\w+)/);
  if (!m) return '';
  const d = await oembed('https://open.spotify.com/oembed', `https://open.spotify.com/track/${m[1]}`);
  return (d && d.thumbnail_url) || '';
}
async function spotify(uri) { const thumb = await spotifyCover(uri); return thumb ? { thumb } : null; }

// Обложка «не своя»: нет её, заглушка SoundCloud (у автора нет картинки), у трека Spotify — картинка плейлиста
// (мозаика mosaic.scdn.co или своя обложка плейлиста; обложка альбома у Spotify — …ab67616d…). Раньше при
// добавлении плейлиста Spotify по ссылке всем трекам ставилась его мозаика — такие чиним
const PLACEHOLDER = /mosaic\.scdn\.co|fb_placeholder|default_avatar|placeholder\.png/i;
const badThumb = t => !t.thumb || PLACEHOLDER.test(t.thumb) || (t.source === 'Spotify' && /scdn\.co|spotifycdn\.com/.test(t.thumb) && !/ab67616d/.test(t.thumb));
const COVER_V = 1; // поднять, чтобы ещё раз поискать обложки у тех, у кого не нашлось
const coverNeeds = t => !t.parent && t.coverTry !== COVER_V && badThumb(t) && !!(t.spotify || t.url || t.alt || (t.artist && t.title));

const needs = t => coverNeeds(t) || (!t.metaDone && ((/soundcloud/i.test(t.source || '') && t.url && (!t.artist || !t.thumb))
  || (t.source === 'Spotify' && t.spotify && !t.thumb)));

const ytId = u => (String(u || '').match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/) || [])[1];
// Своей обложки нет ни у сайта, ни у Spotify — обложка альбома из каталога Deezer, потом кадр с YouTube
async function coverElsewhere(t) {
  if (t.artist && t.title) {
    try { const d = await require('./deezer').findTrack(t.artist, t.title); if (d && d.thumb) return d.thumb; } catch { }
  }
  const y = ytId(t.alt) || ytId(t.url);
  return y ? `https://i.ytimg.com/vi/${y}/mqdefault.jpg` : '';
}

// tracks — объекты треков; apply(id, patch) сохраняет; onBatch(список патчей) — сообщить интерфейсу
// gap — пауза между запросами (мс), чтобы не торопить сайт
async function fill(tracks, apply, onBatch, conc = 8, gap = 0) {
  const queue = tracks.filter(needs);
  conc = conc || 8;
  let batch = [];
  const flush = () => { if (batch.length) { onBatch(batch); batch = []; } };
  await Promise.all(Array.from({ length: Math.min(conc, queue.length) }, async () => {
    for (let t; (t = queue.shift());) {
      const sc = /soundcloud/i.test(t.source || '') && t.url;
      // SoundCloud второй раз не спрашиваем (он не любит частые запросы) — только если ещё ни разу не спрашивали
      const info = t.source === 'Spotify' && t.spotify ? await spotify(t.spotify) : sc && !t.metaDone ? await soundcloud(t.url) : null;
      const patch = { metaDone: true };
      if (info) {
        if (info.thumb && badThumb(t) && !PLACEHOLDER.test(info.thumb)) patch.thumb = info.thumb;
        if (info.artist && !t.artist) { patch.artist = info.artist; patch.title = info.title; }
      }
      if (coverNeeds({ ...t, ...patch })) {
        const c = await coverElsewhere({ ...t, ...patch });
        if (c) patch.thumb = c;
        patch.coverTry = COVER_V;
      }
      apply(t.id, patch);
      batch.push({ id: t.id, ...patch });
      if (batch.length >= 20) flush();
      if (gap && queue.length) await new Promise(r => setTimeout(r, gap));
    }
  }));
  flush();
  return tracks.length;
}

module.exports = { fill, needs, badThumb, soundcloudImage, spotifyCover };
