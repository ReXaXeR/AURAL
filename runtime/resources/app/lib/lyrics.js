// Тексты песен с lrclib.net: синхронные (по строкам с таймкодами) или обычные. Кэш — по файлу на трек.
'use strict';
const fs = require('fs');
const path = require('path');

const API = 'https://lrclib.net/api';
const UA = { 'User-Agent': 'Linkbox/0.1 (music player)' };

// «Kosandra (Official Video) [prod. X] (slowed + reverb)» → «Kosandra»
function cleanTitle(s) {
  return (s || '')
    .replace(/\s*[\[(][^\])]*(official|video|audio|lyric|visuali[sz]er|clip|клип|prod\.?|remaster|hd|4k|slowed|reverb|sped|nightcore|8d|bass boost|edit|x\d)[^\])]*[\])]/gi, '')
    .replace(/\s*[\[(]\s*(feat|ft)\.?[^\])]*[\])]/gi, '')
    .replace(/\s+(feat|ft)\.?\s.+$/i, '')
    .replace(/\s+/g, ' ').trim();
}
const firstArtist = s => (s || '').split(/\s*(?:,|&| x | feat\.?| ft\.?|×|\/)\s*/i)[0].replace(/\s*-\s*Topic$/i, '').trim();

function parseLrc(text) {
  const out = [];
  for (const line of (text || '').split('\n')) {
    const times = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!times.length) continue;
    const txt = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of times) out.push([+m[1] * 60 + +m[2], txt]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

function shape(x) {
  if (!x) return null;
  const synced = parseLrc(x.syncedLyrics);
  return {
    lrclibId: x.id, artist: x.artistName, track: x.trackName, duration: x.duration,
    instrumental: !!x.instrumental,
    synced: synced.filter(l => l[1]).length >= 5 ? synced : null,  // «[00:00.00]probe» и прочий мусор — не текст
    plain: (x.plainLyrics || '').trim() || (synced.length ? synced.map(l => l[1]).join('\n') : ''),
  };
}

// lrclib иногда отвечает 5xx, рвёт соединение или просит не спешить (429) — ждём и пробуем ещё.
// Запросы — по одному и не чаще раза в 250 мс: иначе на пачке треков lrclib отвечает 429 на всё подряд
let lane = Promise.resolve(), lastAt = 0;
function spaced(fn) {
  const run = lane.then(async () => { const w = lastAt + 250 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); lastAt = Date.now(); });
  lane = run.catch(() => { });
  return run.then(fn);
}
async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    let wait = 1200 * i;
    try {
      const r = await spaced(() => fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) }));
      if (r.status === 404) return null;
      if (r.ok) return r.json();
      if (r.status === 429) wait = Math.min(15000, (+r.headers.get('retry-after') || 2 * i) * 1000);
      else if (r.status < 500 || i >= tries) throw new Error(r.status >= 500 ? 'сервер текстов lrclib временно не отвечает' : `lrclib ответил ${r.status}`);
      if (i >= tries) throw new Error('сервер текстов lrclib просит подождать — попробуйте через минуту');
    } catch (e) {
      if (e.name === 'TimeoutError') e = new Error('сервер текстов lrclib долго не отвечает — проверьте интернет');
      if (i >= tries || /lrclib ответил 4|просит подождать/.test(e.message)) throw e;
    }
    await new Promise(res => setTimeout(res, wait));
  }
}

