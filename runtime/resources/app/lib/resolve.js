// Всё, что связано со ссылками: yt-dlp, Spotify, скачивание, кэш для онлайн-прослушивания.
'use strict';
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const BINS = require('./bins');
const { isId } = require('./util');
const EXE = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const YTDLP = BINS.ownBin('yt-dlp') || EXE;
// YouTube требует JS-движок. Отдельный node может быть не в PATH (запуск из меню KDE, Windows),
// поэтому даём yt-dlp сам Electron: с ELECTRON_RUN_AS_NODE=1 он работает как обычный node.
const NODE = process.execPath;
// --encoding utf-8: на Windows yt-dlp иначе печатает в кодировке системы (cp1251) — пути с русскими буквами ломаются и скачанный файл «не находится»
const BASE_ARGS = ['--no-warnings', '--no-progress', '--encoding', 'utf-8', '--js-runtimes', `node:${NODE}`, '--socket-timeout', '12'];
const CHILD_ENV = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };

// Сайт не открывается из этой сети (YouTube и SoundCloud без VPN: провайдер молча держит соединение) —
// после первого зависания 90 с не ждём его снова, а сразу отвечаем, что нужен VPN. Иначе каждый трек
// и каждый поиск висят по минуте. Сеть сменилась (включили VPN) — resetDown()
const DOWN = {}, DOWN_MS = 90000;
const DOWN_RE = /timed out|timeout|time out|Connection refused|Network is unreachable|No route to host|не открывается из этой сети/i;
function siteOfArgs(args) {
  const t = String(args[args.length - 1] || '');
  return /^ytsearch|^ytmsearch|youtube\.com|youtu\.be/i.test(t) ? 'YouTube' : /^scsearch|soundcloud\.com/i.test(t) ? 'SoundCloud' : '';
}
const downMsg = site => `${site} не открывается из этой сети — включите VPN (или добавьте Linkbox в приложения VPN)`;
const isDown = site => !!site && DOWN[site] > Date.now();
const resetDown = () => { for (const k of Object.keys(DOWN)) delete DOWN[k]; };

// Поиск на YouTube («-J --flat-playlist ytsearchN:…» и страница результатов) — напрямую, без запуска yt-dlp
// (lib/ytsearch.js, в 2–5 раз быстрее). Только на компьютере: на телефоне yt-dlp изображает NewPipe.
// Не вышло — как раньше, через yt-dlp. LBX_INNERTUBE=0 — всегда через yt-dlp
const YTS = require('./ytsearch');
const YTP = require('./ytplayer'); // ссылка на звук YouTube без yt-dlp (только на компьютере, как и поиск)
const INNERTUBE = typeof process !== 'undefined' && (process.env.LBX_INNERTUBE === '1' || (!!(process.versions && process.versions.electron) && process.env.LBX_INNERTUBE !== '0'));
function searchOfArgs(args) {
  if (args.length !== 3 || args[0] !== '-J' || args[1] !== '--flat-playlist') return null;
  let m = /^ytsearch(\d*):([\s\S]+)$/.exec(args[2]);
  if (m) return { q: m[2], n: +m[1] || 1, filter: true };
  m = /^https:\/\/www\.youtube\.com\/results\?search_query=([^&#]+)$/.exec(args[2]);
  return m ? { q: decodeURIComponent(m[1].replace(/\+/g, ' ')), n: 20, filter: false } : null;
}
function run(args, opts = {}) {
  const site = siteOfArgs(args);
  if (isDown(site)) return Promise.reject(new Error(downMsg(site)));
  const s = INNERTUBE && searchOfArgs(args);
  if (s) return YTS.search(s.q, s.n, { filter: s.filter }).then(d => JSON.stringify(d), () => spawnRun(args, opts));
  return spawnRun(args, opts);
}
// noJs — без JS-движка: ссылку на звук YouTube так отдаёт на 1,5 с быстрее (если не отдал — спрашиваем как обычно)
const NOJS_ARGS = BASE_ARGS.filter((a, i, A) => a !== '--js-runtimes' && A[i - 1] !== '--js-runtimes');
// Адрес (или «ytsearch8:…») — всегда последний аргумент; «--» перед ним: адрес, начинающийся с «-» (пришёл с телефона,
// из чужого плейлиста), yt-dlp иначе принял бы за свою настройку. --version и -U — без адреса
const withEnd = args => (args.length > 1 && args[args.length - 2] !== '--' ? [...args.slice(0, -1), '--', args[args.length - 1]] : args);
function spawnRun(args, { timeout = 120000, noJs = false } = {}) {
  const site = siteOfArgs(args);
  return new Promise((resolve, reject) => {
    const p = CP.apply(spawn(YTDLP, [...(noJs ? NOJS_ARGS : BASE_ARGS), ...withEnd(args)], { windowsHide: true, env: CHILD_ENV }));
    let out = '', err = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('yt-dlp: превышено время ожидания')); }, timeout);
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); // русская буква на стыке двух кусков вывода не ломается
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      if (code === 0) { if (site) delete DOWN[site]; resolve(out); }
      else {
        let e = new Error(cleanErr(err) || `yt-dlp завершился с кодом ${code}`);
        if (site && DOWN_RE.test(err)) { DOWN[site] = Date.now() + DOWN_MS; e = new Error(downMsg(site)); }
        if (errorHook) try { errorHook(e, args); } catch { }
        reject(e);
      }
    });
  });
}

let errorHook = null; // (ошибка, аргументы) — main.js по ней решает, не пора ли обновить yt-dlp
const onError = fn => { errorHook = fn; };

// ── Обновление yt-dlp: сайты часто что-то меняют, и старая версия перестаёт работать ──
// Обновляем только свою копию в bin/ (системную не трогаем). Ответ: { updated, version, error }
const OWN = YTDLP !== EXE;
async function selfUpdate() {
  if (!OWN) return { updated: false, error: 'yt-dlp не свой (системный) — обновляется вместе с системой' };
  try { fs.accessSync(YTDLP, fs.constants.W_OK); } catch { return { updated: false, error: 'Нет прав на запись в папку bin' }; }
  const before = (await run(['--version'], { timeout: 30000 })).trim();
  const out = await run(['-U'], { timeout: 180000 });
  const after = (await run(['--version'], { timeout: 30000 }).catch(() => before)).trim();
  return { updated: after !== before, version: after, before, log: out.trim().split('\n').pop() };
}

function cleanErr(s) {
  const line = s.split('\n').reverse().find(l => /ERROR/.test(l)) || s.trim().split('\n').pop() || '';
  return line.replace(/^ERROR:\s*/, '').replace(/\[[^\]]+\]\s*/g, '').slice(0, 300);
}

const idOf = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// «Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)» → артист + название
function splitTitle(title, uploader) {
  let t = title.replace(/\s*[\[(](official|music|lyric|lyrics|audio|video|hd|4k|remaster|visualizer|клип)[^\])]*[\])]/gi, '').trim();
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) {
    // Бывает «Песня - Артист» (часто у латиноамериканских каналов): если канал совпадает со второй частью — меняем местами
    const norm = x => (x || '').toLowerCase().replace(/\s*-\s*topic$|vevo$|official/gi, '').replace(/[^\p{L}\p{N}]+/gu, '');
    const nob = x => x.replace(/\s*[\[(][^\])]*[\])]/g, ''); // «(covered by X)», «(X remix)» — не имя исполнителя
    const up = norm(uploader), a = norm(nob(m[1])), b = norm(nob(m[2]));
    if (up.length >= 3 && (b.includes(up) || up.includes(b)) && !(a.includes(up) || up.includes(a))) return { artist: m[2].trim(), title: m[1].trim() };
    return { artist: m[1].trim(), title: m[2].trim() };
  }
  return { artist: (uploader || '').replace(/\s*-\s*Topic$/, ''), title: t };
}

