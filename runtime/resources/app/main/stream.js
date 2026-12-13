// Звук трека: для окна (lbx://app/track/<id>?s=<сеанс>) и для телефона (файлом).
// Порядок: скачанный файл → кэш → начало трека, подкачанное заранее (lib/headstream.js), + остальное с сайта →
// прямая ссылка с сайта (копия в фоне ложится в кэш) → подкачка в кэш. Что выбрали на первый запрос сеанса —
// оттуда же и все его следующие куски (sessions).
// Недоступный трек (DRM, отрывок, удалён…) — тот же трек с YouTube (main/unavailable.js).
'use strict';
const { ipcMain, net, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const R = require('../lib/resolve');
const HS = require('../lib/headstream');
const { lib, send, CACHE, S, tempTracks, settings } = require('./core');
const U = require('./unavailable');
const META = require('./meta');

const MIME = { opus: 'audio/ogg', ogg: 'audio/ogg', oga: 'audio/ogg', webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', flac: 'audio/flac', wav: 'audio/wav' };
const UI = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png' };

// Отдать файл с поддержкой перемотки (Range)
function serveFile(file, req, types = MIME) {
  const size = fs.statSync(file).size;
  const type = types[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
  const m = (req.headers.get('range') || '').match(/bytes=(\d*)-(\d*)/);
  if (!m) {
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  }
  let start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
  let end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } }); // «bytes=100-50» — не ошибка программы, а плохой запрос
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
    status: 206,
    headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
  });
}

// Песня из каталога/Spotify → видео на YouTube (запоминаем, запасные при 18+ — lib/ytfind.js)
const FIND = require('../lib/ytfind').makeFinder({
  file: path.join(CACHE, 'ytfound.json'), R,
  onUrl: (t, url) => { if (lib.data.tracks[t.id]) { lib.update(t.id, { url }); send('track:changed', lib.data.tracks[t.id]); } },
  // трек из Spotify, которого нет на YouTube, — в «Недоступные»
  onMissing: (t, e) => { if (U.NOT_FOUND.test(e.message) && lib.data.tracks[t.id]) { lib.update(t.id, { unavail: 'nf', unavailAt: Date.now() }); send('track:changed', t); } },
});
const { trackUrl, directFor } = FIND;
R.keepDirect(path.join(CACHE, 'direct.json')); // готовые ссылки переживают перезапуск, пока не протухли
// Ссылки на звук YouTube и сами файлы — сетью Chromium (прокси системы, HTTP/2, общие соединения), визитка YouTube —
// в кэше (lib/ytplayer.js); заранее, чтобы первое же нажатие не ждало её
R.useFetch((u, o) => net.fetch(u, o));
require('../lib/ytplayer').keepVisitor(path.join(CACHE, 'yt-visitor.json'));
const YT_ORIGIN = require('../lib/ytplayer').ORIGIN;
setTimeout(() => { if (S.online) { preconnect(YT_ORIGIN); require('../lib/ytplayer').visitor().catch(() => { }); } }, 2500);
// Соединение заранее (TLS через VPN — это 0,3–0,5 с): с YouTube — когда на экране песни, с сервером, где лежит звук, —
// когда ссылка уже известна. Нажали — звук пошёл без рукопожатий. Одно и то же — не чаще раза в 20 с
const preconnected = new Map();
function preconnect(u) {
  try {
    const o = new URL(u).origin;
    if (Date.now() - (preconnected.get(o) || 0) < 20000) return;
    preconnected.set(o, Date.now());
    if (preconnected.size > 50) preconnected.delete(preconnected.keys().next().value);
    session.defaultSession.preconnect({ url: o, numSockets: 1 });
  } catch (e) { require('../lib/warn').warn('stream:preconnect', e); }
}

// Запрос к сайту со звуком: ждём ответа не дольше 20 с. Тело (сам звук) идёт потом сколько угодно — его не обрываем
async function fetchHead(url, headers, ms = 20000) {
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
  try { return await net.fetch(url, { headers, signal: ac.signal }); } finally { clearTimeout(tm); }
}

const PLAY_LOG = !!process.env.LBX_PLAY_LOG; // время включения трека — в журнал (замеры)

