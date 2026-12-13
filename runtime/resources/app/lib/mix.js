'use strict';
// «Микс дня»: 30–50 треков на сегодня — любимое, что давно не звучало, вперемешку с новым, похожим на вашу музыку.
// Здесь только выбор и порядок (без сети, проверяется в tests/unit/mix.test.js); подбор похожих и запись на день —
// main/discover.js (`mix:get`). Знакомая часть в течение дня одна и та же: случайность — от даты.
const DAY = 864e5;
const FAMILIAR = 20, TOTAL = 40, MAX_TOTAL = 50, PER_ARTIST = 2;

// День по местному времени: микс меняется в полночь
function dayKey(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Случайные числа от строки (FNV-1a → mulberry32): в один и тот же день — одинаковые
function rng(seed) {
  let h = 2166136261;
  for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => {
    h = (h + 0x6D2B79F5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Первый исполнитель — «Kai Angel, 9mice» и «Kai Angel feat. X» считаются одним
const artistKey = t => String((t && (t.artist || t.title)) || '').toLowerCase().replace(/ё/g, 'е')
  .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\/)\s*/)[0].trim();
// Можно включить: не версия с эффектами и не недоступный без замены
const playable = t => !!t && !t.parent && (!t.unavail || !!t.alt);

// Знакомое: с лайком или слушали не раз, но не звучало хотя бы 10 дней; если таких мало — условия мягче.
// Чем любимее и чем дольше не звучало — тем вероятнее попасть; одному исполнителю — не больше двух мест
function familiar(data, { n = FAMILIAR, now = Date.now(), seed = dayKey(now) } = {}) {
  const rand = rng('fam:' + seed);
  const all = (data.order || []).map(id => data.tracks[id]).filter(playable);
  const quiet = (t, days) => now - (t.lastPlayed || 0) > days * DAY;
  const tiers = [
    t => (t.liked || (t.plays || 0) >= 2) && quiet(t, 10),
    t => (t.liked || (t.plays || 0) >= 1) && quiet(t, 3),
    t => quiet(t, 1),
    () => true,
  ];
  const score = t => (t.liked ? 3 : 0) + Math.min(t.plays || 0, 20) / 4
    + Math.min((now - (t.lastPlayed || t.libAt || t.added || now)) / DAY, 120) / 30 + rand() * 3;
  const out = [], taken = new Set(), per = new Map();
  for (const ok of tiers) {
    const pool = all.filter(t => !taken.has(t.id) && ok(t)).map(t => [score(t), t]).sort((a, b) => b[0] - a[0]);
    for (const [, t] of pool) {
      if (out.length >= n) break;
      const a = artistKey(t), c = per.get(a) || 0;
      if (c >= PER_ARTIST) continue;
      per.set(a, c + 1); taken.add(t.id); out.push(t.id);
    }
    if (out.length >= n) break;
  }
  return out;
}

// От чего искать новое: пара треков из знакомой части и пара из того, что слушаете сейчас — разные исполнители
function seeds(data, famIds, { k = 4, now = Date.now(), seed = dayKey(now) } = {}) {
  const rand = rng('seeds:' + seed);
  const T = id => data.tracks[id];
  const recent = (data.order || []).map(T).filter(t => playable(t) && t.lastPlayed && now - t.lastPlayed < 14 * DAY)
    .sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 12);
  const fam = famIds.map(T).filter(Boolean);
  const mixed = [];
  const a = shuffle(fam.slice(0, 10), rand), b = shuffle(recent, rand);
  while (a.length || b.length) { if (a.length) mixed.push(a.shift()); if (b.length) mixed.push(b.shift()); }
  const out = [], seen = new Set();
  for (const t of mixed) {
    const ak = artistKey(t);
    if (seen.has(ak)) continue;
    seen.add(ak); out.push(t);
    if (out.length >= k) break;
  }
  return out;
}
function shuffle(arr, rand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Новое: по очереди из списков похожих (каждое «зерно» — поровну), без того, что уже в библиотеке, и без повторов
function fresh(lists, { n, have = new Set(), keyOf }) {
  const pools = lists.map(l => [...l]), out = [], seen = new Set(have);
  while (out.length < n && pools.some(p => p.length)) {
    for (const p of pools) {
      while (p.length) {
        const x = p.shift(), k = keyOf(x);
        if (seen.has(k)) continue;
        seen.add(k); out.push(x); break;
      }
      if (out.length >= n) break;
    }
  }
  return out;
}

// Сколько нового нужно: всего около 40, но не больше 50 и хотя бы 15 нового
const freshCount = famN => Math.max(15, Math.min(MAX_TOTAL - famN, TOTAL - famN));

// Порядок: начинаем со знакомого, дальше знакомое и новое равномерно вперемешку; один исполнитель подряд — разносим
function weave(fam, nw, artistOf) {
  const out = [];
  let i = 0, j = 0;
  while (i < fam.length || j < nw.length) {
    if (j >= nw.length || (i < fam.length && i / fam.length <= j / nw.length)) out.push(fam[i++]);
    else out.push(nw[j++]);
  }
  for (let x = 1; x < out.length; x++) {
    const prev = artistOf(out[x - 1]);
    if (!prev || artistOf(out[x]) !== prev) continue;
    const y = out.findIndex((id, q) => q > x && artistOf(id) !== prev && (q + 1 >= out.length || artistOf(out[q + 1]) !== artistOf(out[x])) && artistOf(out[q - 1]) !== artistOf(out[x]));
    if (y > 0) [out[x], out[y]] = [out[y], out[x]];
  }
  return out;
}

module.exports = { DAY, FAMILIAR, TOTAL, MAX_TOTAL, dayKey, rng, artistKey, playable, familiar, seeds, fresh, freshCount, weave };