// ── Сверка: та ли это песня ──
// Ключ для сравнения: без регистра и знаков, кириллица = латиница («Детство» = «Detstvo»), а в словах,
// где буквы смешаны («МОRGЕNSНТЕRN», «МАКSИМ»), кириллица, похожая на латиницу, — латиница
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const LOOK = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', У: 'Y', а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', к: 'k' };
const mixedFix = s => String(s || '').replace(/[\p{L}\p{N}$]+/gu, w => (/[a-z]/i.test(w) && /[а-яё]/i.test(w) ? w.replace(/./g, c => LOOK[c] || c) : w));
const key = s => mixedFix(String(s || '').normalize('NFC')).toLowerCase().replace(/[а-яё]/g, c => CYR[c]).normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/\$/g, 's').replace(/kh/g, 'h').replace(/ts/g, 'c').replace(/j/g, 'y').replace(/[^\p{L}\p{N}]+/gu, '');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const noBrackets = s => String(s || '').replace(/\s*[\[(][^\])]*[\])]/g, '').trim();
// Исполнители: «A, B feat. C», «dabbackwood (tgc - @…)» → [a, b, c] без скобок, @ников и «- Topic»
const artistsOf = s => String(s || '').normalize('NFC').replace(/\s*[\[(][^\])]*[\])]/g, ' ').replace(/@\S+/g, ' ')
  .split(/\s*(?:,|&|;|\/|·|\s[xх×]\s|\sfeat\.?\s|\sft\.?\s|\swith\s|\sи\s|\sand\s)\s*/i)
  .map(x => x.replace(/\s*-\s*Topic$/i, '').trim()).filter(x => x.length > 0);
// Название для поиска: без пометок (видео, slowed, prod…), «feat», хэштегов. Первым — полное (у lrclib бывает
// отдельная запись «Сайт - Sped Up» со своим временем строк), дальше — короче
const TAIL = /\s*[-–—]\s*(sped up|speed up|slowed|nightcore|remix|edit|reverb)\b.*$/i;
function titlesOf(t) {
  const raw = String(t.title || '').normalize('NFC').replace(/#\S+/g, ' ').replace(/\s+/g, ' ').trim(); // «й» из двух знаков (SoundCloud) — одной буквой
  const c = cleanTitle(raw);
  const inner = [...c.matchAll(/[\[(]([^\])]+)[\])]/g)].map(m => m[1].trim()).filter(v => v.length >= 4 && !/remix|mix|edit|version|cover|live|remake|ремикс|версия|кавер/i.test(v));
  const base = noBrackets(c).replace(TAIL, '').trim();
  const out = [c, c.replace(TAIL, ''), base, ...inner];
  // «Исполнитель - Название» в самом названии (часто на YouTube и SoundCloud): «-» с пробелом хоть с одной стороны
  const dash = base.split(/\s+[-–—]\s*|\s*[-–—]\s+/);
  if (dash.length === 2 && dash[1].length > 1) out.push(dash[1]);
  return { titles: [...new Set(out.map(x => x.trim()).filter(v => v.length > 1))], byline: dash.length === 2 ? dash[0].trim() : '' };
}
const timeTag = /slowed|sped|speed ?up|nightcore|замедл|ускор/i;
// Переделка (ремикс, кавер, пародия): слова могут быть другими — у чужого исполнителя текст не берём
const remixTag = /\b(remix|rmx|mash-?up|cover|flip|bootleg|parody)\b|ремикс|кавер|пародия|мэшап|мешап/i;

