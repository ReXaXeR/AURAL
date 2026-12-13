// Цифры исполнителя для его страницы: подписчики на всех площадках, слушатели за месяц, прослушивания песен.
// Откуда:
//  · MusicBrainz (открытая музыкальная база) и сам Яндекс — ссылки на его страницы на площадках. По ним, а не по
//    имени, берём YouTube и SoundCloud: по имени попадаются тёзки (у «morgenshtern» на SoundCloud — 33 подписчика,
//    а официальная страница — «morgenshtern-official»);
//  · Яндекс Музыка — слушатели за месяц и «нравится» (открытый api.music.yandex.net);
//  · YouTube — подписчики канала и просмотры роликов песни (yt-dlp; на телефоне — NewPipe);
//  · SoundCloud — подписчики (открытая страница профиля); Deezer — поклонники; Spotify — подписчики, если вошли.
// Прослушиваний песни «за месяц» нигде открыто нет — только всего. Поэтому запоминаем число с датой и при
// следующем замере (через 3+ дня) считаем, сколько прибавилось за месяц; до этого — в среднем с выхода песни.
'use strict';
const fs = require('fs');
const path = require('path');
const R = require('./resolve');
const { near, norm, songKey, sameSong, byArtist } = require('./webartist');

const DAY = 864e5;
const UA = 'Linkbox/0.5 (music player; https://github.com/Binolbr/linkbox-updates)';
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

// ── Кэш: artstats.json в папке кэша (на телефоне — своей) ──
let FILE = '', db = null, saveT = null;
const init = dir => { FILE = dir ? path.join(dir, 'artstats.json') : ''; db = null; };
function store() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = null; }
  if (!db || typeof db !== 'object') db = {};
  db.a = db.a || {}; db.p = db.p || {};
  return db;
}
function save() {
  if (!FILE || saveT) return;
  saveT = setTimeout(() => {
    saveT = null;
    const d = store();
    // старое и лишнее — вон: исполнители старше недели, песни, которых не открывали 4 месяца; не больше 6000 песен
    const now = Date.now();
    for (const [k, v] of Object.entries(d.a)) if (now - v.at > 7 * DAY) delete d.a[k];
    const ps = Object.entries(d.p).filter(([, v]) => now - (v.used || 0) < 120 * DAY).sort((a, b) => (b[1].used || 0) - (a[1].used || 0)).slice(0, 6000);
    d.p = Object.fromEntries(ps);
    try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(d)); } catch { }
  }, 1500);
}

// ── Сеть: MusicBrainz просит не чаще раза в секунду, Яндекс на частые запросы отвечает капчей ──
const gate = {};
async function slot(host, gap) {
  const now = Date.now(), at = Math.max(now, gate[host] || 0);
  gate[host] = at + gap;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
}
const GAP = { 'musicbrainz.org': 1100, 'api.music.yandex.net': 700 };
async function get(url, { json = true, ua = UA, timeout = 12000 } = {}) {
  const host = new URL(url).host;
  if (GAP[host]) await slot(host, GAP[host]);
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': ua, Accept: json ? 'application/json' : 'text/html' }, signal: ctl.signal });
    if (!r.ok) throw new Error(`${host}: ${r.status}`);
    return json ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}
const within = (p, ms, fallback = null) => Promise.race([Promise.resolve(p).catch(() => fallback), new Promise(r => setTimeout(r, ms, fallback))]);

// Есть ли среди названий одна из его песен (сверка, что нашли его, а не тёзку)
function hasSong(have, titles) {
  const want = (titles || []).map(songKey).filter(Boolean);
  if (!want.length) return null; // сверять не с чем
  const got = (have || []).map(songKey).filter(Boolean);
  return want.some(w => got.some(g => sameSong(g, w) || (w.length >= 5 && g.includes(w))));
}