// ── Начало трека заранее (lib/headstream.js) ──
// Навели мышь, песня первая в списке на экране или следующая в очереди — её первые ~320 КБ ложатся в память.
// Нажали — первые 15–20 с звучат из памяти сразу, а остальное с сайта уже в пути (через VPN — это 0,3–1 с).
const heads = new HS.Heads(), headBusy = new Map();
function warmHead(t) {
  if (!t || !S.online || heads.get(t.id) || !needsNet(t)) return null;
  if (headBusy.has(t.id)) return headBusy.get(t.id);
  if (headBusy.size >= 3) return null; // провели мышью по списку — не больше трёх сразу
  const gen = R.soundGen(t.id); // запись сменят, пока качаем, — это начало уже не той записи (headOk)
  const p = (async () => {
    const pr = await directFor(t, { quiet: true });
    preconnect(pr.d.url);
    // Срок — на всё чтение, а не только на заголовки: тело, которое перестало приходить (VPN отвалился), иначе
    // висело бы вечно, и этот трек потом 2,5 с ждали бы при каждом включении, а три такие — и прогрев встал бы совсем
    const ac = new AbortController(), tm = setTimeout(() => { try { ac.abort(); } catch { } }, 15000);
    try {
      const r = await net.fetch(pr.d.url, { headers: { ...pr.d.headers, Range: `bytes=0-${HS.HEAD_BYTES - 1}` }, signal: ac.signal });
      if (r.status !== 206 && r.status !== 200) { try { r.body && r.body.cancel(); } catch { } if (r.status === 403 || r.status === 410) R.directFailed(pr.url, pr.d); return; }
      const total = HS.totalOf(r), type = r.headers.get('content-type') || '';
      const buf = await HS.readUpTo(r, HS.HEAD_BYTES);
      if (!total || !buf.length || buf.length > total) return;
      R.directWorked(pr.d);
      heads.set(t.id, { buf, total, type, url: pr.url, d: pr.d, gen, until: Math.min(pr.d.until || Infinity, Date.now() + 3 * 3600e3) });
    } finally { clearTimeout(tm); }
  })().catch(e => { if (e.name !== 'AbortError' && !R.unavailableKind(e.message)) require('../lib/warn').warn('stream:head', e); }).finally(() => headBusy.delete(t.id)); // недоступный и свой срок — не ошибка
  headBusy.set(t.id, p);
  return p;
}
// Остальное после головы: та же ссылка; протухла (403/410) — новая на ту же страницу (не на нынешнюю запись трека:
// её могли сменить посреди песни), и только если файл тот же (та же длина) — иначе склейка двух разных файлов была
// бы испорченным звуком
async function restOf(t, h, from, to) {
  const ask = d => fetchHead(d.url, { ...d.headers, Range: `bytes=${from}-${to}` });
  // Именно этот кусок и именно из этого файла: иначе на стыке головы и остального байты бы повторились или пропали
  const ok = r => {
    if (r.status !== 206) return false;
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(r.headers.get('content-range') || '').trim());
    return !!m && +m[1] === from && +m[2] === to && (m[3] === '*' || +m[3] === h.total);
  };
  let r = await ask(h.d);
  if (ok(r)) return r;
  try { r.body && r.body.cancel(); } catch { }
  R.directFailed(h.url, h.d);
  const d = await R.directUrl(h.url);
  r = await ask(d);
  if (ok(r)) { h.d = d; return r; }
  try { r.body && r.body.cancel(); } catch { }
  heads.dropIf(t.id, h);
  throw new Error(`Продолжение трека не открылось (${r.status})`);
}
// ── Сеанс плеера: один источник байтов от первого запроса до последнего ──
// Окно ставит каждому включению трека свой адрес: …/track/<id>?s=<сеанс> (src/app/player.js trackSrc), а Chromium
// потом дозапрашивает его кусками (Range) — при перемотке и после обрыва. Источники одного трека побайтно разные:
// с сайта WebM или m4a идёт как есть, а копия в кэше перепакована (Ogg; m4a — с оглавлением в начале, lib/resolve.js
// directToFile). Раньше трек начинал играть с сайта, через пару секунд в кэш ложилась копия, и перемотка получала
// куски уже из неё: не те байты (звук ломался, трек «обрывался») или 416 за концом файла покороче. Так же — если посреди
// песни докачался файл в библиотеку. Теперь сеанс до конца берёт куски оттуда же, откуда начал; копию в кэше
// и скачанный файл берёт следующее включение
const sessions = new Map(); // `${id}#${s}` → { file } | { net: { url, d, total, type, head } }
const SESSIONS = 16; // начало в памяти у сеанса — до 320 КБ: всего не больше ~5 МБ
function keepSession(key, s) {
  sessions.delete(key); sessions.set(key, s);
  while (sessions.size > SESSIONS) sessions.delete(sessions.keys().next().value);
  return s;
}
// Сеанс больше не может отдать свои байты (файл удалили, сайт отдаёт уже другой файл): окно начнёт новый сеанс
// с того же места (main/window.js: как обрыв связи)
const retryErr = msg => Object.assign(new Error(msg), { retry: true });
async function fromSession(t, s, req) {
  if (s.file) {
    if (fs.existsSync(s.file)) return serveFile(s.file, req);
    throw retryErr('Файл трека пропал посреди песни');
  }
  const n = s.net, range = req.headers.get('range');
  const pl = n.head && HS.plan(range, n.head); // снова с начала — оно у сеанса в памяти
  if (pl) return new Response(HS.body(n.head, pl, (from, to) => restOf(t, n.head, from, to)), { status: pl.status, headers: HS.headers(n.head, pl) });
  const m = /^bytes=(\d+)-/.exec(String(range || '').trim());
  if (m && +m[1] >= n.total) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${n.total}` } });
  const ask = d => fetchHead(d.url, { ...d.headers, ...(range ? { Range: range } : {}) });
  const same = r => (r.ok || r.status === 206) && HS.totalOf(r) === n.total; // тот же файл: та же длина
  let d = n.head ? n.head.d : n.d, r = await ask(d);
  if (!same(r)) {
    try { r.body && r.body.cancel(); } catch { }
    // ссылка протухла — новая на ту же страницу сеанса (не на нынешнюю трека: запись могли сменить посреди песни)
    R.directFailed(n.url, d);
    d = await R.directUrl(n.url);
    r = await ask(d);
    if (!same(r)) { try { r.body && r.body.cancel(); } catch { } throw retryErr(`Сайт отдаёт уже другой файл трека (${r.status})`); }
    if (n.head) n.head.d = d; else n.d = d;
  }
  const h = new Headers();
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers.get(k)) h.set(k, r.headers.get(k));
  if (!h.get('accept-ranges')) h.set('accept-ranges', 'bytes');
  return new Response(r.body, { status: r.status, headers: h });
}
// Начало в памяти годится: та же запись (адрес страницы и поколение звука — lib/resolve.js soundGen) и не протухло
const headOk = (t, h) => !!h && h.gen === R.soundGen(t.id) && (!(t.alt || t.url) || HS.forSource(h, t.alt || t.url));
// Копия целиком — в кэш, в фоне. Запись сменили, пока ждали, — копировать уже нечего (это была бы прежняя запись)
function copyToCache(id, url, gen, ms = 0) {
  const go = () => {
    if (R.soundGen(id) !== gen) return;
    R.fetchToCache(url, CACHE, id).then(() => { R.trimCache(CACHE, settings().cacheLimitMb * 1048576); require('./loudness').cached(id); }).catch(() => { });
  };
  if (ms) setTimeout(go, ms); else go();
}
// again — запись сменили, пока качали прежнюю в кэш (её копия выбросила себя): отдаём уже новую, один раз
async function serveTrack(id, req, sid = '', again = false) {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) return new Response('нет такого трека', { status: 404 });
  const key = sid ? `${id}#${sid}` : '';
  const ses = key && sessions.get(key);
  if (ses) return fromSession(t, keepSession(key, ses), req);
  const keep = s => { if (key) keepSession(key, s); };
  if (t.file && fs.existsSync(t.file)) { keep({ file: t.file }); return serveFile(t.file, req); }
  if (t.unavail && !t.alt) return new Response('трек недоступен', { status: 410 });
  const cached = R.cacheFile(CACHE, id);
  if (cached) { fs.utimesSync(cached, new Date(), fs.statSync(cached).mtime); keep({ file: cached }); return serveFile(cached, req); }
  const gen = R.soundGen(id);
  // Начало уже в памяти — сразу из неё. Подкачивается прямо сейчас — подождать (оно впереди нового запроса).
  // Спрашивают не начало (перемотка) — ждать незачем: из головы такой ответ всё равно не собрать
  const rng = String(req.headers.get('range') || '').trim(), atStart = !rng || /^bytes=0-/.test(rng);
  // Запись сменили («Выбрать другую»), пока начало лежало в памяти или качалось, — это начало прежней: не играем
  let h = heads.get(id);
  const stale = () => { if (h && !headOk(t, h)) { heads.drop(id); h = null; } };
  stale();
  if (!h && atStart && headBusy.has(id)) {
    await Promise.race([headBusy.get(id), new Promise(r => setTimeout(r, 2500))]);
    h = heads.get(id); stale();
  }
  const pl = h && HS.plan(req.headers.get('range'), h);
  if (pl) {
    if (PLAY_LOG) console.log(`[play] ${id} из памяти: ${h.buf.length} из ${h.total} байт, ${req.headers.get('range') || 'без Range'}`);
    copyToCache(id, h.url, gen, 2000); // чуть позже: сначала сеть нужна продолжению
    keep({ net: { url: h.url, total: h.total, type: h.type, head: h } });
    return new Response(HS.body(h, pl, (from, to) => restOf(t, h, from, to)), { status: pl.status, headers: HS.headers(h, pl) });
  }
  const t0 = Date.now();
  let url = await trackUrl(t);
  try {
    const p = await directFor(t, { race: true }); url = p.url;
    const range = req.headers.get('range');
    const head = d => fetchHead(d.url, { ...d.headers, ...(range ? { Range: range } : {}) });
    const t1 = Date.now();
    let d = p.d, r = await head(d);
    if (PLAY_LOG) console.log(`[play] ${id} ссылка ${t1 - t0} мс (${p.d.fast || 'yt-dlp'}), сайт ответил ${r.status} за ${Date.now() - t1} мс, ${range || 'без Range'}`);
    // ссылка из запаса (заранее или до перезапуска) могла протухнуть или смениться сеть, а быстрая (без JS-движка)
    // могла не открыться — узнаём заново обычным способом, один раз
    if (r.ok || r.status === 206) R.directWorked(d);
    else if (d.fast || Date.now() - (d.at || 0) > 60e3) { try { r.body && r.body.cancel(); } catch { } R.directFailed(url, d); d = await R.directUrl(url, { js: true }); r = await head(d); }
    if (r.ok || r.status === 206) {
      const h = new Headers();
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers.get(k)) h.set(k, r.headers.get(k));
      if (!h.get('accept-ranges')) h.set('accept-ranges', 'bytes');
      // Пока слушаем — в фоне кладём копию в кэш, чтобы в следующий раз не зависеть от ссылки
      copyToCache(id, url, gen);
      const total = HS.totalOf(r);
      if (total) keep({ net: { url, d, total, type: r.headers.get('content-type') || '' } });
      return new Response(r.body, { status: r.status, headers: h });
    }
    R.forgetDirect(url);
  } catch (e) {
    if (U.canReplace(t, R.unavailableKind(e.message))) return fallbackTrack(t, e, req, sid);
    // Нет связи: подкачка в кэш упрётся в то же самое, только позже (замер: ещё ~1 мин тишины до ошибки) — сразу
    // ошибка; окно через 2 с попробует ещё раз само (main/window.js track:error, src/app/player.js)
    if (R.connErr(e)) throw e;
    /* иначе нет прямого файла — качаем в кэш */
  }
  send('track:buffering', { id });
  let file;
  try { file = await R.fetchToCache(url, CACHE, id); }
  catch (e) {
    if (e.stale && !again) return serveTrack(id, req, sid, true);
    if (e.stale || !U.canReplace(t, R.unavailableKind(e.message))) throw e;
    return fallbackTrack(t, e, req, sid);
  }
  if (!t.duration && lib.data.tracks[id]) META.fillDurations([id]).catch(() => { });
  R.trimCache(CACHE, settings().cacheLimitMb * 1048576);
  require('./loudness').cached(id);
  keep({ file });
  return serveFile(file, req);
}
async function fallbackTrack(t, e, req, sid = '') {
  const kind = R.unavailableKind(e.message);
  await U.replaceUnavailable(t.id, kind);
  if (kind !== 'age') send('toast', { text: `Трек ${U.REASON[kind]} — играю его же с YouTube` }); // 18+ — молча, просто играет
  return serveTrack(t.id, req, sid);
}