// Насколько кандидат подходит: 2 — точно, 1 — похоже, 0 — чужая песня
function judge(x, t, P) {
  let name = String(x.trackName || '');
  const xa = artistsOf(x.artistName).map(key).filter(Boolean);
  // «Серега пират - В этой траве»: исполнитель в начале названия
  const sp = name.split(/\s+[-–—]\s+/);
  if (sp.length >= 2 && xa.concat(P.akeys).some(a => key(sp[0]) === a)) name = sp.slice(1).join(' - ');
  const xt = [key(cleanTitle(name)), key(noBrackets(name)), key(name)].filter(Boolean);
  const full = !!P.full && xt.includes(P.full);
  let exact = false, near = false;
  for (const a of P.tkeys) for (const b of xt) {
    if (a === b) exact = true;
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    if ((s.length >= 5 && l.includes(s) && s.length >= l.length * 0.5) || (s.length >= 6 && lev(a, b) <= Math.max(1, Math.floor(l.length / 7)))) near = true;
  }
  const d = P.dur && x.duration ? Math.abs(x.duration - P.dur) : null;
  const durClose = d != null && d <= 3, durOk = d == null || d <= 8 || P.timed;
  const artistOk = P.akeys.some(a => xa.some(b => a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))) || (a.length >= 6 && lev(a, b) <= 1)));
  if (!P.akeys.length) return exact && durClose && !P.remix ? 2 : 0; // исполнитель неизвестен — только точное название и длина
  if (P.strict && !artistOk) return 0;
  if (P.remix && !full && !artistOk) return 0; // ремикс/пародия: оригинал чужого исполнителя — другие слова
  if (exact && artistOk) return durOk || P.timed ? 2 : 1;
  if (exact && durClose && !P.remix) return 1; // исполнитель записан совсем иначе (перезалив), но и название, и длина те же
  if (near && artistOk && durOk) return 1;
  return 0;
}
function best(list, t, P) {
  let top = null;
  for (const x of list || []) {
    const lv = judge(x, t, P); if (!lv) continue;
    const s = shape(x);
    let v = lv * 100;
    if (P.full && P.full !== P.tkeys[P.tkeys.length - 1] && key(x.trackName) === P.full) v += 30; // та самая версия
    if (s.synced) v += 50 + Math.min(s.synced.length, 60) / 3;
    else if (s.plain) v += 10 + Math.min(s.plain.split('\n').length, 60) / 6;
    else if (s.instrumental) v += 5;
    else continue;
    if (P.dur && x.duration) { const dd = Math.abs(x.duration - P.dur); v -= P.timed ? Math.min(dd, 30) / 3 : dd > 8 ? 40 + dd : dd * 2; }
    if (!top || v > top.v) top = { v, lv, x };
  }
  return top;
}