// «SoundcloudUser», «YoutubeTab» → «SoundCloud», «Youtube»
const niceSource = k => /^soundcloud/i.test(k) ? 'SoundCloud' : /^tiktok/i.test(k) ? 'TikTok' : /^youtube/i.test(k) ? 'YouTube' : k.replace(/Tab$|Playlist$|User$|Set$/, '');
function trackFromInfo(d, extra = {}) {
  const url = d.webpage_url || d.original_url || d.url;
  const guess = splitTitle(d.track || d.title || 'Без названия', d.artist || d.uploader || d.channel);
  return {
    id: idOf(url),
    title: d.track || guess.title,
    artist: d.artist || d.creator || guess.artist || '',
    album: d.album || '',
    duration: Math.round(d.duration || 0),
    thumb: d.thumbnail || (d.thumbnails && d.thumbnails.length ? d.thumbnails[d.thumbnails.length - 1].url : ''),
    url,
    source: niceSource(d.extractor_key || d.ie_key || 'web'),
    added: Date.now(),
    ...extra,
  };
}

// ── Spotify: звук не отдаёт, берём название и ищем трек на YouTube ──
async function spotifyEmbed(kind, id) {
  const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Spotify ответил ${r.status}`);
  const m = (await r.text()).match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
  if (!m) throw new Error('Не удалось прочитать страницу Spotify');
  let e = null;
  try { e = JSON.parse(m[1]).props.pageProps.state.data.entity; } catch { }
  if (!e) throw new Error('Spotify не отдал эту страницу — плейлист закрытый, удалён или доступен только в приложении');
  return e;
}

// Тот же трек на YouTube. avoid — id роликов, которые не подходят (уже пробовали).
// Длительность оригинала известна — берём ближайший по ней; неизвестна — отбрасываем длинные ролики:
// это почти всегда подборки, «1 час» и концерты (раньше так в замену попадали ролики на 7 часов)
const LONGFORM = /mix|микс|сборник|compilation|full\s*album|полный альбом|альбом целиком|подборк|playlist|плейлист|loop|nonstop|non-stop|\d+\s*(?:hours?|hrs?|час)|all songs|все песни|все треки|best of|лучшие песни|концерт|concert|live at/i;
// Название без «(feat. …)», «(prod. …)», «ft. …»; если таких нет — без любых скобок
function plainTitle(s) {
  s = String(s || '');
  const a = s.replace(/\s*[(\[](?:feat|ft|prod|with|при уч)[^)\]]*[)\]]/gi, ' ').replace(/\s(?:feat|ft|prod)\.?\s.*$/i, '').replace(/\s+/g, ' ').trim();
  return a !== s.trim() ? a : s.replace(/\s*[(\[][^)\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
}
const normName = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
async function findOnYouTube(artist, title, duration, avoid = []) { return (await findOnYouTubeAll(artist, title, duration, avoid))[0]; }
// То же, но все подходящие от лучшего к худшему: первое не отдаётся (18+, удалено) — берём следующее без нового поиска
async function findOnYouTubeAll(artist, title, duration, avoid = []) {
  const q = (artist ? `${artist} - ${title}` : title).trim();
  const skip = new Set(avoid.filter(Boolean));
  const usable = out => (JSON.parse(out).entries || []).filter(e => e && e.url && /^[\w-]{11}$/.test(e.id || '') && !skip.has(e.id)).slice(0, 8);
  // запасные попытки: сеть упала (YouTube «не открывается») — это не «не найдено», ошибку отдаём как есть
  const soft = p => p.catch(e => { if (isDown('YouTube')) throw e; return '{}'; });
  let list = usable(await run(['-J', '--flat-playlist', `ytsearch8:${q}`]));
  // Пусто: с фильтром «только видео» YouTube ищет строже — «kurokov - тревога (feat. schastlivj)» не находит,
  // а без фильтра первая же — та песня. Потом — без «feat./prod.» и скобок в названии
  if (!list.length) list = usable(await soft(run(['-J', '--flat-playlist', `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`])));
  if (!list.length) {
    const plain = plainTitle(title), main = String(artist || '').split(/\s*(?:,|&|\sfeat\.?\s|\sft\.?\s)\s*/i)[0];
    if (plain && plain !== title) list = usable(await soft(run(['-J', '--flat-playlist', `ytsearch8:${main ? `${main} - ${plain}` : plain}`])));
  }
  if (!list.length) throw new Error(`На YouTube не найдено: ${q}`);
  // Предпочитаем совпадение по длительности и без «live/cover/remix», если их нет в названии
  const bad = /\b(live|cover|remix|karaoke|sped|slowed|nightcore|reverb)\b/i;
  const longOk = LONGFORM.test(title);
  // в названии ролика должно быть название песни (без «feat.»): иначе это другая песня того же исполнителя
  const want = normName(plainTitle(title) || title).slice(0, 24);
  const main = normName(String(artist || '').split(/\s*(?:,|&|\sfeat\.?\s|\sft\.?\s)\s*/i)[0]).slice(0, 12);
  const junk = /текст|lyric|караоке|karaoke|реакци|react|разбор|кавер|instrumental|минус/i;
  const score = e => {
    let s = 0;
    if (want && !normName(e.title || '').includes(want)) s -= 25;
    if (duration && e.duration) { s -= Math.abs(e.duration - duration) / 3; if (e.duration > duration * 2 + 60) s -= 60; }
    else if (e.duration && !longOk) { if (e.duration > 900) s -= 80; else if (e.duration > 480) s -= 20; }
    if (LONGFORM.test(e.title || '') && !longOk) s -= 40;
    if (bad.test(e.title) && !bad.test(title)) s -= 30;
    if (artist && !normName(`${e.title} ${e.channel || e.uploader || ''}`).includes(normName(artist).slice(0, 12))) s -= 8;
    if (/topic$/i.test(e.channel || e.uploader || '')) s += 8;
    if (/official|audio/i.test(e.title)) s += 3;
    // канал самого исполнителя («VILLIAN and madk1d») — оригинал; видео с текстом, реакции, разборы — нет;
    // при прочих равных — то, что слушают больше (1 млн просмотров +2, 100 млн +4)
    if (main && normName(e.channel || e.uploader || '').includes(main)) s += 5;
    if (junk.test(e.title || '') && !junk.test(title)) s -= 12;
    if (e.view_count > 0) s += Math.max(0, Math.min(4, Math.log10(e.view_count) - 4));
    return s;
  };
  list.sort((a, b) => score(b) - score(a));
  return list.slice(0, 5).map(e => (e.url.startsWith('http') ? e.url : `https://www.youtube.com/watch?v=${e.id}`));
}

let playlistReader;
async function resolveSpotify(url) {
  const m = url.match(/open\.spotify\.com\/(?:intl-\w+\/)?(track|album|playlist)\/([A-Za-z0-9]+)/);
  if (!m) throw new Error('Непонятная ссылка Spotify');
  const [, kind, id] = m;
  const e = await spotifyEmbed(kind, id);
  const cover = (e.visualIdentity && e.visualIdentity.image && e.visualIdentity.image.slice(-1)[0]?.url)
    || (e.coverArt && e.coverArt.sources && e.coverArt.sources.slice(-1)[0]?.url) || '';
  const items = kind === 'track'
    ? [{ title: e.name, artist: (e.artists || []).map(a => a.name).join(', '), duration: Math.round((e.duration || 0) / 1000), uri: e.uri }]
    : (e.trackList || []).map(t => ({ title: t.title, artist: t.subtitle, duration: Math.round((t.duration || 0) / 1000), uri: t.uri }));
  const tracks = items.map(t => ({
    id: idOf(t.uri || `${t.artist}-${t.title}`),
    title: t.title, artist: t.artist, album: kind === 'album' ? e.name : '',
    // у плейлиста картинка — мозаика или своя обложка, а не обложка трека: свою каждому трек получит ниже
    duration: t.duration, thumb: kind === 'playlist' ? '' : cover, url: '', // ссылку на YouTube найдём при первом воспроизведении
    spotify: t.uri, search: `${t.artist} - ${t.title}`, source: 'Spotify', added: Date.now(),
  }));
  // main/meta.js загружает обложки в фоне.
  return { name: kind === 'track' ? null : e.name, kind: kind === 'track' ? 'track' : 'playlist', tracks, cover: kind === 'track' ? '' : cover };
}