// Файл трека на этом компьютере (для телефона): скачанный → кэш → скачать в кэш (с заменой недоступных с YouTube)
async function localFile(id, again = false) {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) throw new Error('Нет такого трека');
  if (t.file && fs.existsSync(t.file)) return t.file;
  const c = R.cacheFile(CACHE, id);
  if (c) { fs.utimesSync(c, new Date(), fs.statSync(c).mtime); return c; }
  if (!S.online) throw new Error('На компьютере нет интернета, а трек не скачан');
  if (t.unavail && !t.alt) throw new Error('Трек недоступен — замену можно выбрать в «Недоступных»');
  const url = await trackUrl(t);
  try { const f = await R.fetchToCache(url, CACHE, id); R.trimCache(CACHE, settings().cacheLimitMb * 1048576); return f; }
  catch (e) {
    if (e.stale && !again) return localFile(id, true); // запись сменили, пока копировали прежнюю, — копируем новую
    const kind = R.unavailableKind(e.message);
    if (!U.canReplace(t, kind)) throw e;
    await U.replaceUnavailable(id, kind);
    return localFile(id);
  }
}

// Файл трека, который уже есть на этом компьютере (скачанный или в кэше), — без сети; иначе null
function localNow(id) {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) return null;
  if (t.file && fs.existsSync(t.file)) return t.file;
  return R.cacheFile(CACHE, id) || null;
}
// Для айфона: звук AAC (m4a) сразу от YouTube в файл out (lib/resolve.js m4aToFile) или null — тогда как раньше
async function quickM4a(id, out) {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t || !S.online || (t.unavail && !t.alt)) return null;
  return R.m4aToFile(await trackUrl(t, { quiet: true }), out);
}