// Звуки из TikTok и т.п. — у них нет настоящего названия, искать текст бессмысленно
const GENERIC = /^(original sound|оригинальный звук|son original|sonido original|som original|suono originale|originalton)\b/i;
function prep(t, strict = false) {
  const { titles, byline } = titlesOf(t);
  const artists = artistsOf(t.artist);
  if (byline && !artists.some(a => key(a) === key(byline))) artists.push(...artistsOf(byline));
  return {
    titles, artists, strict, tkeys: [...new Set(titles.map(key).filter(Boolean))], akeys: [...new Set(artists.map(key).filter(k => k.length >= 2))],
    full: key(titles[0] || ''), dur: t.duration || 0, timed: timeTag.test(`${t.title || ''} ${t.artist || ''}`), remix: remixTag.test(t.title || ''),
  };
}
// Замедленная/ускоренная версия: строки синхронного текста растягиваем под её длину. Другая версия (ремикс,
// кусок из TikTok, клип с долгим вступлением) — время строк не совпадёт: показываем просто текст
function fit(r, x, P) {
  if (!r || !r.synced) return r;
  const dd = P.dur && x.duration ? Math.abs(x.duration - P.dur) : 0;
  const other = P.remix && key(x.trackName) !== P.full && key(cleanTitle(x.trackName)) !== P.full;
  if (P.timed && dd && Math.abs(x.duration / P.dur - 1) > 0.04) r.scale = x.duration / P.dur;
  else if (other || dd > 15) { r.synced = null; r.loose = true; }
  return r;
}
async function find(t, { genius = null, strict = false } = {}) {
  const P = prep(t, strict);
  if (!P.titles.length || GENERIC.test(P.titles[0])) return null;
  const seen = new Map(), asked = new Set();
  const ask = async params => {
    const k = JSON.stringify(params); if (asked.has(k)) return; asked.add(k);
    for (const x of await get(`${API}/search?${new URLSearchParams(params)}`) || []) seen.set(x.id, x);
  };
  const done = min => { const b = best([...seen.values()], t, P); return b && b.lv >= min ? fit(shape(b.x), b.x, P) : null; };
  let r;
  // 1) название + исполнитель (первые двое — у дуэтов на lrclib часто записан второй)
  for (const a of P.artists.slice(0, 2)) for (const ti of P.titles.slice(0, 2)) { await ask({ track_name: ti, artist_name: a }); if ((r = done(2))) return r; }
  if ((r = done(1))) return r;
  // 2) одной строкой; 3) только название (исполнитель на lrclib записан иначе — латиницей, с соавтором)
  if (P.artists[0]) { await ask({ q: `${P.artists[0]} ${P.titles[0]}` }); if ((r = done(1))) return r; }
  for (const ti of P.titles.slice(0, 2)) { await ask({ track_name: ti }); if ((r = done(1))) return r; }
  // 4) латиницей («МАКSИМ — НАУЧУСЬ ЛЕТАТЬ» → «maksim nauchus letat»)
  if (/[а-яё]/i.test(P.titles[0] + P.artists.join(''))) { await ask({ q: `${mixedFix(P.artists[0] || '')} ${P.titles[0]}`.replace(/[а-яё]/gi, c => (CYR[c.toLowerCase()] || c)).trim() }); if ((r = done(1))) return r; }
  // 5) все песни исполнителя — вдруг в названии опечатка
  if (P.artists[0] && P.akeys[0] && P.akeys[0].length >= 3) {
    await ask({ q: P.artists[0] });
    const fuzzy = [...seen.values()].filter(x => artistsOf(x.artistName).some(a => key(a) === P.akeys[0]) && P.tkeys.some(k => k.length >= 6 && lev(k, key(cleanTitle(x.trackName))) <= 2) && (!P.dur || !x.duration || Math.abs(x.duration - P.dur) <= 5));
    const b = best(fuzzy.map(x => ({ ...x, trackName: P.titles[0] })), t, P);
    if (b) return fit(shape(b.x), b.x, P);
  }
  // 6) Genius — обычный текст, без времени строк
  if (genius) {
    const g = await genius({ artists: P.artists, titles: P.titles }, x => judge({ trackName: x.title, artistName: x.artist, duration: 0 }, t, { ...P, dur: 0 }) >= 2).catch(() => null);
    if (g && g.plain) return { artist: g.artist, track: g.title, duration: 0, instrumental: false, synced: null, plain: g.plain, via: 'genius', url: g.url };
  }
  return null;
}
// Исполнитель и название перепутаны местами («Не отдам — МакSим»)
async function findAny(t, opts) {
  const r = await find(t, opts);
  if (r || !t.artist || !t.title) return r;
  return find({ ...t, artist: t.title, title: t.artist }, { ...opts, genius: null, strict: true });
}

