// Поиск песни по словам из текста: полнотекстовый поиск Genius (без ключа).
// Отдаёт исполнителя, название, обложку и кусочек текста, где нашлись слова (с пометкой совпавших мест).
'use strict';
const UA = { 'User-Agent': 'Linkbox (music player)' };
// Чем ходить в сеть: в программе — сетью Electron (net.fetch, её задаёт main/search.js), в проверках — обычный fetch
let http = (...a) => fetch(...a);
const useFetch = fn => { http = fn; };

// «Кипелов (Kipelov)», «Я свободен (I’m Free)» → «Кипелов», «Я свободен»: у Genius к нелатинским названиям
// в скобках дописан латинский перевод или транслит. Латинские названия («Radioactive (Remix)») не трогаем
function clean(s) {
  s = String(s || '').replace(/\u200b/g, '').trim();
  const m = s.match(/^(.*?\S)\s*\(([^()]*)\)\s*$/);
  if (m && /[^\u0000-\u024f\s\d\p{P}\p{S}]/u.test(m[1]) && !/[^\u0000-\u024f\s\d\p{P}\p{S}]/u.test(m[2])) return m[1].trim();
  return s;
}

// Не песни: страницы самого Genius (переводы, транслит, календари релизов), «-annotated» (статьи, списки номинантов),
// треклисты сборников и миксов — в них просто перечислены чужие названия
const JUNK_ARTIST = /^genius\b/i;
const JUNK_TITLE = /\b(track\s?list|tracklist|release calendar|nominees|setlist|discography)\b|\((русский перевод|english translation|traducci[oó]n|tradu[cç][aã]o|übersetzung|traduction|romanized|türkçe çeviri)[^()]*\)/i;
const isJunk = r => JUNK_ARTIST.test((r.primary_artist && r.primary_artist.name) || r.artist_names || '')
  || /-annotated$/.test(r.url || '') || JUNK_TITLE.test(r.title || '');

function parse(d) {
  const sections = (d && d.response && d.response.sections) || [];
  const sec = sections.find(s => s.type === 'lyric') || sections[0];
  return ((sec && sec.hits) || []).filter(h => h && h.result && h.result.title && !isJunk(h.result)).map(h => {
    const r = h.result, hl = (h.highlights || [])[0] || {};
    const art = (r.primary_artist && r.primary_artist.name) || r.primary_artist_names || r.artist_names || '';
    return {
      gid: r.id, title: clean(r.title), artist: clean(art), artists: clean(r.artist_names || art),
      thumb: r.song_art_image_url || r.song_art_image_thumbnail_url || r.header_image_thumbnail_url || '',
      year: (r.release_date_components && r.release_date_components.year) || '',
      views: (r.stats && r.stats.pageviews) || 0, instrumental: !!r.instrumental, url: r.url || '',
      snippet: String(hl.value || ''), ranges: (hl.ranges || []).filter(x => x && x.end > x.start).map(x => [x.start, x.end]),
    };
  });
}

async function searchLyrics(text, { limit = 10 } = {}) {
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!q) return [];
  let r;
  // Берём с запасом: часть ответа — не песни (см. isJunk)
  try { r = await http(`https://genius.com/api/search/lyric?per_page=${Math.min(20, limit * 2)}&q=${encodeURIComponent(q)}`, { headers: UA, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw e.name === 'TimeoutError' ? new Error('Genius долго не отвечает') : e; }
  if (!r.ok) throw new Error(`Genius ответил ${r.status}`);
  return parse(await r.json()).slice(0, limit);
}

// ── Текст песни со страницы Genius (когда на lrclib его нет): обычный текст, без времени строк ──
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m);
// Содержимое всех <div …marker…>…</div> с учётом вложенных div
function blocks(html, marker) {
  const out = [];
  const open = new RegExp(`<div\\b[^>]*${marker}[^>]*>`, 'g');
  let m;
  while ((m = open.exec(html))) {
    const tag = /<(\/?)div\b[^>]*>/g; tag.lastIndex = m.index + m[0].length;
    let depth = 1, t;
    while (depth && (t = tag.exec(html))) depth += t[1] ? -1 : 1;
    if (!t) break;
    out.push([m.index, m.index + m[0].length, t.index, tag.lastIndex]);
    open.lastIndex = tag.lastIndex;
  }
  return out;
}
function pageLyrics(html) {
  let s = blocks(html, 'data-lyrics-container="true"').map(([, a, b]) => html.slice(a, b)).join('<br/>');
  if (!s) return '';
  for (let i = 0; i < 20; i++) { // шапки «N Contributors», вставки и реклама внутри текста
    const b = blocks(s, 'data-exclude-from-selection="true"')[0];
    if (!b) break;
    s = s.slice(0, b[0]) + s.slice(b[3]);
  }
  const lines = decode(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/​/g, '').split('\n').map(l => l.trim());
  const out = lines.filter(l => !/^\[[^\]]*\]$/.test(l) && !/^(Текст песни|.* Lyrics$)/.test(l) || false);
  return out.join('\n').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
}
// ok(x) — та ли песня: x = { title, artist } (сверку делает lib/lyrics.js)
async function lyricsFor({ artists = [], titles = [] }, ok) {
  const q = `${artists[0] || ''} ${titles[0] || ''}`.replace(/\s+/g, ' ').trim();
  if (!q) return null;
  let r;
  try { r = await http(`https://genius.com/api/search/song?per_page=5&q=${encodeURIComponent(q)}`, { headers: UA, signal: AbortSignal.timeout(12000) }); } catch { return null; }
  if (!r.ok) return null;
  const d = await r.json().catch(() => null);
  const hits = ((d && d.response && d.response.sections && d.response.sections[0] && d.response.sections[0].hits) || []).map(h => h.result)
    .filter(x => x && x.url && !isJunk(x) && !x.instrumental && (!x.lyrics_state || x.lyrics_state === 'complete'));
  const hit = hits.find(x => ok({ title: clean(x.title), artist: x.artist_names || (x.primary_artist && x.primary_artist.name) || '' }));
  if (!hit) return null;
  let p;
  try { p = await http(hit.url, { headers: UA, signal: AbortSignal.timeout(15000) }); } catch { return null; }
  if (!p.ok) return null;
  const plain = pageLyrics(await p.text());
  return plain.split('\n').filter(Boolean).length >= 3 ? { plain, title: clean(hit.title), artist: (hit.primary_artist && hit.primary_artist.name) || '', url: hit.url } : null;
}

module.exports = { searchLyrics, lyricsFor, pageLyrics, parse, clean, isJunk, useFetch };