// ── TikTok: короткие ссылки (vt./vm.) и страницы звуков (/music/…) ──
// yt-dlp страницы звуков открыть не может, а сама страница пустая (всё грузится скриптами).
// Зато виджет TikTok для сайтов (embed/music) отдаёт ролики с этим звуком — берём звук из первого.
const UA_DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
async function expandShort(url) {
  if (!/^https?:\/\/(vt|vm)\.tiktok\.com\/|^https?:\/\/(www\.)?tiktok\.com\/t\//i.test(url)) return url;
  try {
    const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA_DESKTOP }, signal: AbortSignal.timeout(15000) });
    return r.headers.get('location') || url;
  } catch { return url; }
}
async function resolveTikTokSound(url) {
  const seg = decodeURIComponent(new URL(url).pathname.split('/music/')[1].split('/')[0]);
  const musicId = (seg.match(/(\d{6,})$/) || [])[1] || seg;
  const r = await fetch(`https://www.tiktok.com/embed/music/${encodeURIComponent(seg)}`, { headers: { 'User-Agent': UA_DESKTOP }, signal: AbortSignal.timeout(20000) });
  const html = await r.text();
  if (/ratelimit/i.test(html.slice(0, 200))) throw new Error('TikTok временно ограничил запросы — попробуйте через пару минут');
  const m = html.match(/<script[^>]*id="__FRONTITY_CONNECT_STATE__"[^>]*>(.*?)<\/script>/s);
  let data = null;
  try { data = Object.values(JSON.parse(m[1]).source.data).find(v => v && Array.isArray(v.videoList)); } catch { }
  const vids = ((data && data.videoList) || []).filter(v => v && v.id && !v.privateItem);
  if (!vids.length) throw new Error('TikTok не показал ролики с этим звуком — откройте любой ролик с ним и вставьте ссылку на ролик');
  const info = data.embedInfo || {};
  const v = vids[0]; // обычно первым идёт ролик автора звука
  // «Blinding-Lights-6779…» → «Blinding Lights»; у «original sound» настоящее название узнает Shazam
  const title = seg.replace(/-?\d{6,}$/, '').replace(/-/g, ' ').trim() || 'original sound';
  return {
    name: null, kind: 'track', tracks: [{
      id: idOf(`ttsound:${musicId}`), title, artist: info.artist || '', album: '', duration: 0,
      thumb: v.coverUrl || info.coverUrl || '', // «обложка» звука — аватар автора, часто удалённый
      url: `https://www.tiktok.com/@${v.authorUniqueId || 'tiktok'}/video/${v.id}`,
      page: `https://www.tiktok.com/music/${seg}`, source: 'TikTok', added: Date.now(),
    }],
  };
}

// Понятный текст вместо английских ошибок yt-dlp (сами ошибки не трогаем — по ним кое-где принимаются решения)
const ERRS = [
  [/DRM protected/i, 'Трек защищён от копирования — SoundCloud его не отдаёт'],
  [/SC_PREVIEW/, 'На SoundCloud только 30-секундный отрывок — целиком трек доступен по подписке Go+'],
  [/unsupported url/i, 'Эта ссылка не поддерживается — на странице нет музыки или видео'],
  [/marked as broken|no working app info/i, 'Сайт сейчас не отдаёт эту страницу — загрузчик для неё сломан'],
  [/confirm your age|age.restricted|inappropriate for some users/i, 'Запись 18+ — без входа в аккаунт её не открыть'],
  [/private|login required|log in|sign in/i, 'Закрытая запись — без входа в аккаунт её не открыть'],
  [/not available in your country|geo.?restrict|blocked it in your country|not made this video available/i, 'Запись недоступна в вашей стране'],
  [/video unavailable|has been removed|no longer available|does not exist|not found|\b404\b/i, 'Запись удалена или недоступна'],
  [/\b429\b|too many requests|rate.?limit/i, 'Сайт временно ограничил запросы — попробуйте через пару минут'],
  [/HTTP Error 403|forbidden/i, 'Сайт временно не пускает запросы — попробуйте через полчаса'],
  [/timed out|timeout/i, 'Сайт долго не отвечает — проверьте интернет и попробуйте ещё раз'],
  [/getaddrinfo|unreachable|connection (refused|reset)|name resolution|Failed to resolve|Failed to establish a new connection|Unable to connect|RemoteDisconnected|ProxyError|WinError 100(5\d|6[0-5])|WinError 1100[1-4]|fetch failed|ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION_\w+|ADDRESS_UNREACHABLE|PROXY_\w+|TUNNEL_\w+|NETWORK_ACCESS_DENIED)/i, 'Нет связи с сайтом — проверьте интернет'],
  [/ERR_TIMED_OUT|AbortError|aborted due to timeout/i, 'Сайт долго не отвечает — проверьте интернет и попробуйте ещё раз'],
  [/requested format is not available|no video formats|no audio/i, 'В этой записи нет звука, который можно взять'],
];
function humanError(e) {
  const msg = String((e && e.message) || e || '');
  const ru = /[а-яё]/i.test(msg);
  // Своё сообщение — по-русски с первого слова: как есть. В чужом (yt-dlp) на русской Windows бывает русский текст
  // ошибки системы («…Failed to establish a new connection: Подключение не установлено…») — раньше из-за него такое
  // показывалось целиком, как есть; теперь разбираем как английское
  if (ru && /^[^a-z]*[а-яё]/i.test(msg)) return msg;
  const hit = ERRS.find(([re]) => re.test(msg));
  return hit ? hit[1] : ru ? msg : `Не получилось: ${msg}`;
}

function flatTrack(e, d) {
  const pthumb = d.thumbnails && d.thumbnails.length ? d.thumbnails.slice(-1)[0].url : '';
  const t = trackFromInfo({ ...e, webpage_url: e.url && e.url.startsWith('http') ? e.url : e.webpage_url || e.url, extractor_key: d.extractor_key });
  if (!t.thumb) t.thumb = (/youtube/i.test(t.source) && e.id) ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : pthumb;
  return t;
}
// Страница, чья картинка нужна: для лайков/треков — профиль (аватарка), для плейлиста — он сам (обложка)
const scPage = u => u.split(/[?#]/)[0].replace(/\/(likes|tracks|reposts|popular-tracks|albums|sets|toptracks)\/?$/, '');
async function resolveScSets(input, d, entries) {
  const out = new Array(entries.length);
  let i = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let k; (k = i++) < entries.length;) {
      const e = entries[k];
      try {
        const p = JSON.parse(await run(['-J', '--flat-playlist', e.url]));
        const tracks = (p.entries || []).filter(Boolean).filter(x => !/\/sets\//.test(x.url || '')).map(x => flatTrack(x, p));
        out[k] = { name: p.title || e.title || 'Плейлист', url: e.url, cover: await require('./meta').soundcloudImage(e.url), tracks };
      } catch { out[k] = null; }
    }
  }));
  const pls = out.filter(p => p && p.tracks.length);
  if (!pls.length) throw new Error('У этого профиля нет открытых плейлистов');
  const seen = new Set(), tracks = [];
  for (const p of pls) for (const t of p.tracks) if (!seen.has(t.id)) { seen.add(t.id); tracks.push(t); }
  const user = (d.title || '').replace(/\s*\(Sets\)$/, '');
  return {
    name: `Плейлисты ${user} (SoundCloud)`, kind: 'playlists', cover: await require('./meta').soundcloudImage(scPage(input)), tracks,
    playlists: pls.map(p => ({ name: p.name, url: p.url, cover: p.cover, ids: p.tracks.map(t => t.id) })),
  };
}

