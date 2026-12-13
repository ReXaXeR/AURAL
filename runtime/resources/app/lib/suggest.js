// Подсказки при наборе в поиске (main/search.js → окно, src/app/search.js): песни и исполнители из каталога и
// продолжения запроса из подсказок YouTube. Быстро и без лишних запросов:
//  • ответы помним (LRU, 200 запросов, 10 минут): стёрли букву или набрали снова — ответ сразу, без сети;
//  • новый набор отменяет прошлый запрос (AbortController) — сеть не занята устаревшим;
//  • по исходному пусто — пробуем другую раскладку и транслит (src/typo.js): «ьфвл1в» → «madk1d».
'use strict';
const TYPO = require('../src/typo');

const YT_SUGGEST = 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=ru&q=';
// Ответ подсказок YouTube: ["запрос", ["продолжение 1", …], …]. Другой формат — молча без продолжений
function parseCompletions(d, q) {
  if (!Array.isArray(d) || !Array.isArray(d[1])) return [];
  const seen = new Set([String(q || '').trim().toLowerCase()]), out = [];
  for (const s of d[1]) {
    if (typeof s !== 'string') continue;
    const v = s.replace(/\s+/g, ' ').trim().slice(0, 120), k = v.toLowerCase();
    if (!v || seen.has(k)) continue;
    seen.add(k); out.push(v);
    if (out.length >= 8) break;
  }
  return out;
}
// Подсказки YouTube через данный fetch (в Linkbox — сеть Electron). Не ответили за 2 с или ошибка — пусто
async function youtubeCompletions(fetchFn, q, signal) {
  const sig = AbortSignal.any([signal, AbortSignal.timeout(2000)].filter(Boolean));
  try {
    const r = await fetchFn(YT_SUGGEST + encodeURIComponent(q), { signal: sig, headers: { 'User-Agent': 'Mozilla/5.0 Linkbox' } });
    if (!r.ok) return [];
    return parseCompletions(JSON.parse(await r.text()), q);
  } catch { return []; }
}

// Ответ каталога по делу: хоть одно слово запроса (от 3 букв, нечётко — src/typo.js) есть в названии, исполнителе или имени.
// Каталог ищет «похожее» и на «ghbdtn» отвечает «Ghost-Note», на «мадкид» — «HeyKids»: такой ответ — всё равно что пустой
function relevant(r, q) {
  if (!r.tracks.length && !r.artists.length) return false;
  const ws = String(q || '').split(/\s+/).map(TYPO.fuzzyKey).filter(w => w.length >= 3);
  if (!ws.length) return true;
  const hay = [...r.tracks.map(t => `${t.title} ${t.artist}`), ...r.artists.map(a => a.name)].map(TYPO.fuzzyKey);
  return hay.some(h => ws.some(w => h.includes(w)));
}
// deezer: { tracks(q, signal), artists(q, signal) } → массивы; completions(q, signal) → строки (или null — без них)
function createSuggester({ deezer, completions = null, max = 200, ttl = 10 * 60e3, now = Date.now } = {}) {
  const cache = new Map(); // ключ → { at, value } (порядок Map — от старых к свежим)
  let current = null;      // AbortController последнего запроса в сеть
  const keyOf = q => String(q || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function cached(k) {
    const c = cache.get(k); if (!c) return null;
    if (now() - c.at > ttl) { cache.delete(k); return null; }
    cache.delete(k); cache.set(k, c); // свежий — в конец (LRU)
    return c.value;
  }
  function put(k, value) {
    cache.set(k, { at: now(), value });
    while (cache.size > max) cache.delete(cache.keys().next().value);
  }
  async function catalog(q, signal) {
    const [tracks, artists] = await Promise.all([deezer.tracks(q, signal).catch(e => { if (signal.aborted) throw e; return []; }),
      deezer.artists(q, signal).catch(e => { if (signal.aborted) throw e; return []; })]);
    return { tracks: tracks || [], artists: artists || [] };
  }
  // → { tracks, artists, complete, alt } или { aborted: true }, если пока ждали, набрали дальше
  async function ask(q) {
    const k = keyOf(q);
    if (current) { current.abort(); current = null; } // набрали дальше — прошлый запрос уже не нужен
    if (!k) return { tracks: [], artists: [], complete: [], alt: '' };
    const hit = cached(k); if (hit) return { ...hit, cached: true };
    const ctl = current = new AbortController(), { signal } = ctl;
    try {
      const doneComplete = completions ? completions(q, signal).catch(() => []) : Promise.resolve([]);
      let res = await catalog(q, signal), alt = '';
      if (!relevant(res, q)) { // пусто или не о том — пробуем другую раскладку и транслит; и там не о том — оставляем как было
        for (const v of TYPO.variants(q).slice(0, 2)) {
          const r = await catalog(v, signal);
          if (relevant(r, v)) { res = r; alt = v; break; }
        }
      }
      const complete = await doneComplete;
      if (signal.aborted) return { aborted: true };
      const value = { tracks: res.tracks, artists: res.artists, complete: complete || [], alt };
      put(k, value);
      return value;
    } catch (e) {
      if (signal.aborted) return { aborted: true };
      throw e;
    } finally { if (current === ctl) current = null; }
  }
  return { ask, size: () => cache.size, clear: () => cache.clear() };
}

module.exports = { createSuggester, youtubeCompletions, parseCompletions, relevant, YT_SUGGEST };
