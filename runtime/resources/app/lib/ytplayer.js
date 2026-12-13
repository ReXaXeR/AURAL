// Ссылка на звук YouTube без yt-dlp: один запрос innertube /player от имени приложения YouTube для Apple Vision Pro
// (клиент visionos — им же пользуется yt-dlp, когда у него нет JS-движка: ссылки работают без расшифровки подписи
// и отдаются на полной скорости). yt-dlp на то же тратит ~2,2 с (запуск 0,7 с + страница ролика 1,2 с + запрос),
// здесь — 0,15–0,3 с. Нужна «визитка» посетителя (visitorData — как кука у браузера, без неё YouTube просит
// «докажите, что не робот»): берём у YouTube один раз и помним 12 ч (файл в кэше — переживает перезапуск).
// Не вышло (YouTube что-то поменял, ролик 18+, не пускает) — lib/resolve.js спрашивает yt-dlp, как раньше;
// три неудачи подряд — час не пробуем. Только на компьютере: на телефоне ссылки достаёт NewPipe (android/).
'use strict';
const fs = require('fs');

// Как в yt-dlp (yt_dlp/extractor/youtube/_base.py, INNERTUBE_CLIENTS['visionos']); поменяют там — поменять и здесь
const CLIENT = {
  clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  osName: 'visionOS', osVersion: '26.5.23O471',
};
const CLIENT_ID = '101';
const WEB_VERSION = '2.20260708.00.00';
// Заголовок для самих файлов со звуком (googlevideo) — обычный Chrome, как у yt-dlp
const DL_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
// Для проверок в окне (tests/smoke.js, сценарий fast): свой «YouTube» на 127.0.0.1 — LBX_YT_API=http://127.0.0.1:порт/…/
const API = /^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.LBX_YT_API || '') ? process.env.LBX_YT_API : 'https://www.youtube.com/youtubei/v1/';
const ORIGIN = new URL(API).origin; // и заголовок Origin — свой (сетью Chromium запрос «с чужого сайта» шёл бы с проверкой CORS)
const VISITOR_MS = 12 * 3600e3, OFF_MS = 3600e3, TIMEOUT_MS = 5000;

let http = (u, o) => fetch(u, o);
const useFetch = fn => { http = fn; }; // в Electron — сеть Chromium (main/stream.js): прокси системы, HTTP/2, общие соединения

// ── Визитка посетителя ──
let VD = { data: '', at: 0 }, vdFile = '', vdBusy = null;
function keepVisitor(file) {
  vdFile = file;
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof j.data === 'string' && j.data && Date.now() - j.at < VISITOR_MS) VD = { data: j.data, at: j.at }; } catch { }
}
function visitor(force = false) {
  if (!force && VD.data && Date.now() - VD.at < VISITOR_MS) return Promise.resolve(VD.data);
  if (!vdBusy) vdBusy = (async () => {
    const r = await http(API + 'visitor_id?prettyPrint=false', {
      method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'User-Agent': DL_UA, 'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': WEB_VERSION, Origin: ORIGIN },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: WEB_VERSION, hl: 'en', timeZone: 'UTC', utcOffsetMinutes: 0 } } }),
    });
    if (!r.ok) throw new Error(`YouTube ответил ${r.status}`);
    const j = await r.json();
    const d = j && j.responseContext && j.responseContext.visitorData;
    if (typeof d !== 'string' || !d) throw new Error('YouTube не дал visitorData');
    VD = { data: d, at: Date.now() };
    if (vdFile) try { fs.writeFileSync(vdFile + '.tmp', JSON.stringify(VD)); fs.renameSync(vdFile + '.tmp', vdFile); } catch { }
    return d;
  })().finally(() => { vdBusy = null; });
  return vdBusy;
}

async function player(id, vd) {
  const r = await http(API + 'player?prettyPrint=false', {
    method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', 'User-Agent': CLIENT.userAgent, 'X-YouTube-Client-Name': CLIENT_ID, 'X-YouTube-Client-Version': CLIENT.clientVersion, Origin: ORIGIN, 'X-Goog-Visitor-Id': vd },
    body: JSON.stringify({
      context: { client: { ...CLIENT, hl: 'en', timeZone: 'UTC', utcOffsetMinutes: 0 } }, videoId: id,
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } }, contentCheckOk: true, racyCheckOk: true,
    }),
  });
  if (!r.ok) throw Object.assign(new Error(`YouTube ответил ${r.status}`), { status: r.status });
  return r.json();
}