// Ручной поиск («Другой текст»): по строке; пусто — только по названию, потом латиницей. Одинаковые записи — один раз
async function search(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim();
  if (!q) return [];
  const ask = async p => (await get(`${API}/search?${new URLSearchParams(p)}`)) || [];
  let list = await ask({ q });
  if (!list.length) list = await ask({ track_name: q });
  if (!list.length && /[а-яё]/i.test(q)) list = await ask({ q: q.replace(/[а-яё]/gi, c => CYR[c.toLowerCase()] ?? c) });
  const seen = new Set(), out = [];
  for (const x of list) {
    const s = shape(x);
    const k = `${key(x.artistName)}|${key(x.trackName)}|${Math.round((x.duration || 0) / 3)}|${s.synced ? 1 : s.plain ? 2 : 3}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ id: x.id, artist: x.artistName, track: x.trackName, duration: x.duration, synced: !!s.synced, plain: !!s.plain, instrumental: s.instrumental });
    if (out.length >= 25) break;
  }
  return out.sort((a, b) => (b.synced - a.synced) || (b.plain - a.plain));
}

// Свой текст трека (t.myLyrics = { text, at }) — с таймкодами [мм:сс.сс] или просто строками
function fromText(text) {
  const raw = String(text || '').replace(/\r/g, '').trim();
  if (!raw) return null;
  const synced = parseLrc(raw).filter(l => l[1]);
  const lines = raw.split('\n').map(l => l.replace(/\[[^\]]*\]/g, '').trim());
  return { found: true, mine: true, synced: synced.length >= 3 ? synced : null, plain: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}
const mineOf = t => (t && t.myLyrics && t.myLyrics.text ? { ...fromText(t.myLyrics.text), at: t.myLyrics.at || 0 } : null);
// Текст для правки: синхронный — с таймкодами (их можно поправить или стереть), иначе — просто строки
function toText(d) {
  if (!d) return '';
  const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  if (d.synced && d.synced.length) return d.synced.map(([tm, tx]) => `[${mmss(tm)}]${tx}`).join('\n');
  return String(d.plain || '');
}

class LyricsStore {
  constructor(dir, { genius = null } = {}) { this.dir = dir; this.genius = genius; this.busy = new Map(); }
  file(id) { return path.join(this.dir, id.replace(/[^\w-]/g, '') + '.json'); }
  read(id) { try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return null; } }
  // Таймкоды распознавания принадлежат конкретной записи, не только названию/ID.
  readFor(t) {
    const d = this.read(t.id);
    return d && d.via === 'local-whisper' && d.recording !== JSON.stringify([t.id, t.url || '', t.alt || '']) ? null : d;
  }
  write(id, d) { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.file(id), JSON.stringify(d)); return d; }
  // t — трек; для версий с эффектами (t.parent) ищем по оригиналу, таймкоды совпадают (время в плеере — время оригинала)
  async forTrack(t, base) {
    const key = base ? base.id : t.id;
    const mine = mineOf(t) || (base && mineOf(base)); // свой текст (вставили или поправили) — главнее найденного
    const c = this.readFor(base || t);
    if (mine) return { ...mine, offset: c?.offset || 0, tr: c && c.tr };
    // Выбранное вручную — навсегда; «не найдено» перепроверяем через 3 дня; найденное старым поиском (v < 2,
    // он иногда брал текст чужой песни того же исполнителя) — ищем заново
    if (c && (c.manual || (c.v >= 2 && (c.found || Date.now() - c.at < 3 * 86400e3)))) return c;
    // Один поиск на трек, сколько бы ни спрашивали сразу (заранее, с экрана, с телефона)
    if (this.busy.has(key)) return this.busy.get(key);
    const p = (async () => {
      let r;
      try { r = await findAny(base || t, { genius: this.genius }); } catch (e) { if (c && c.found) return c; throw e; } // нет сети — старое лучше, чем ничего
      // пока искали, текст выбрали вручную (или поиск уже записал другой) — выбранное не затираем; сдвиг — самый свежий
      const now = this.readFor(base || t);
      if (now && (now.manual || (now.at || 0) > (c?.at || 0))) return now;
      return this.write(key, { ...(r || {}), found: !!r, v: 2, at: Date.now(), offset: now?.offset || c?.offset || 0 });
    })().finally(() => this.busy.delete(key));
    this.busy.set(key, p);
    return p;
  }
  async pick(key, lrclibId) {
    const old = this.read(key);
    const r = shape(await get(`${API}/get/${lrclibId}`));
    if (!r) throw new Error('Текст не найден');
    return this.write(key, { ...r, found: true, manual: true, at: Date.now(), offset: old?.offset || 0 });
  }
  setOffset(key, offset) { const c = this.read(key) || { found: false, at: 0 }; c.offset = offset; return this.write(key, c); }
}

module.exports = { LyricsStore, search, cleanTitle, firstArtist, parseLrc, fromText, toText, findLyrics: findAny, judge, prep, key, _fit: fit, _shape: shape };