// Поиск по SoundCloud — встроенный поиск yt-dlp (scsearch), один запрос на поиск, без перебора.
// Go+-отрывки и DRM здесь не видны — их, как и раньше, поймает проверка при воспроизведении.
// Ответ yt-dlp на «ytsearchN:…» → треки. clean — без мусора: часовые подборки, «1 hour loop», стримы и
// обрывки короче 45 с (если сам запрос не про подборку)
function ytSearchResult(d, { clean = false, q = '' } = {}) {
  const longOk = LONGFORM.test(q);
  return (d.entries || []).filter(e => e && /^[\w-]{11}$/.test(e.id)) // каналы и плейлисты в выдаче — не песни
    .filter(e => !clean || ((longOk || !(LONGFORM.test(e.title || '') || e.duration > 900)) && !(e.live_status && e.live_status !== 'not_live' && e.live_status !== 'was_live') && !(e.duration && e.duration < 45)))
    .map(e => trackFromInfo({ ...e, webpage_url: `https://www.youtube.com/watch?v=${e.id}`, extractor_key: 'Youtube', thumbnail: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` }));
}
async function searchYouTube(q, n = 15, clean = true) {
  return ytSearchResult(JSON.parse(await run(['-J', '--flat-playlist', `ytsearch${n}:${q}`])), { clean, q });
}

async function searchSoundCloud(q) {
  return scSearchResult(JSON.parse(await run(['-J', '--flat-playlist', `scsearch15:${q}`])), q);
}
function scSearchResult(d, q) {
  const big = e => {
    const th = e.thumbnails || [];
    const pick = th.find(x => x.id === 't500x500') || th.find(x => x.id === 'large') || th[th.length - 1];
    return pick ? pick.url : '';
  };
  const tracks = (d.entries || []).filter(e => e && e.webpage_url).map(e => {
    // track/artist у SoundCloud = полное название и автор загрузки → разбираем «Исполнитель - Название» сами
    const { track, artist, artists, creator, ...rest } = e;
    return trackFromInfo({ ...rest, extractor_key: 'Soundcloud', thumbnail: big(e) });
  });
  return { name: q, kind: 'search', source: 'sc', tracks };
}

// Главная функция: ссылка (или текст для поиска) → { name, tracks[] }
async function resolve(input, opts = {}) {
  input = input.trim();
  if (opts.source === 'ym') {
    const url = 'https://music.youtube.com/search?q='+encodeURIComponent(input)+'&sp=EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D';
    const result = JSON.parse(await run(['-J','--flat-playlist','--playlist-end','30',url]));
    return {name:input,kind:'search',source:'ym',tracks:ytSearchResult(result,{q:input})};
  }
  const pl = input.match(/^(?:(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/)?playlist\/|spotify:playlist:)([A-Za-z0-9]{22})(?:[/?#]|$)/i);
  if (pl && playlistReader) return playlistReader(pl[1]);
  if (/open\.spotify\.com/.test(input)) return resolveSpotify(input);
  if (/tiktok\.com/i.test(input)) input = await expandShort(input);
  if (/tiktok\.com\/music\//i.test(input)) return resolveTikTokSound(input);
  const isUrl = /^https?:\/\//i.test(input);
  if (!isUrl && opts.source === 'sc') return searchSoundCloud(input);
  if (!isUrl) return { name: input, kind: 'search', source: 'yt', tracks: ytSearchResult(JSON.parse(await run(['-J', '--flat-playlist', `ytsearch12:${input}`]))) };
  // Shared song URLs often include the radio or album context.
  const single = /^https?:\/\/music\.youtube\.com\/watch\?/i.test(input) && new URL(input).searchParams.has('v');
  const d = JSON.parse(await run(['-J', '--flat-playlist', ...(single ? ['--no-playlist'] : []), input]));
  if (d._type === 'playlist') {
    let entries = (d.entries || []).filter(Boolean);
    const sc = /soundcloud/i.test(d.extractor_key || '');
    if (sc) {
      const isSet = e => /\/sets\//.test(e.url || '');
      // «soundcloud.com/ник/sets» — все плейлисты пользователя: каждый станет плейлистом
      if (entries.length && entries.every(isSet) && !/\/sets\/[^/?#]+/.test(input)) return resolveScSets(input, d, entries);
      entries = entries.filter(e => !isSet(e)); // в лайках попадаются лайкнутые плейлисты — берём только треки
    }
    const tracks = entries.map(e => flatTrack(e, d));
    // SoundCloud в коротком списке не даёт исполнителя и обложек — их дозаполнит lib/meta.js после показа
    const cover = sc ? await require('./meta').soundcloudImage(scPage(input)) : '';
    const name = (d.title || 'Плейлист').replace(/^(.*) \(Likes\)$/, 'Лайки $1 (SoundCloud)').replace(/^(.*) \(Tracks\)$/, 'Треки $1 (SoundCloud)');
    return { name, kind: 'playlist', tracks, cover };
  }
  return { name: null, kind: 'track', tracks: [trackFromInfo(d)] };
}

// Если трек из Spotify ещё без ссылки — ищем его на YouTube
async function ensureUrl(t) {
  if (t.url) return t.url;
  if (!t.search) throw new Error('У трека нет ссылки');
  const [artist, ...rest] = t.search.split(' - ');
  return findOnYouTube(artist, rest.join(' - '), t.duration);
}

// ── Онлайн-прослушивание ──
// YouTube и прочие сайты с обычным файлом: прямая ссылка, играет сразу.
// SoundCloud (HLS), TikTok (видео): быстро скачиваем звук в кэш и играем оттуда.
const direct = new Map(); // url → { url, headers, until }
const pending = new Map(); // id → идущая закачка в кэш (её .gen — поколение звука, для которого качается)
// Поколение звука трека. Сменили запись («Выбрать другую», замена недоступного — main/core.js dropCache → dropCached) —
// номер растёт. Всё, что начали делать для прежней записи (копия в кэш, файл в библиотеку и для айфона, громкость,
// начало трека в памяти), по готовности выбрасывается: раньше такая копия ложилась под тем же id уже после смены,
// и следующее включение играло прежнюю запись
const soundGens = new Map();
const soundGen = id => soundGens.get(id) || 0;

// Ссылку на один и тот же ролик не узнаём дважды одновременно (заранее + нажали): второй ждёт первого
// Ролик не отдаётся (18+, удалён…) — помним полчаса, чтобы не спрашивать снова
// js — заново и обычным способом (быстрая ссылка без JS-движка не открылась)
const directBusy = new Map(), directBad = new Map();
function directUrl(url, { js = false } = {}) {
  const c = direct.get(url);
  if (!js && c && c.until > Date.now()) return Promise.resolve(c);
  const bad = directBad.get(url);
  if (bad && bad.until > Date.now()) return Promise.reject(bad.err);
  const key = js ? url + '#js' : url;
  if (!directBusy.has(key)) directBusy.set(key, directFresh(url, js).catch(e => {
    if (unavailableKind(e.message)) { directBad.set(url, { err: e, until: Date.now() + 30 * 60e3 }); if (directBad.size > 500) directBad.delete(directBad.keys().next().value); }
    throw e;
  }).finally(() => directBusy.delete(key)));
  return directBusy.get(key);
}
const hasDirect = url => { const c = direct.get(url); return !!(c && c.until > Date.now()); };
const isYT = url => /(^|\.|\/)(youtube\.com|youtu\.be)\//i.test(String(url || ''));
// Ошибка связи (не ответ сайта): не повод считать быстрый способ сломанным
const netErr = e => /abort|timeout|timed out|fetch failed|ERR_|ECONN|ENOTFOUND|EAI_AGAIN|socket|network|нет интернета/i.test(String(e && (e.name + ' ' + e.message)));
// Нет связи (а не ответ сайта «нельзя»): сеть, DNS, время вышло — у fetch, сети Chromium и yt-dlp. Такую ошибку
// окно не считает поводом пропустить трек: через пару секунд пробует тот же ещё раз (src/app/player.js)
const connErr = e => {
  const s = String(e && (e.name + ' ' + e.message));
  if (/HTTP Error \d|ответил \d{3}|\b(403|404|410|429)\b/.test(s)) return false;
  // yt-dlp (Python, urllib3): «Failed to establish a new connection», «Unable to connect to proxy», WinError 10060/10061/10065/11001
  return netErr(e) || /getaddrinfo|Failed to resolve|name resolution|unreachable|connection (refused|reset|aborted)|Failed to establish a new connection|Unable to connect|RemoteDisconnected|ProxyError|WinError 100(5[0-9]|6[0-5])|WinError 1100[1-4]|Нет связи/i.test(s);
};
async function directFresh(url, js = false) {
  // YouTube на компьютере: сначала одним запросом к YouTube (lib/ytplayer.js) — 0,15–0,3 с вместо ~2 с у yt-dlp.
  // 18+ — сразу ответ (yt-dlp тоже не откроет); остальные неудачи — как раньше, yt-dlp
  if (!js && INNERTUBE && isYT(url) && YTP.enabled() && !isDown('YouTube')) {
    try { const r = await YTP.audioUrl(url); YTP.worked(); return keepFresh(url, r); }
    catch (e) {
      if (process.env.LBX_PLAY_LOG) console.log('[play] быстрая ссылка не вышла:', e.name, e.message);
      if (e.definitive) throw e;
      if (!netErr(e) && !e.video) YTP.failed();
    }
  }
  // YouTube: без списка HLS (он не нужен — берём обычный файл) и сначала без JS-движка — так вдвое быстрее
  const args = ['-J', '--no-playlist', ...(isYT(url) ? ['--extractor-args', 'youtube:skip=hls'] : []), '-f', 'bestaudio[protocol^=http][acodec!=none][vcodec=none]/bestaudio[protocol^=http]', url];
  let out = null, fast = false;
  if (!js && isYT(url)) {
    try { out = await run(args, { noJs: true }); fast = true; }
    catch (e) { if (unavailableKind(e.message) || isDown('YouTube')) throw e; }
  }
  if (out == null) out = await run(args);
  const d = JSON.parse(out);
  const f = d.requested_formats ? d.requested_formats[0] : d;
  if (isSC(url) && /preview/.test(f.format_id || '')) throw new Error('SC_PREVIEW: только отрывок');
  if (!f.url || !/^https?$/.test(f.protocol || 'https') || (f.vcodec && f.vcodec !== 'none')) throw new Error('нет прямого файла');
  // живёт ссылка до expire= в ней самой (обычно 6 ч) — берём с запасом
  const exp = +(/[?&]expire=(\d+)/.exec(f.url) || [])[1] * 1000 || 0;
  const r = { url: f.url, headers: f.http_headers || d.http_headers || {}, at: Date.now(), ...(fast ? { fast } : {}), ext: f.ext || '', size: +f.filesize || 0,
    until: exp ? Math.min(exp - 30 * 60e3, Date.now() + 5 * 3600e3) : Date.now() + 3 * 3600e3 };
  return keepFresh(url, r);
}
function keepFresh(url, r) {
  direct.set(url, r);
  if (direct.size > 300) for (const [k, v] of direct) if (v.until < Date.now() || direct.size > 300) direct.delete(k); // старые ссылки — из памяти
  saveDirect();
  return r;
}
// Ссылка не открылась (403 и т. п.): забыть; если её только что дал быстрый способ — засчитать ему неудачу
// (старая могла перестать работать сама: ссылка привязана к адресу, а адрес сменился — VPN, другая сеть)
function directFailed(url, d) { if (d && d.fast === 'it' && Date.now() - (d.at || 0) < 120e3) YTP.failed('media'); forgetDirect(url); }
// Файл по ссылке от быстрого способа пошёл — он работает
function directWorked(d) { if (d && d.fast === 'it') YTP.worked('media'); }
// Готовые ссылки переживают перезапуск программы (файл в кэше), пока не протухли
let directFile = '', directT = 0;
function keepDirect(file) {
  directFile = file;
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) if (v && v.until > Date.now() + 60e3) direct.set(k, v); } catch { }
}
function saveDirect() {
  if (!directFile || directT) return;
  directT = setTimeout(() => {
    directT = 0;
    const o = {}; for (const [k, v] of direct) if (v.until > Date.now()) o[k] = v;
    try { fs.writeFileSync(directFile + '.tmp', JSON.stringify(o)); fs.renameSync(directFile + '.tmp', directFile); } catch { }
  }, 2000);
}

// SoundCloud Go+: без подписки отдаётся только 30-секундный отрывок (формат *_preview) — его не берём
const isSC = url => /soundcloud\.com/i.test(String(url || ''));
const audioFormat = url => isSC(url) ? 'bestaudio[format_id!*=preview]/best[format_id!*=preview]' : 'bestaudio/best';
const scPreviewErr = (url, e) => (isSC(url) && /requested format is not available/i.test(e.message) ? new Error('SC_PREVIEW: только отрывок') : e);

// Почему трек не играет: 'drm' | 'preview' | 'age' | 'geo' | 'gone' | null (null — временная беда: сеть, 403/429)
function unavailableKind(msg) {
  msg = String(msg || '');
  if (/DRM protected/i.test(msg)) return 'drm';
  // 18+ на YouTube без входа не отдаётся — берём другую загрузку того же трека (lyric video, Topic, перезалив)
  if (/confirm your age|age.restricted|inappropriate for some users/i.test(msg)) return 'age';
  if (/SC_PREVIEW/.test(msg)) return 'preview';
  if (/not available (in your country|from your location)|geo.?restrict|blocked it in your country|not made this video available/i.test(msg)) return 'geo';
  if (/HTTP Error 404|video unavailable|this (video|track) is not available|has been removed|no longer available|does not exist|private|copyright|terminated|account.*(closed|suspended)/i.test(msg)) return 'gone';
  return null;
}

// Проверка трека без скачивания: { ok, duration } или ошибка (для бережной проверки SoundCloud)
async function probe(url) {
  const d = JSON.parse(await run(['-J', '--no-playlist', url], { timeout: 60000 }));
  const fm = (d.formats || []).map(f => String(f.format_id || ''));
  if (isSC(url) && fm.length && fm.every(x => /preview/.test(x))) throw new Error('SC_PREVIEW: только отрывок');
  return { ok: true, duration: Math.round(d.duration || 0) };
}

// Кандидаты на замену с YouTube: [{ url, title, channel, duration, thumb }]
async function youtubeCandidates(q, n = 8) {
  const d = JSON.parse(await run(['-J', '--flat-playlist', `ytsearch${n}:${q}`]));
  return (d.entries || []).filter(e => e && e.id).map(e => ({
    url: `https://www.youtube.com/watch?v=${e.id}`, title: e.title || '', channel: e.channel || e.uploader || '',
    duration: Math.round(e.duration || 0), thumb: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
  }));
}