// ── Ссылки на площадки ──
function linksOf(urls) {
  const L = {};
  for (const u of urls) {
    let m;
    if ((m = u.match(/open\.spotify\.com\/artist\/([A-Za-z0-9]{22})/))) L.spotify = L.spotify || m[1];
    else if ((m = u.match(/music\.yandex\.\w+\/artist\/(\d+)/))) L.yandex = L.yandex || +m[1];
    else if ((m = u.match(/^https?:\/\/(?:www\.)?youtube\.com\/((?:channel\/UC[\w-]{22})|@[\w.-]+|user\/[\w.-]+|c\/[\w.-]+)\/?$/))) L.youtube = L.youtube || `https://www.youtube.com/${m[1]}`;
    else if ((m = u.match(/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\/([\w-]+)\/?$/))) L.soundcloud = L.soundcloud || `https://soundcloud.com/${m[1].toLowerCase()}`;
    else if ((m = u.match(/deezer\.com\/(?:\w\w\/)?artist\/(\d+)/))) (L.deezer = L.deezer || []).push(+m[1]);
    else if ((m = u.match(/^https?:\/\/(?:www\.|m\.)?vk\.(?:com|ru)\/([\w.]+)\/?$/))) L.vk = L.vk || `https://vk.com/${m[1]}`;
  }
  return L;
}
// MusicBrainz: исполнитель с этим именем. Несколько тёзок — тот, у кого та же страница Deezer или одна из его песен
async function mbLinks(name, dzId, titles) {
  const d = await get(`https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${name.replace(/["\\]/g, '')}"`)}&fmt=json&limit=6`);
  const n = norm(name);
  const cands = (d.artists || []).filter(a => a.score >= 85 && (norm(a.name) === n || (a.aliases || []).some(x => norm(x.name) === n))).slice(0, 3);
  for (const a of cands) {
    const r = await get(`https://musicbrainz.org/ws/2/artist/${a.id}?inc=url-rels&fmt=json`);
    const L = linksOf((r.relations || []).map(x => x.url && x.url.resource).filter(Boolean));
    if (dzId && L.deezer && L.deezer.includes(+dzId)) return { ...L, mb: a.id };
    if (dzId && L.deezer) continue; // у него другая страница Deezer — тёзка
    // ссылки на Deezer нет — сверяем по песням (одна песня — один запрос)
    if (cands.length > 1 || (titles && titles.length)) {
      const t = (titles || [])[0];
      if (!t) continue;
      const q = `arid:${a.id} AND recording:"${String(t).replace(/["\\]/g, '')}"`;
      const rec = await get(`https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}&fmt=json&limit=3`).catch(() => null);
      if (!rec || !(rec.recordings || []).some(x => x.score >= 80)) continue;
    }
    return { ...L, mb: a.id };
  }
  return {};
}

// ── Яндекс Музыка ──
const yaPic = c => c && c.uri ? 'https://' + c.uri.replace('%%', '1000x1000') : '';
async function yaBrief(id) {
  const d = (await get(`https://api.music.yandex.net/artists/${id}/brief-info`)).result;
  const a = d.artist || {};
  return {
    id: +a.id, name: a.name || '', likes: a.likesCount || 0, pic: yaPic(a.cover),
    monthly: (d.stats && d.stats.lastMonthListeners) || 0, delta: (d.stats && d.stats.lastMonthListenersDelta) || 0,
    songs: [...(d.popularTracks || []).map(t => t.title), ...(d.albums || []).map(x => x.title)],
    links: linksOf((d.links || []).map(l => l.url).filter(Boolean)),
  };
}
async function yandex(name, id, titles) {
  if (id) return yaBrief(id);
  const r = (await get(`https://api.music.yandex.net/search?text=${encodeURIComponent(name)}&type=artist&page=0`)).result || {};
  const cands = ((r.artists && r.artists.results) || []).filter(a => near(a.name, name)).slice(0, 3);
  for (const a of cands) {
    const b = await yaBrief(a.id);
    const ok = hasSong(b.songs, titles);
    if (ok === false) continue; // песни не те — тёзка
    if (ok === null && cands.length > 1 && norm(a.name) !== norm(name)) continue;
    return b;
  }
  return null;
}