// Ссылка на файл — только https (и свой тестовый сервер на 127.0.0.1 — для проверок)
const okUrl = u => typeof u === 'string' && (/^https:\/\//.test(u) || /^http:\/\/127\.0\.0\.1:\d+\//.test(u));
// Лучший звук из ответа. want: 'best' — Opus (как bestaudio у yt-dlp), 'm4a' — AAC (играет везде, и на айфоне).
// Без «сжатой динамики» (DRC) и без чужой озвучки, если есть обычная
function rank(f, want) {
  const opus = /opus/.test(f.mimeType), aac = /mp4a/.test(f.mimeType);
  let s = (+f.averageBitrate || +f.bitrate || 0) / 1000;
  if (want === 'm4a') { if (!aac) return -Infinity; } else s += opus ? 1000 : aac ? 500 : 0;
  if (f.isDrc || /drc/i.test(f.xtags || '')) s -= 5000;
  if (f.audioTrack && f.audioTrack.audioIsDefault === false) s -= 20000;
  return s;
}
function pick(pr, id, want = 'best') {
  const st = (pr && pr.playabilityStatus) || {};
  if (st.status !== 'OK') {
    const why = [st.reason, ...(Array.isArray(st.messages) ? st.messages : [])].filter(x => typeof x === 'string').join(' ') || String(st.status || 'нет ответа');
    // 18+: без входа не отдаёт ни один способ — так и говорим (lib/resolve.js unavailableKind → «age»), yt-dlp не спрашиваем
    if (st.status === 'LOGIN_REQUIRED' && /confirm your age|inappropriate/i.test(why)) throw Object.assign(new Error('Sign in to confirm your age: ' + why), { definitive: true });
    // «не робот» — не пускают нас (способ не работает); остальное (удалён, закрыт, не в этой стране) — дело в самом
    // ролике: точную причину скажет yt-dlp, а быстрый способ тут ни при чём (video — предохранителю не в счёт)
    if (/not a bot/i.test(why)) throw Object.assign(new Error('YouTube: ' + why), { bot: true });
    throw Object.assign(new Error('YouTube: ' + why), { video: true });
  }
  const vd = pr.videoDetails || {};
  if (vd.videoId && vd.videoId !== id) throw new Error('YouTube ответил про другой ролик');
  if (vd.isLive) throw new Error('прямой эфир'); // эфир — только HLS, его разбирает yt-dlp
  const all = ((pr.streamingData && pr.streamingData.adaptiveFormats) || []).filter(f => f && okUrl(f.url) && /^audio\//.test(f.mimeType || ''));
  const best = all.map(f => ({ f, s: rank(f, want) })).filter(x => x.s > -Infinity).sort((a, b) => b.s - a.s)[0];
  if (!best) throw new Error('нет прямого файла');
  const f = best.f;
  const exp = +(/[?&]expire=(\d+)/.exec(f.url) || [])[1] * 1000 || 0;
  return {
    url: f.url, headers: { 'User-Agent': DL_UA }, at: Date.now(), fast: 'it', itag: f.itag, ext: /webm/.test(f.mimeType) ? 'webm' : /mp4/.test(f.mimeType) ? 'm4a' : 'audio',
    size: +f.contentLength || 0, duration: Math.round((+f.approxDurationMs || 0) / 1000),
    until: exp ? Math.min(exp - 30 * 60e3, Date.now() + 5 * 3600e3) : Date.now() + 3 * 3600e3,
  };
}

// ── Предохранитель: YouTube поменял что-то — не тратим время на заведомо неудачный запрос ──
// Отдельно — ответы /player ('api') и сами ссылки ('media': бывает, что /player отвечает, а файлы по его ссылкам
// не открываются): три неудачи подряд в любом из двух — час не пробуем
const fails = { api: 0, media: 0 };
let offUntil = 0;
const enabled = () => Date.now() >= offUntil;
function failed(kind = 'api') { if (++fails[kind] >= 3) { offUntil = Date.now() + OFF_MS; fails.api = fails.media = 0; } }
function worked(kind = 'api') { fails[kind] = 0; }

const ytId = u => (String(u || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/|music\.youtube\.com\/watch\?(?:.*&)?v=)([\w-]{11})(?![\w-])/) || [])[1] || null;

// Прямая ссылка на звук ролика: { url, headers, until, fast: 'it', itag, ext, size } или ошибка (.definitive — 18+)
async function audioUrl(idOrUrl, { want = 'best' } = {}) {
  const id = /^[\w-]{11}$/.test(idOrUrl) ? idOrUrl : ytId(idOrUrl);
  if (!id) throw new Error('не ролик YouTube');
  let vd = await visitor();
  let pr = await player(id, vd);
  try { return pick(pr, id, want); }
  catch (e) {
    if (!e.bot) throw e;
    vd = await visitor(true); // визитка устарела (или другой адрес VPN) — новая, и ещё раз
    pr = await player(id, vd);
    return pick(pr, id, want);
  }
}

module.exports = { ORIGIN, audioUrl, pick, rank, visitor, keepVisitor, useFetch, enabled, failed, worked, ytId, CLIENT, DL_UA,
  _reset: () => { VD = { data: '', at: 0 }; fails.api = fails.media = 0; offUntil = 0; vdFile = ''; } };