// Готовый файл трека в кэше. Только «<id>.<звук>» целиком: обрывки yt-dlp (.part, .part-Frag3, .temp.m4a)
// не считаются, и пока трек ещё качается — тоже нет (иначе сыграет кусочек и перескочит)
const AUDIO_EXT = /^(opus|m4a|mp3|ogg|oga|webm|flac|aac|mp4|wav)$/i;
// Что лежит в папке кэша. Раньше папка читалась целиком на каждый вопрос «есть ли трек в кэше?» — а спрашиваем
// о каждом треке на экране и в очереди (тысячи файлов × сотни треков). Теперь список живёт несколько секунд;
// свои изменения (скачали в кэш, почистили) сбрасывают его сразу, а исчезнувший без нас файл — при первом же вопросе
const LIST_MS = 5000;
const listings = new Map(); // папка → { at, map: id → имя файла }
function listing(dir) {
  let l = listings.get(dir);
  if (!l || Date.now() - l.at > LIST_MS) {
    const map = new Map();
    let names = [];
    try { names = fs.readdirSync(dir); } catch { }
    for (const n of names) { const k = n.indexOf('.'); if (k > 0 && AUDIO_EXT.test(n.slice(k + 1)) && !map.has(n.slice(0, k))) map.set(n.slice(0, k), n); }
    l = { at: Date.now(), map };
    listings.set(dir, l);
  }
  return l.map;
}
const forgetListing = dir => { listings.delete(dir); };
function findCached(dir, id) {
  if (!isId(id)) return null; // id — часть имени файла: «../» и прочее сюда не пускаем
  const n = listing(dir).get(id);
  if (!n) return null;
  const f = path.join(dir, n);
  if (fs.existsSync(f)) return f;
  forgetListing(dir); // удалили не мы — перечитаем
  return null;
}
const cacheFile = (dir, id) => (pending.has(id) ? null : findCached(dir, id));