// ── YouTube, SoundCloud, Spotify ──
async function ytChannel(url) {
  const d = JSON.parse(await R.run(['-J', '--flat-playlist', '--playlist-items', '1', url], { timeout: 30000 }));
  return { subs: d.channel_follower_count || 0, name: d.channel || d.uploader || '', url: d.channel_url || d.webpage_url || url };
}
// Его канал по поиску: канал с его именем, на котором есть его песни (без них — только у редкого имени)
async function ytFind(name, titles) {
  const d = JSON.parse(await R.run(['-J', '--flat-playlist', `ytsearch15:${name}`], { timeout: 30000 }));
  const by = new Map();
  for (const e of d.entries || []) {
    if (!e || !e.channel_url || / - topic$/i.test(e.channel || '') || !near(e.channel || e.uploader, name)) continue;
    const c = by.get(e.channel_url) || { url: e.channel_url, titles: [] };
    c.titles.push(e.title || ''); by.set(e.channel_url, c);
  }
  const distinct = norm(name).length >= 7 || /\d/.test(name);
  for (const c of [...by.values()].sort((a, b) => b.titles.length - a.titles.length)) {
    const ok = hasSong(c.titles, titles);
    if (ok || (ok === null && distinct)) return c.url;
  }
  return '';
}
async function scProfile(url) {
  const html = await get(url, { json: false, ua: WEB_UA });
  const i = html.indexOf('"hydratable":"user"');
  if (i < 0) return null;
  const s = html.slice(i, i + 30000);
  const n = (s.match(/"followers_count":(\d+)/) || [])[1];
  return n == null ? null : { subs: +n, name: (s.match(/"username":"([^"]*)"/) || [])[1] || '', url };
}
let spotifyApi = null; // (path) => JSON — с компьютера, если человек вошёл в Spotify
const useSpotify = fn => { spotifyApi = fn; };

// ── Все цифры исполнителя ──
// q: { name, dz: { id, fans }, titles: [его песни], yt, sc: [страницы SoundCloud] }
const busy = new Map();
function stats(q) {
  const name = String((q && q.name) || '').trim().slice(0, 120);
  if (!name) return Promise.reject(new Error('Нет имени'));
  const dz = (q.dz && +q.dz.id) || 0;
  const key = dz ? `dz:${dz}` : `n:${norm(name)}`;
  const c = store().a[key];
  if (c && Date.now() - c.at < DAY) return Promise.resolve(c.data);
  if (!busy.has(key)) busy.set(key, collect(name, q, dz).then(data => { store().a[key] = { at: Date.now(), data }; save(); return data; }).finally(() => busy.delete(key)));
  return busy.get(key);
}
async function collect(name, q, dz) {
  const titles = (q.titles || []).map(String).filter(Boolean).slice(0, 12);
  const [mb, ya0] = await Promise.all([within(mbLinks(name, dz, titles), 15000, {}), within(yandex(name, 0, titles), 15000)]);
  let ya = ya0;
  // MusicBrainz знает его страницу на Яндексе, а поиск нашёл другую (или никакую) — берём по ссылке
  if (mb.yandex && (!ya || ya.id !== mb.yandex)) ya = await within(yaBrief(mb.yandex), 12000, ya);
  const links = { ...((ya && ya.links) || {}), ...mb };
  const ownSc = u => { const slug = norm((String(u).match(/soundcloud\.com\/([^/?#]+)/) || [])[1]); const n = norm(name); return !!slug && n.length >= 3 && (slug.startsWith(n) || slug.endsWith(n) || near(slug, n)); };
  const scUrl = links.soundcloud || (q.sc || []).find(ownSc) || '';
  const ytUrl = links.youtube || q.yt || '';
  const [yt, sc, sp] = await Promise.all([
    within((async () => { const u = ytUrl || await ytFind(name, titles); return u ? ytChannel(u) : null; })(), 45000),
    scUrl ? within(scProfile(scUrl), 15000) : null,
    links.spotify && spotifyApi ? within(spotifyApi(`/artists/${links.spotify}`), 12000) : null,
  ]);
  const src = [];
  if (ya && (ya.likes || ya.monthly)) src.push({ k: 'yandex', label: 'Яндекс Музыка', n: ya.likes, what: 'нравится', url: `https://music.yandex.ru/artist/${ya.id}` });
  if (yt && yt.subs) src.push({ k: 'youtube', label: 'YouTube', n: yt.subs, what: 'подписчиков', url: yt.url });
  if (sp && sp.followers && sp.followers.total) src.push({ k: 'spotify', label: 'Spotify', n: sp.followers.total, what: 'подписчиков', url: `https://open.spotify.com/artist/${links.spotify}` });
  else if (links.spotify) src.push({ k: 'spotify', label: 'Spotify', n: 0, what: '', url: `https://open.spotify.com/artist/${links.spotify}` });
  if (sc && sc.subs) src.push({ k: 'soundcloud', label: 'SoundCloud', n: sc.subs, what: 'подписчиков', url: sc.url });
  if (q.dz && q.dz.fans) src.push({ k: 'deezer', label: 'Deezer', n: +q.dz.fans, what: 'поклонников', url: dz ? `https://www.deezer.com/artist/${dz}` : '' });
  if (links.vk) src.push({ k: 'vk', label: 'ВКонтакте', n: 0, what: '', url: links.vk });
  return {
    name, total: src.reduce((s, x) => s + (x.n || 0), 0), sources: src,
    monthly: (ya && ya.monthly) || 0, delta: (ya && ya.delta) || 0, pic: (ya && ya.pic) || '',
  };
}

// ── Прослушивания песен ──
// Ролики песни на YouTube: подходит название (и версия: «Sped Up» — только speed up), автор — его канал,
// «… - Topic» или его имя в названии. Свои ролики (клип, аудио, Topic) складываем; своих нет — самый просматриваемый
const VERS = /\b(sped|speed|slowed|slow|remix|rmx|live|acoustic|nightcore|reverb|instrumental|минус|cover|кавер|karaoke|8d|bass ?boost(ed)?)\b/i;
const pkey = (artist, title) => `${norm(String(artist || '').split(/\s*(?:,|&|feat\.?|ft\.?|\sx\s)\s*/i)[0])}|${norm(title)}`;
// Ключ названия для сверки: «MOYOT» и «МОЁТ» (каталог пишет «ё» как «yo», а songKey — как «e») — одно и то же
const tkey = s => songKey(s).replace(/[yj]o/g, 'e').replace(/[yj]a/g, 'a').replace(/[yj]u/g, 'u');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 4) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// Название ролика содержит песню (с допуском в букву-две на длинных названиях: «МОЁТ»/«MOYOT», опечатки)
function titleHas(et, tk) {
  const ek = tkey(et);
  if (ek.includes(tk) || sameSong(ek, tk)) return true;
  if (tk.length < 6) return false;
  const tol = Math.max(1, Math.floor(tk.length / 6));
  for (let i = 0; i + tk.length - tol <= ek.length; i++) for (const L of [tk.length - 1, tk.length, tk.length + 1]) if (L > 0 && lev(ek.slice(i, i + L), tk) <= tol) return true;
  return false;
}
function pickViews(entries, artist, title, duration) {
  const tk = tkey(title), main = String(artist || '').split(/\s*(?:,|&|feat\.?|ft\.?|\sx\s)\s*/i)[0];
  const tv = (String(title).match(VERS) || [])[1];
  const ok = (entries || []).filter(e => {
    if (!e || !/^[\w-]{11}$/.test(e.id || '') || !Number.isFinite(e.view_count)) return false;
    const et = String(e.title || '');
    if (!tk || !titleHas(et, tk)) return false;
    const ev = (et.match(VERS) || [])[1];
    if (tv ? !ev || norm(ev).slice(0, 4) !== norm(tv).slice(0, 4) : !!ev) return false; // не та версия
    if (duration && e.duration && (e.duration > duration * 2.2 + 60 || e.duration < duration * 0.5)) return false; // нарезка или «1 час»
    const ch = String(e.channel || e.uploader || '').replace(/\s*-\s*topic$/i, '');
    return near(ch, main) || byArtist(ch, main) || norm(et).includes(norm(main)) || byArtist(artist, ch);
  });
  if (!ok.length) return null;
  const own = ok.filter(e => { const ch = String(e.channel || e.uploader || '').replace(/\s*-\s*topic$/i, ''); return near(ch, main) || byArtist(ch, main); });
  const views = own.length ? own.reduce((s, e) => s + e.view_count, 0) : Math.max(...ok.map(e => e.view_count));
  return { views, url: `https://www.youtube.com/watch?v=${(own[0] || ok[0]).id}` };
}
// Сколько в месяц: по двум замерам (между ними 3+ дня) или в среднем с выхода (est)
function monthly(e, date) {
  const s = e.s || [];
  if (!s.length) return { views: 0, monthly: 0, est: true };
  const last = s[s.length - 1];
  const old = s.find(x => last[0] - x[0] >= 3 * DAY && last[0] - x[0] <= 120 * DAY);
  if (old && last[1] >= old[1]) return { views: last[1], monthly: Math.round((last[1] - old[1]) / ((last[0] - old[0]) / DAY) * 30), est: false };
  const born = Date.parse(date || '');
  if (born && born < last[0]) return { views: last[1], monthly: Math.round(last[1] / Math.max(1, (last[0] - born) / (30 * DAY))), est: true };
  return { views: last[1], monthly: 0, est: true };
}
// Очередь: открыли другого исполнителя — недоделанное для прошлого выбрасываем
let queue = [], running = 0;
const LIMIT = 5;
function plays(list, onItem = () => { }) {
  const d = store(), now = Date.now(), out = {};
  // прошлый список (другой исполнитель или та же страница просит больше) — недоделанное выбрасываем
  for (const j of queue) j.res({ k: j.x.k, v: null });
  queue = [];
  const jobs = [];
  for (const x of (Array.isArray(list) ? list : []).slice(0, 400)) {
    if (!x || !x.k || !x.title) continue;
    const pk = pkey(x.artist, x.title), e = d.p[pk];
    if (e) e.used = now;
    if (e && e.s && e.s.length && now - e.s[e.s.length - 1][0] < DAY) { out[x.k] = { ...monthly(e, x.date || e.date), url: e.url || '' }; continue; }
    if (e && e.none && now - e.none < 3 * DAY) { out[x.k] = null; continue; }
    jobs.push(new Promise(res => queue.push({ x, pk, res })));
  }
  if (jobs.length) pump(onItem);
  save();
  return Promise.all(jobs).then(rs => { for (const r of rs) if (r) out[r.k] = r.v; return out; });
}
function pump(onItem) {
  while (running < LIMIT && queue.length) {
    const job = queue.shift();
    running++;
    one(job.x, job.pk).then(v => { job.res({ k: job.x.k, v }); if (v) onItem(job.x.k, v); }, () => job.res({ k: job.x.k, v: null }))
      .finally(() => { running--; pump(onItem); });
  }
}
async function one(x, pk) {
  const d = store(), now = Date.now();
  const q = `${String(x.artist || '').split(/\s*(?:,|feat\.?|ft\.?)\s*/i)[0]} ${x.title}`.replace(/\s+/g, ' ').trim();
  const search = () => R.run(['-J', '--flat-playlist', `ytsearch8:${q}`], { timeout: 30000 });
  const r = JSON.parse(await search().catch(() => new Promise(res => setTimeout(res, 2000)).then(search))); // YouTube иногда не отвечает — ещё раз
  const got = pickViews(r.entries, x.artist, x.title, x.duration);
  const e = d.p[pk] || (d.p[pk] = { s: [] });
  e.used = now; if (x.date) e.date = x.date;
  if (!got) { e.none = now; save(); return null; }
  delete e.none;
  e.url = got.url;
  e.s.push([now, got.views]);
  // замеры: первый за последние 4 месяца остаётся (от него считаем «за месяц»), всего не больше 8
  if (e.s.length > 8) e.s = [e.s[0], ...e.s.slice(-7)];
  e.s = e.s.filter((p, i, a) => i === a.length - 1 || now - p[0] < 130 * DAY);
  save();
  return { ...monthly(e, x.date), url: got.url };
}

module.exports = { init, stats, plays, useSpotify, pickViews, titleHas, tkey, monthly, linksOf, hasSong, pkey, _store: () => store() };