// Файл со звуком трека для обработки (эффекты, Shazam, распознавание слов): скачанный → из кэша → подкачать в кэш
async function audioSource(t) {
  if (t.file && fs.existsSync(t.file)) return t.file;
  const c = R.cacheFile(CACHE, t.id);
  if (c) return c;
  send('toast', { text: 'Сначала подкачиваю трек…' });
  // запись сменили, пока копировали прежнюю, — копируем новую (один раз)
  return R.fetchToCache(await trackUrl(t), CACHE, t.id).catch(async e => { if (!e.stale) throw e; return R.fetchToCache(await trackUrl(t), CACHE, t.id); });
}

// Заранее узнаём прямую ссылку (или кладём в кэш), чтобы трек включался без паузы
// soft — навели мышь: не больше двух таких сразу (провели мышью по списку — не запускаем десяток поисков).
// full — следующий трек в очереди (и в «Моей волне»): пока играет текущий, он целиком ложится в кэш, и переключение
// получается мгновенным — без ожидания сайта, даже с перемоткой. Одна такая загрузка за раз; при новом следующем
// старая не обрывается (докачается и пригодится), но новые не копятся
let softBusy = 0, fullBusy = 0;
const needsNet = t => t && !(t.file && fs.existsSync(t.file)) && !R.cacheFile(CACHE, t.id) && !(t.unavail && !t.alt);
ipcMain.handle('track:prefetch', async (_e, id, soft = false, full = false) => {
  if (!S.online) return;
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!needsNet(t) || (soft && softBusy >= 2)) return;
  if (soft) softBusy++;
  try {
    if (soft) preconnect(YT_ORIGIN);
    const url = await trackUrl(t, { quiet: true });
    const ok = await directFor(t, { quiet: true }).then(p => { if (soft) preconnect(p.d.url); return true; }, e => (soft || R.unavailableKind(e.message) ? false : R.fetchToCache(url, CACHE, id).then(() => false))); // SoundCloud (HLS) — в кэш
    if (ok) warmHead(t); // и начало трека — в память: нажмут — заиграет сразу
    if (ok && full && settings().preloadNext !== false && fullBusy < 1) {
      fullBusy++;
      R.fetchToCache(url, CACHE, id).then(() => { R.trimCache(CACHE, settings().cacheLimitMb * 1048576); require('./loudness').cached(id); }, () => { })
        .finally(() => { fullBusy--; }); // запись сменят, пока качается, — копия выбросит себя сама (lib/resolve.js soundGen)
    }
  } catch (e) { require('../lib/warn').warn('stream:soft', e); } finally { if (soft) softBusy--; }
});
// Песни на экране (исполнитель, альбом, поиск): первые 5 — ищем на YouTube и узнаём ссылку на звук (видео 18+
// отсеиваются заранее), с их серверами открываем соединение, а у первых трёх ещё и начало звука — в память
// (warmHead): нажали — заиграло сразу.
// По 2 сразу; новый экран — старый список бросаем
let warmGen = 0;
ipcMain.handle('track:warm', async (_e, ids, nDirect = 5) => {
  if (!S.online || !Array.isArray(ids)) return;
  const gen = ++warmGen;
  const list = ids.slice(0, 5).map(id => lib.data.tracks[id] || tempTracks.get(id)).filter(needsNet);
  if (list.length) preconnect(YT_ORIGIN);
  let k = 0;
  const work = async () => {
    for (let i; gen === warmGen && (i = k++) < list.length;) {
      try { if (i < nDirect) { const p = await directFor(list[i], { quiet: true }); preconnect(p.d.url); if (i < 3) warmHead(list[i]); } else await trackUrl(list[i], { quiet: true }); } catch { }
    }
  };
  await Promise.all([work(), work()]);
});

// Через Object.assign, а не «module.exports = …»: части ссылаются друг на друга, и так ссылки не теряются
Object.assign(module.exports, { MIME, UI, serveFile, trackUrl, serveTrack, localFile, localNow, quickM4a, audioSource });