const forgetDirect = url => { direct.delete(url); saveDirect(); };

// Звук трека сменился: копию в кэше — убрать, номер поколения — дальше. Идущую закачку не ждём: она сама увидит
// новый номер и свой файл выбросит (fetchToCache)
function dropCached(dir, id) {
  if (!isId(id)) return;
  soundGens.set(id, soundGen(id) + 1);
  forgetListing(dir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { }
  for (const n of names) if (n.startsWith(id + '.') && AUDIO_EXT.test(n.slice(id.length + 1))) try { fs.rmSync(path.join(dir, n), { force: true }); } catch { }
  forgetListing(dir);
}

// Трек целиком в кэш. YouTube — сам файл по прямой ссылке (её обычно уже узнали, пока трек начинал играть):
// без второго разбора страницы и без запуска yt-dlp — 1–2 с вместо 4–7. Не открылась — yt-dlp, как раньше.
// SoundCloud (HLS, куски по 10 с) — yt-dlp по 4 куска сразу: в 1,3–3 раза быстрее, чем по одному
function fetchToCache(url, dir, id) {
  if (!isId(id)) return Promise.reject(new Error('Нет такого трека'));
  const gen = soundGen(id), before = pending.get(id);
  if (before && before.gen === gen) return before; // та же запись уже качается — общий результат
  if (!before) { const have = cacheFile(dir, id); if (have) return Promise.resolve(have); }
  fs.mkdirSync(dir, { recursive: true });
  const p = (async () => {
    // Ещё качается копия прежней записи: временные файлы у них общие — ждём, пока она закончится (и выбросит себя)
    if (before) { await before.catch(() => { }); forgetListing(dir); const have = findCached(dir, id); if (have) return have; }
    const got = await (async () => {
      if (HTTP_FILES && isYT(url)) {
        let d = null;
        try { d = await directUrl(url); await directToFile(d, path.join(dir, id)); forgetListing(dir); const f = findCached(dir, id); if (f) return f; }
        catch (e) { if (e.status && d) directFailed(url, d); if (unavailableKind(e.message)) throw e; }
      }
      await run(['--no-playlist', '-f', audioFormat(url), '-x', ...(isSC(url) ? ['-N', '4'] : []), '-o', path.join(dir, `${id}.%(ext)s`), url], { timeout: 600000 })
        .catch(e => { throw scPreviewErr(url, e); });
      forgetListing(dir);
      return findCached(dir, id) || Promise.reject(new Error('Файл не появился в кэше'));
    })();
    // Пока качали, запись сменили: это звук прежней — под этим id ему не место (пока закачка числится идущей,
    // cacheFile его никому не отдаёт)
    if (soundGen(id) !== gen) { try { fs.rmSync(got, { force: true }); } catch { } forgetListing(dir); throw staleErr(); }
    return got;
  })().finally(() => { if (pending.get(id) === p) pending.delete(id); });
  p.gen = gen;
  pending.set(id, p);
  return p;
}
// Работа для прежней записи трека больше не нужна (поколение сменилось) — не ошибка, о ней не сообщаем
const staleErr = () => Object.assign(new Error('Запись трека сменилась — прежняя не нужна'), { stale: true });

// ── Файл по прямой ссылке ──
// Сеть: в Electron — сеть Chromium (main/stream.js: прокси системы, общие соединения), в проверках — обычный fetch
const HTTP_FILES = INNERTUBE;
let http = (u, o) => fetch(u, o);
const useFetch = fn => { http = fn; YTP.useFetch(fn); YTS.useFetch(fn); };
const CHUNK = 10 * 1048576; // кусками по 10 МБ, как yt-dlp: без Range YouTube отдаёт со скоростью воспроизведения
const STALL_MS = 20000;
// d — прямая ссылка ({ url, headers, size }) → файл file (докачивает с места обрыва, до 3 раз)
const drop = r => { try { if (r && r.body) r.body.cancel().catch(() => { }); } catch { } }; // тело ответа не нужно — отпустить соединение
async function httpToFile(d, file, { onProgress = null, signal = null } = {}) {
  const out = fs.openSync(file, 'w');
  let pos = 0, total = +d.size || 0, stalls = 0, lastPct = -1;
  try {
    while (!total || pos < total) {
      if (signal && signal.aborted) throw cancelled();
      const ac = new AbortController();
      let idle = setTimeout(() => ac.abort(), STALL_MS);
      const onAbort = () => ac.abort();
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const before = pos;
      let done = false;
      try {
        const end = total ? Math.min(total, pos + CHUNK) - 1 : pos + CHUNK - 1;
        const r = await http(d.url, { headers: { ...(d.headers || {}), Range: `bytes=${pos}-${end}` }, signal: ac.signal, credentials: 'omit' });
        if (r.status === 416 && pos > 0 && !total) { drop(r); break; } // длина была неизвестна — дошли до конца
        if (r.status !== 206 && !(r.status === 200 && pos === 0)) { drop(r); throw Object.assign(new Error(`Сайт ответил ${r.status}`), { status: r.status }); }
        const cr = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || '');
        if (cr) total = +cr[1]; else if (r.status === 200) total = +r.headers.get('content-length') || 0;
        done = r.status === 200; // отдал целиком одним ответом
        const rd = r.body.getReader();
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          fs.writeSync(out, value);
          pos += value.length;
          clearTimeout(idle); idle = setTimeout(() => ac.abort(), STALL_MS);
          const pct = total ? Math.floor(pos / total * 100) : 0;
          if (onProgress && pct !== lastPct) { lastPct = pct; onProgress(pct); }
        }
      } catch (e) {
        if (signal && signal.aborted) throw cancelled();
        if (e.status || pos === before || ++stalls > 3) throw e; // ошибка сайта или совсем ничего не пришло
        continue; // оборвалось посередине — дальше с того же места
      } finally { clearTimeout(idle); if (signal) signal.removeEventListener('abort', onAbort); }
      if (done) break;
      if (pos === before) { // пустой ответ
        if (!total) break; // длина неизвестна — это конец
        if (++stalls > 3) throw new Error('Сайт не отдаёт файл');
      }
    }
    if (total && pos !== total) throw new Error('Файл скачался не целиком');
    return pos;
  } finally { fs.closeSync(out); }
}
// Прямая ссылка → готовый файл base.<opus|m4a|mp3|…> без перекодирования: webm (Opus) → ogg/opus, как yt-dlp -x;
// m4a — обычный mp4 с оглавлением в начале (так его перематывает и айфон). Без ffmpeg — как пришло (webm тоже играет).
// Обрывки (*.part) убирает trimCache
async function directToFile(d, base, opts = {}) {
  const src = d.ext || (/mime=audio%2Fwebm/.test(d.url) ? 'webm' : /mime=audio%2Fmp4/.test(d.url) ? 'm4a' : '');
  if (!/^(webm|m4a|mp4|mp3|opus|ogg)$/.test(src)) throw new Error('непонятный формат: ' + src);
  const ext = src === 'webm' ? 'opus' : src === 'mp4' ? 'm4a' : src;
  const raw = base + '.dl.part', mux = base + '.mux.part';
  try {
    await httpToFile(d, raw, opts);
    directWorked(d);
    if (opts.signal && opts.signal.aborted) throw cancelled();
    let ok = false;
    if (ext === 'opus' || ext === 'm4a') {
      ok = await ff(['-i', raw, '-vn', '-map', '0:a:0', '-c:a', 'copy', ...(ext === 'm4a' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'opus']), mux]).then(() => true, () => false);
    }
    // не вышло пересобрать (нет ffmpeg) — как пришло: webm остаётся webm
    const final = base + '.' + (ok || ext !== 'opus' ? ext : 'webm');
    fs.rmSync(final, { force: true }); // Windows не переименовывает поверх
    fs.renameSync(ok ? mux : raw, final);
    return final;
  } finally { for (const f of [raw, mux]) try { fs.rmSync(f, { force: true }); } catch { } }
}
// Обрывки скачивания в библиотеку (main/downloads.js качает в своё временное имя .lbx-<id>…): программу закрыли
// посреди скачивания — убрать. Только свои имена и только старше olderMs (сейчас такой файл точно не пишется:
// зависшее скачивание прерывается через 20 с)
function sweepStaging(dir, olderMs = 10 * 60e3) {
  let n = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!/^\.lbx-[\w-]+\.(dl\.part|mux\.part|opus|m4a|webm|mp3|ogg)$/.test(f)) continue;
      const p = path.join(dir, f);
      try { if (Date.now() - fs.statSync(p).mtimeMs > olderMs) { fs.rmSync(p, { force: true }); n++; } } catch { }
    }
  } catch { }
  return n;
}
// Для айфона: звук AAC (m4a) прямо от YouTube в файл dst — без перекодирования на компьютере. null — так не вышло
// (не YouTube, быстрый способ выключен, нет такого формата): тогда как раньше, с перекодированием
async function m4aToFile(url, dst, opts = {}) {
  if (!(HTTP_FILES && isYT(url) && YTP.enabled())) return null;
  const key = url + '#m4a';
  let d = direct.get(key);
  if (!d || d.until <= Date.now()) {
    try { d = await YTP.audioUrl(url, { want: 'm4a' }); YTP.worked(); keepFresh(key, d); }
    catch (e) { if (!e.definitive && !e.video && !netErr(e)) YTP.failed(); return null; } // как у ссылки для компьютера
  }
  try {
    const f = await directToFile(d, dst.replace(/\.m4a$/, ''), opts);
    if (!/\.m4a$/.test(f)) { fs.rmSync(f, { force: true }); return null; }
    return f;
  } catch (e) { if (e.cancelled) throw e; if (e.status) directFailed(key, d); else forgetDirect(key); return null; }
}

