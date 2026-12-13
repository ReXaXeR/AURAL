// Мелочи, нужные в разных местах (и в проверках tests/ — здесь нет зависимостей от Electron).
'use strict';

const net = require('net'), dns = require('dns'); // проверка адресов (isPrivateIp/publicUrl)

// Обычная веб-ссылка (http/https). Только такие открываем в браузере: file:, javascript:, ms-settings: и прочие — нет
function isWebUrl(u) {
  try { const x = new URL(String(u)); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; }
}

// Сравнение версий «0.2.10» и «0.2.9»: −1, 0, 1. Лишние части и «-beta» не учитываем
function cmpVersion(a, b) {
  const pa = String(a || '0').split(/[.-]/).map(x => parseInt(x, 10) || 0), pb = String(b || '0').split(/[.-]/).map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Имя файла или папки, которое примет и Windows: без \ / : * ? " < > |, без точек и пробелов в конце,
// не «CON», «AUX», «NUL», «PRN», «COM1»…, «LPT1»… (в том числе «con.opus»). Node создаёт такие имена как есть,
// а Проводник потом не может их ни открыть, ни удалить. max — длина без расширения; '' — если ничего не осталось
function fileName(s, max = 120) {
  let n = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, max);
  n = n.replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(n)) n = '_' + n;
  return n;
}

// ── То, что пришло с другого устройства (телефон, синхронизация, перенос, сохранённая очередь) ──
// id трека, плейлиста, умного плейлиста — только буквы, цифры, «_» и «-» (свои мы такими и делаем: sha1, «p…», «s…», «b-…»).
// id попадает в имена файлов (кэш, текст песни, перекодированное для айфона), в адреса и в разметку — поэтому
// чужой id с «../», кавычкой или «<» не пускаем никуда
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// «__proto__», «constructor», «prototype» выглядят как обычный id, но в словаре треков ({}) это не запись, а
// изменение прототипа: чужой id из телефонного запроса правил Object.prototype всего главного процесса
const BAD_ID = new Set(['__proto__', 'constructor', 'prototype']);
const isId = v => typeof v === 'string' && ID_RE.test(v) && !BAD_ID.has(v);
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const BAD_KEY = new Set(['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
const LOCAL_FIELDS = new Set(['file', 'dlError', 'dlFailAt', 'dlFails']); // путь к файлу и ошибки скачивания — у каждого устройства свои
// Строка в разумных пределах (без управляющих символов, кроме перевода строки и табуляции)
const str = (v, n) => String(v == null ? '' : v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, n);
// Трек → безопасная копия или null (не годится). Простые поля разумного размера; ссылки (url, alt, thumb) — только
// http(s): url уходит в yt-dlp, thumb — в скачивание обложки; путь к файлу (file) — никогда
function cleanTrack(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t) || !isId(t.id)) return null;
  const o = {};
  for (const k of Object.keys(t)) {
    if (!KEY_RE.test(k) || BAD_KEY.has(k) || LOCAL_FIELDS.has(k)) continue;
    const v = t[k];
    if (typeof v === 'string') o[k] = str(v, 4000);
    else if (typeof v === 'number') { if (Number.isFinite(v)) o[k] = v; }
    else if (typeof v === 'boolean') o[k] = v;
    else if (v && typeof v === 'object') { try { const j = JSON.stringify(v); if (j.length <= 65536) o[k] = JSON.parse(j); } catch { } }
  }
  for (const k of ['url', 'alt', 'thumb']) if (k in o && o[k] !== '' && !isWebUrl(o[k])) { if (k === 'url') o.url = ''; else delete o[k]; }
  if ('parent' in o && !isId(o.parent)) delete o.parent;
  if (typeof o.title !== 'string') o.title = '';
  return o;
}
// Ответ «ссылка → треки» (link:add с готовым resolved): треки, плейлисты профиля, обложка, адрес
function cleanResolved(r) {
  r = r && typeof r === 'object' ? r : {};
  const web = v => (isWebUrl(v) ? str(v, 2000) : '');
  return {
    name: str(r.name, 300), kind: str(r.kind, 40), source: str(r.source, 40), url: web(r.url), cover: web(r.cover),
    tracks: (Array.isArray(r.tracks) ? r.tracks : []).slice(0, 10000).map(cleanTrack).filter(Boolean),
    ...(Array.isArray(r.playlists) ? { playlists: r.playlists.slice(0, 500).filter(p => p && typeof p === 'object').map(p => ({ name: str(p.name, 300), ids: (Array.isArray(p.ids) ? p.ids : []).filter(isId), cover: web(p.cover), url: web(p.url) })) } : {}),
  };
}

// Тело ответа, но не больше max байт (обложка, обновление): огромный ответ чужого сервера не займёт память и диск
async function readCapped(r, max) {
  const big = () => new Error('Ответ слишком большой');
  if (+(r.headers.get('content-length') || 0) > max) throw big();
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel().catch(() => { }); throw big(); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

// ── Адреса, которые нельзя запрашивать с компьютера по просьбе телефона ──
// Телефон присылает адрес обложки, компьютер его скачивает. Без проверки подключённый телефон мог бы читать
// через приложение любые службы домашней сети и сам компьютер (роутер, принтер, localhost). Разрешаем только
// настоящие публичные адреса: http(s), имя резолвится в публичные IP, после перехода по редиректу — ещё раз.
// ::ffff:a.b.c.d или ::ffff:xxxx:yyyy → обычный IPv4 (или null)
const mappedV4 = s => {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (m) return m[1];
  const h = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
  if (!h) return null;
  const hi = parseInt(h[1], 16), lo = parseInt(h[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
};
const isPrivateIp = ip => {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0 && +ip.split('.')[2] === 0) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return true;
    if (/^f[cd]/.test(s)) return true;            // fc00::/7
    if (/^fe[89ab]/.test(s)) return true;         // link-local
    // адрес IPv4 внутри IPv6 (::ffff:127.0.0.1, но и ::ffff:7f00:1 — браузер приводит к такой записи):
    // проверяем вложенный адрес, иначе внутренние адреса проходят насквозь
    const v4 = mappedV4(s);
    return v4 ? isPrivateIp(v4) : false;
  }
  return true; // не адрес вовсе — не пускаем
};
async function publicUrl(u) {
  let url; try { url = new URL(String(u || '')); } catch { throw new Error('Плохой адрес картинки'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Только http(s)');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (isPrivateIp(host)) throw new Error('Внутренний адрес не запрашиваем'); return url.href; }
  if (/^(localhost|.*\.local|.*\.internal|.*\.lan|.*\.home|.*\.arpa)$/i.test(host) || !host.includes('.')) throw new Error('Внутреннее имя не запрашиваем');
  let addrs = [];
  try { addrs = await dns.promises.lookup(host, { all: true }); } catch { throw new Error('Не нашёлся адрес картинки'); }
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('Внутренний адрес не запрашиваем');
  return url.href;
}

module.exports = { isPrivateIp, publicUrl, isWebUrl, cmpVersion, sleep, fileName, isId, ID_RE, LOCAL_FIELDS, cleanTrack, cleanResolved, str, readCapped };
