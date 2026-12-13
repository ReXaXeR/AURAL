// Похожие треки: радио YouTube Music (RDAMVM<id>) + по желанию Last.fm (track.getSimilar, нужен ключ).
'use strict';
const R = require('./resolve');

// Ключ для сравнения треков: «artist title» без скобок, регистра и знаков
function trackKey(t) {
  return `${t.artist || ''} ${t.title || ''}`.toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft)\.?\b.*$/i, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const ytIdOf = url => (String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/) || [])[1] || null;

// Не музыка или не один трек: сборники, часовые миксы, «топ-50»…
const JUNK = /(full album|полный альбом|\b\d+\s*(hours?|hrs?|час)|hour mix|megamix|non.?stop|compilation|сборник|playlist|плейлист|top \d+|лучшие песни|best songs|mix 20\d\d)/i;

// avoid — id ролика или список id, которые не подходят (например, уже пробованные замены с 18+)
async function searchYtId(q, avoid) {
  const skip = new Set([].concat(avoid || []).filter(Boolean));
  const d = JSON.parse(await R.run(['-J', '--flat-playlist', `ytsearch${skip.size > 1 ? 8 : 3}:${q}`]));
  const e = (d.entries || []).find(x => x && x.id && !skip.has(x.id));
  if (!e) throw new Error(`Не нашёл «${q}» на YouTube`);
  return e.id;
}

// Радио для трека. Если его ролик недоступен (блокировка в регионе и т.п.) — ищем этот же трек другим роликом
async function radioFor(t, n, onYtId) {
  const q = t.search || `${t.artist || ''} ${t.title || ''}`.trim();
  const first = t.ytId || ytIdOf(t.url);
  if (first) {
    try { return await radio(first, n); } catch (e) { if (!q) throw e; }
  }
  if (!q) throw new Error('Не знаю, что искать');
  const id = await searchYtId(q, first);
  const r = await radio(id, n);
  if (onYtId) onYtId(id);
  return r;
}

async function radio(videoId, n = 40) {
  const url = `https://www.youtube.com/watch?v=${videoId}&list=RDAMVM${videoId}`;
  const d = JSON.parse(await R.run(['-J', '--flat-playlist', '--playlist-items', `1:${n}`, url]));
  return (d.entries || [])
    .filter(e => e && e.id && e.id !== videoId && !JUNK.test(e.title || '') && (!e.duration || (e.duration >= 60 && e.duration <= 900)))
    .map(e => R.trackFromInfo({ ...e, webpage_url: `https://www.youtube.com/watch?v=${e.id}`, extractor_key: 'Youtube', thumbnail: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` }, { from: 'radio' }));
}

const LFM_BLANK = /2a96cbd8b46e442fc41c2b86b821562f/;
async function lastfm(key, t, n = 30) {
  if (!key || !t.artist) return [];
  const q = new URLSearchParams({ method: 'track.getsimilar', artist: t.artist.split(/\s*(?:,|&| x | feat\.?)\s*/i)[0], track: t.title.replace(/\s*[\[(].*?[\])]/g, ''), api_key: key, format: 'json', limit: String(n), autocorrect: '1' });
  const r = await fetch(`https://ws.audioscrobbler.com/2.0/?${q}`, { signal: AbortSignal.timeout(15000) });
  const d = await r.json();
  if (d.error) throw new Error(`Last.fm: ${d.message}`);
  return ((d.similartracks || {}).track || []).map(x => {
    const img = (x.image || []).map(i => i['#text']).filter(u => u && !LFM_BLANK.test(u)).pop() || '';
    const artist = x.artist && x.artist.name || '';
    return {
      id: R.idOf(`lfm:${artist}|${x.name}`), title: x.name, artist, album: '', duration: +x.duration || 0, thumb: img,
      url: '', search: `${artist} - ${x.name}`, source: 'Last.fm', added: Date.now(), from: 'lastfm',
    };
  });
}

const cache = new Map(); // ключ трека → { at, tracks }
const TTL = 6 * 3600e3;
const CACHE_MAX = 128;
const CACHE_TRIM = 96;

// Похожие на трек t. onYtId — сохранить найденный id YouTube, чтобы не искать снова
async function similar(t, { lastfmKey = '', n = 40, onYtId, fresh = false } = {}) {
  const ck = trackKey(t) || t.id;
  const c = cache.get(ck);
  if (c && !fresh && Date.now() - c.at < TTL) {
    cache.delete(ck);
    cache.set(ck, c);
    return c.tracks;
  }
  cache.delete(ck);
  const [yt, lf] = await Promise.allSettled([
    radioFor(t, n, onYtId),
    lastfm(lastfmKey, t),
  ]);
  if (yt.status === 'rejected' && (lf.status === 'rejected' || !lf.value.length)) throw yt.reason;
  const a = yt.status === 'fulfilled' ? yt.value : [], b = lf.status === 'fulfilled' ? lf.value : [];
  // Перемешиваем источники через один и убираем повторы и сам исходный трек
  const seen = new Set([ck]), out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    for (const x of [a[i], b[i]]) {
      if (!x) continue;
      const k = trackKey(x);
      if (!k || seen.has(k)) continue;
      seen.add(k); x.k = k; out.push(x);
    }
  }
  cache.set(ck, { at: Date.now(), tracks: out });
  if (cache.size > CACHE_MAX) {
    for (const key of cache.keys()) {
      if (cache.size <= CACHE_TRIM) break;
      cache.delete(key);
    }
  }
  return out;
}

module.exports = { similar, trackKey, ytIdOf, searchYtId };