// Держим кэш в пределах лимита — удаляем самые старые файлы
// Папки внутри (кэш телефона) не трогаем; файлы, которые сейчас качаются, — тоже. Ошибки не выпускаем:
// раньше одна ошибка здесь ломала включение всех треков, которых ещё нет в кэше
function trimCache(dir, maxBytes) {
  try {
    if (!fs.existsSync(dir)) return;
    const files = [];
    for (const n of fs.readdirSync(dir)) {
      if (pending.has(n.split('.')[0]) || /\.json$/.test(n)) continue; // свои заметки (найденное на YouTube, цифры) — не звук
      try { const p = path.join(dir, n), s = fs.statSync(p); if (s.isFile()) files.push({ p, size: s.size, t: Math.max(s.atimeMs, s.mtimeMs) }); } catch { }
    }
    files.sort((a, b) => b.t - a.t);
    const rm = f => { try { fs.rmSync(f.p, { force: true }); } catch { } };
    // обрывки прерванных загрузок старше часа
    for (const f of files) if (/\.(part|ytdl|tmp)$|\.part-Frag\d+$/.test(f.p) && Date.now() - f.t > 3600e3) { rm(f); f.size = 0; }
    let sum = 0;
    for (const f of files) { sum += f.size; if (sum > maxBytes) rm(f); }
  } catch (e) { console.error('trimCache', e.message); }
  forgetListing(dir);
}

// ── Скачивание в библиотеку ──
const safe = s => require('./util').fileName(s); // и для Windows: без «CON», точек в конце и т. п.

// Имя файла «Артист - Название»; чужой файл с таким же именем не перезаписываем. Имена, под которые сейчас идёт
// скачивание, заняты, хотя файла ещё нет (reserved): фоновая очередь качает по три сразу, и два разных трека
// с одинаковым «Артист - Название» раньше писали в один файл: второй затирал первый, а оба трека смотрели на него
const reserved = new Set(); // папка/имя без расширения
function libraryName(t, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const base = safe(t.artist ? `${t.artist} - ${t.title}` : t.title) || t.id;
  const names = fs.readdirSync(dir);
  const busy = name => reserved.has(path.join(dir, name)) || names.some(n => n.startsWith(name + '.'));
  for (const name of [base, `${base} [${t.id.slice(0, 6)}]`, `${base} [${t.id}]`]) if (!busy(name)) return name;
  return `${base} [${t.id}-${Date.now().toString(36)}]`;
}
// Файлы, которые yt-dlp создаёт под именем name: «name.m4a», «name.f251.webm.part», «name.cover.jpg», «name.temp.m4a»,
// «name.m4a.part-Frag3». Но не чужой «name. Brightside.m4a»: раньше уборка по префиксу при отмене скачивания
// «A - Mr» сносила готовый файл «A - Mr. Brightside»
const OWN_REST = /^(?:f[\w-]+\.)?(?:temp\.|cover\.)?[a-z0-9]{2,5}(?:\.(?:part|ytdl))?(?:-Frag\d+(?:\.part)?)?$/i;
const ownFile = (n, name) => n.startsWith(name + '.') && OWN_REST.test(n.slice(name.length + 1));
// Трек уже лежит в кэше прослушивания — не качаем заново, а копируем (теги и обложку ставит вызывающий).
// move — переносим (файл качали ради библиотеки; другой диск — копия, потом удаляем из кэша)
function saveFromCache(t, src, dir, { move = false } = {}) {
  const dst = path.join(dir, libraryName(t, dir) + path.extname(src));
  if (move) {
    try { fs.renameSync(src, dst); forgetListing(path.dirname(src)); return dst; } catch { }
  }
  fs.copyFileSync(src, dst);
  if (move) { try { fs.rmSync(src, { force: true }); } catch { } forgetListing(path.dirname(src)); }
  return dst;
}

// Сторож скачивания: yt-dlp (и его ffmpeg) могут повиснуть — тогда без него трек навсегда занимал одно из двух мест
// в очереди. Нет вывода 5 минут (прогресс идёт каждую секунду, перекодирование длинного микса — около минуты)
// или скачивание идёт дольше часа — останавливаем; недокачанные обрывки убираем
const DL_STALL_MS = 5 * 60e3, DL_MAX_MS = 60 * 60e3;
const cancelled = () => Object.assign(new Error('Скачивание отменено'), { cancelled: true });
function download(t, url, dir, onProgress, { signal, stallMs = DL_STALL_MS, maxMs = DL_MAX_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(cancelled());
    const name = libraryName(t, dir), slot = path.join(dir, name);
    reserved.add(slot); // до конца скачивания имя никому другому не достанется
    const args = [...BASE_ARGS.filter(a => a !== '--no-progress'), '--newline', '--no-playlist',
      '-f', audioFormat(url), '-x', ...(isSC(url) ? ['-N', '4'] : []), '--write-thumbnail', '--convert-thumbnails', 'jpg',
      '-o', path.join(dir, `${name}.%(ext)s`), '-o', `thumbnail:${path.join(dir, `${name}.cover.%(ext)s`)}`,
      '--print', 'after_move:filepath', '--', url];
    const p = CP.apply(spawn(YTDLP, args, { windowsHide: true, env: CHILD_ENV }));
    let out = '', err = '', stopped = null, idle = null;
    // Остановить: процесс — убить, а обрывки «<имя>.…» убрать, когда он закроется (имя своё — libraryName)
    const stop = e => { if (stopped) return; stopped = e; clearTimeout(idle); clearTimeout(cap); try { p.kill(); } catch { } };
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => stop(new Error('Скачивание зависло — 5 минут без ответа, остановлено')), stallMs); };
    const cap = setTimeout(() => stop(new Error('Скачивание шло дольше часа — остановлено')), maxMs);
    const onAbort = () => stop(cancelled());
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    kick();
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); // путь с русскими буквами может прийти двумя кусками
    p.stdout.on('data', d => {
      kick();
      out += d;
      const m = String(d).match(/(\d+(?:\.\d+)?)%/);
      if (m && onProgress) onProgress(+m[1]);
    });
    p.stderr.on('data', d => { kick(); err += d; });
    p.on('error', e => { clearTimeout(idle); clearTimeout(cap); reserved.delete(slot); if (signal) signal.removeEventListener('abort', onAbort); reject(e); });
    p.on('close', async code => {
      clearTimeout(idle); clearTimeout(cap);
      if (signal) signal.removeEventListener('abort', onAbort);
      try {
        if (stopped) {
          try { for (const n of fs.readdirSync(dir)) if (ownFile(n, name)) fs.rmSync(path.join(dir, n), { force: true }); } catch { }
          return reject(stopped);
        }
        const file = out.trim().split('\n').reverse().map(l => l.trim()).find(l => l && !l.startsWith('[') && fs.existsSync(l));
        if (code !== 0 || !file) return reject(scPreviewErr(url, new Error(cleanErr(err) || 'Не удалось скачать')));
        const cover = path.join(dir, `${name}.cover.jpg`);
        await tag(file, fs.existsSync(cover) ? cover : null, t).catch(() => { });
        try { for (const n of fs.readdirSync(dir)) if (n.startsWith(name + '.cover.') && ownFile(n, name)) fs.rmSync(path.join(dir, n), { force: true }); } catch { }
        resolve(file);
      } finally { reserved.delete(slot); }
    });
  });
}

// ffmpeg с потолком по времени (иначе зависший процесс держит трек навсегда) и без неограниченного stderr
function ff(args, timeout = 180e3) {
  return new Promise((res, rej) => {
    const p = CP.apply(spawn(require('./bins').FFMPEG, ['-v', 'error', '-y', ...args], { windowsHide: true }));
    let err = ''; const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } rej(new Error('ffmpeg не уложился в ' + Math.round(timeout / 1000) + ' с')); }, timeout);
    p.stderr.on('data', d => { if (err.length < 65536) err += d; });
    p.on('error', e => { clearTimeout(t); rej(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? res() : rej(new Error(err.trim() || 'ffmpeg ' + code)); });
  });
}

// Заменить файл результатом из временной папки, ничего не теряя при сбое: копируем рядом с целью (та же файловая
// система), потом подменяем одним rename. Оборвалось копирование или не хватило места — исходный файл как был,
// а вызвавший увидит ошибку. Раньше писали прямо поверх единственной копии: сбой в момент записи портил музыку.
function commitFile(stage, target) {
  const dir = path.dirname(target), name = path.basename(target);
  const tmp = path.join(dir, '.' + name + '.' + process.pid + '.lbx-tmp');
  const bak = path.join(dir, '.' + name + '.' + process.pid + '.' + Date.now() + '.lbx-bak'); // уникальное имя: не затираем чужую/свою прежнюю копию
  // сначала полная копия рядом (та же файловая система); кончилось место на полпути — обрывок не оставляем
  try { fs.copyFileSync(stage, tmp); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { } throw e; }
  try { fs.renameSync(tmp, target); return target; } // обычный случай: атомарная подмена
  catch (e) {
    if (!['EEXIST', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e.code)) { fs.rmSync(tmp, { force: true }); throw e; }
  }
  // Windows: цель занята (плеер, антивирус). Отводим старый файл в сторону — он остаётся целым, а не удаляется
  fs.renameSync(target, bak);
  try { fs.renameSync(tmp, target); }
  catch (e) {
    try { fs.renameSync(bak, target); } catch { } // вернуть как было; не вышло — старый файл лежит в bak
    fs.rmSync(tmp, { force: true });
    throw Object.assign(e, { backup: fs.existsSync(bak) ? bak : null });
  }
  fs.rmSync(bak, { force: true });
  return target;
}
const metaEsc = v => String(v).replace(/[\\=;#\n]/g, c => (c === '\n' ? '\\\n' : '\\' + c));

// Чистые теги «артист / название» и квадратная обложка внутри файла
async function tag(file, coverSrc, t) {
  const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lbx-'));
  try {
    const ext = path.extname(file).slice(1).toLowerCase();
    let cover = null;
    if (coverSrc) {
      cover = path.join(tmpDir, 'cover.jpg');
      await ff(['-i', coverSrc, '-vf', "crop='min(iw,ih)':'min(iw,ih)',scale='min(800,iw)':-2", '-q:v', '3', cover]).catch(() => { cover = null; });
    }
    const tags = { title: t.title, artist: t.artist || '', album: t.album || '', comment: t.url || '' };
    if (cover && (ext === 'opus' || ext === 'ogg')) {
      // В Ogg обложка — это тег METADATA_BLOCK_PICTURE (FLAC picture block в base64)
      const img = fs.readFileSync(cover), mime = Buffer.from('image/jpeg');
      const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
      tags.METADATA_BLOCK_PICTURE = Buffer.concat([u32(3), u32(mime.length), mime, u32(0), u32(0), u32(0), u32(0), u32(0), u32(img.length), img]).toString('base64');
    }
    const meta = path.join(tmpDir, 'meta.txt');
    fs.writeFileSync(meta, ';FFMETADATA1\n' + Object.entries(tags).filter(([, v]) => v).map(([k, v]) => `${k}=${metaEsc(v)}`).join('\n') + '\n');
    const out = path.join(tmpDir, 'out.' + ext);
    const pic = cover && !(ext === 'opus' || ext === 'ogg');
    const args = ['-i', file, ...(pic ? ['-i', cover] : []), '-f', 'ffmetadata', '-i', meta, '-map', '0:a', ...(pic ? ['-map', '1:v'] : []),
      '-c', 'copy', '-map_metadata', pic ? '2' : '1', '-map_metadata:s:a', (pic ? '2' : '1') + ':g',
      ...(pic ? ['-disposition:v:0', 'attached_pic'] : []), ...(ext === 'mp3' ? ['-id3v2_version', '3'] : []), out];
    await ff(args);
    commitFile(out, file);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
}

// Only accepts a freshly downloaded library copy, never a playback cache file.
async function convertDownload(file,format,track,cover) {
  const codecs = new Map([
    ['mp3',['libmp3lame','-b:a','320k']], ['m4a',['aac','-b:a','256k']],
    ['opus',['libopus','-b:a','160k']], ['flac',['flac']], ['wav',['pcm_s16le']]
  ]);
  const codec=codecs.get(format);
  if (!codec || path.extname(file).toLowerCase()==='.'+format) return file;
  const stage=fs.mkdtempSync(path.join(path.dirname(file),'.lyrics-convert-'));
  const tmp=path.join(stage,'audio.'+format);
  const target=file.slice(0,-path.extname(file).length)+'.'+format;
  try {
    await ff(['-nostdin','-i',file,'-map','0:a:0','-vn','-map_metadata','0','-c:a',...codec,tmp],600000);
    if (cover && format!=='wav') await tag(tmp,cover,track).catch(()=>{});
    await fs.promises.copyFile(tmp,target,fs.constants.COPYFILE_EXCL);
    await fs.promises.unlink(file);
    return target;
  } finally { fs.rmSync(stage,{recursive:true,force:true}); }
}

module.exports = { convertDownload, resolveSpotify, setPlaylistReader: fn => { playlistReader=fn; }, connErr, libraryName, _ownFile: ownFile, _reserved: reserved, commitFile, sweepStaging, useFetch, directFailed, directWorked, directToFile, httpToFile, m4aToFile, isYT, withEnd, forgetListing, plainTitle, findOnYouTubeAll, keepDirect, hasDirect, isDown, resetDown, ytSearchResult, searchYouTube, searchSoundCloud, scSearchResult, LONGFORM, onError, selfUpdate, unavailableKind, probe, youtubeCandidates, findOnYouTube, isSC, saveFromCache, humanError, run, trackFromInfo, splitTitle, tag, forgetDirect, resolve, ensureUrl, directUrl, fetchToCache, cacheFile, trimCache, soundGen, dropCached, staleErr, download, idOf, YTDLP };
