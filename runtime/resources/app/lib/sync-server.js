// Тестовый сервер общей библиотеки (прототип «одна библиотека на нескольких устройствах», lib/sync.js hubServe).
// Только для проверки на тестовых данных: слушает лишь 127.0.0.1 (телефон по Wi-Fi до него не достанет; эмулятор —
// через adb reverse), в приложение Linkbox не встроен, папку с library.json (данные Linkbox) не берёт.
// Протокол — как у компьютера для телефона (lib/phone.js, android/js/sync.js, lib/sync-client.js):
//   GET /api/sync — отпечаток; POST /api/sync { view } или { delta } — свести и вернуть итог; 409 — базы дельты нет
//   (устройство пришлёт всё); 401 — устройство не знаем. Ключ устройства — Cookie lbxt=… или Authorization: Bearer ….
//   Связка телефона — как QR-код компьютера: ссылка http://127.0.0.1:порт/t/<код> (одноразовый код, pair());
//   GET /api/transfer/<код> — что в хранилище (для вопроса «Связать?»), POST /api/link/<код> { name, debug } — ключ
//   и hub: true; без debug: true (обычная сборка) — отказ, и сама сборка такую связку не примет. Ключи и коды в папке —
//   только sha256.
// Хранит в папке: hub.json — состояние (joinF) и базы дельты каждого устройства; devices.json — устройства; pairs.json —
// коды связки. devices.json и pairs.json можно менять командой (tools/sync-server.js), пока сервер работает: он их
// перечитывает. Запросы сводятся по одному (между чтением и записью состояния нет ожидания), запись — через .tmp и rename.
// Файлы — только для владельца: на Linux и macOS права 0600 (папка 0700), на Windows — список доступа (lib/owner-only.js).
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const SY = require('./sync');
const OWN = require('./owner-only');

const NAME = 'Тестовое хранилище';
const PAIR_MS = 15 * 60e3;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const readJson = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return def; throw e; } };
// closed — папка хранилища закрыта целиком (Windows, checkDir): новый файл в ней и так только для владельца.
// Иначе на Windows закрываем сам файл — до записи, чтобы ключи ни на миг не лежали в открытом файле
function writeJson(f, v, closed = false) {
  const tmp = f + '.tmp';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    if (!closed) OWN.restrict(tmp);
    fs.writeFileSync(fd, JSON.stringify(v));
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, f);
}
// Что хранилище само кладёт в папку: по этому видно, что папка его, а не чья-то с другими файлами
const HUB_FILE = /^(hub\.json|devices\.json|pairs\.json|revoked|(hub|devices|pairs)\.json\.tmp)$/;
// Папка хранилища. Windows: закрыть её целиком (0700 там не действует) — новую или где только файлы хранилища;
// чужую папку с другими файлами не трогаем, тогда закрывается каждый файл (writeJson). true — закрыта целиком
function checkDir(dir) {
  if (!dir) throw new Error('Нужна папка хранилища (--dir)');
  if (fs.existsSync(path.join(dir, 'library.json'))) throw new Error(`В ${dir} лежит library.json — это папка Linkbox, а не тестового хранилища`);
  const made = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!OWN.WIN) return false;
  const whole = made || (fs.readdirSync(dir).every(n => HUB_FILE.test(n)) ? dir : '');
  if (whole) OWN.restrict(whole, { dir: true });
  return !!whole;
}
// Файл, который может поменять и команда: перечитывается, если поменялся на диске
function shared(file, def, closed) {
  let v = null, mt = -1;
  const stamp = () => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  return {
    get() { const m = stamp(); if (m !== mt) { v = readJson(file, def()); mt = m; } return v; },
    put(x) { v = x; writeJson(file, x, closed); mt = stamp(); },
  };
}

// Хранилище в папке dir: state, базы, устройства, коды связки. now() — часы (для проверок)
function openHub(dir, { now = () => Date.now() } = {}) {
  const closed = checkDir(dir);
  const F = { hub: path.join(dir, 'hub.json'), devices: path.join(dir, 'devices.json'), pairs: path.join(dir, 'pairs.json') };
  let H = readJson(F.hub, { v: 1, state: null, bases: {} });
  const persist = next => { writeJson(F.hub, next, closed); H = next; };
  const D = shared(F.devices, () => ({ v: 1, devices: {} }), closed), P = shared(F.pairs, () => ({ v: 1, codes: {} }), closed);
  // Отзыв не перезаписывает общий список токенов: отдельная постоянная метка сразу видна работающему серверу.
  const deniedDir = path.join(dir, 'revoked');
  const validId = id => /^d[0-9a-f]{12}$/.test(id);
  const revoked = id => {
    if (!validId(id)) return true;
    try { fs.lstatSync(path.join(deniedDir, id)); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  };
  const hub = {
    name: NAME,
    listDevices() { return Object.values(D.get().devices).map(({ id, name, at }) => ({ id, name, at, revoked: revoked(id) })); },
    revoke(id) {
      if (!validId(id) || !Object.values(D.get().devices).some(d => d.id === id)) throw new Error('Неизвестное устройство');
      fs.mkdirSync(deniedDir, { recursive: true, mode: 0o700 });
      try { fs.writeFileSync(path.join(deniedDir, id), '', { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    },
    get state() { return H.state; },
    // Первое объединение (lib/sync-preview.js firstMerge) → начальное состояние; только в пустое хранилище
    seed(state) {
      if (H.state) throw new Error('Хранилище уже не пустое');
      if (!state || typeof state.tracks !== 'object' || !Array.isArray(state.playlists)) throw new Error('Это не состояние хранилища');
      persist({ ...H, state });
    },
    addDevice(name) {
      const token = crypto.randomBytes(32).toString('hex'), id = 'd' + crypto.randomBytes(6).toString('hex');
      const d = D.get();
      d.devices[sha(token)] = { id, name: String(name || 'Устройство').slice(0, 60), at: now() };
      D.put(d);
      return { id, token };
    },
    device(token) { const dev = token && D.get().devices[sha(token)]; return dev && !revoked(dev.id) ? dev : null; },
    // Одноразовый код связки (действует 15 минут) → код
    pair() {
      const code = crypto.randomBytes(24).toString('base64url'), p = P.get(), t = now();
      for (const [k, x] of Object.entries(p.codes)) if (!(x.until > t)) delete p.codes[k];
      p.codes[sha(code)] = { until: t + PAIR_MS };
      P.put(p);
      return code;
    },
    paired: code => { const x = P.get().codes[sha(code)]; return !!x && x.until > now(); },
    // Связать устройство по коду (код больше не действует) → { token, id, name, hub } или null
    link(code, name) {
      if (!hub.paired(code)) return null;
      const p = P.get(); delete p.codes[sha(code)]; P.put(p);
      return { ...hub.addDevice(name), name: NAME, hub: true };
    },
    // Что в хранилище — как перенос с компьютера (lib/phone.js exportLib): для вопроса «Связать?» на телефоне
    summary() {
      const v = SY.clean(H.state ? SY.visibleF(H.state) : {});
      return { linkbox: 1, from: NAME, at: now(), tracks: v.order.map(id => v.tracks[id]),
        playlists: v.playlists.map(p => ({ id: p.gid, name: p.name, tracks: p.tracks })) };
    },
    hash() { return H.state ? SY.hash(SY.clean(SY.visibleF(H.state))) : ''; },
    // Один запрос устройства: → { status, body }
    serve(dev, body) {
      // Повторная проверка после асинхронного чтения тела запроса.
      if (!dev || revoked(dev.id)) return { status: 401, body: { error: 'Устройство не подключено' } };
      const at = now();
      // Не позволяем старой полной копии восстановить истёкшие удаления. Это не 409:
      // обычная попытка клиента заменить дельту полным снимком не означает согласия на сверку.
      const last = H.lastSync?.[dev.id] ?? dev.at;
      if (!Number.isFinite(last) || at < last || at - last > 180 * 864e5) {
        return { status: 412, body: { error: 'Нужна сверка старой библиотеки. Автоматический обмен остановлен.', reviewRequired: true } };
      }
      const bases = [...(H.bases[dev.id] || [])];
      const r = SY.hubServe(H.state, body, bases, at);
      if (!r.reply) return { status: 409, body: { error: 'Нужна полная синхронизация', resync: true } };
      persist({ ...H, state: r.state, bases: { ...H.bases, [dev.id]: bases }, lastSync: { ...H.lastSync, [dev.id]: at } });
      return { status: 200, body: { ...r.reply, at } };
    },
  };
  return hub;
}

function tokenOf(req) {
  const a = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (a) return a[1];
  const c = /(?:^|;\s*)lbxt=([^;]+)/.exec(req.headers.cookie || '');
  return c ? c[1] : '';
}
const send = (res, status, v) => { const b = JSON.stringify(v); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(b) }); res.end(b); };
const readBody = (req, max) => new Promise((ok, fail) => {
  const parts = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > max) { fail(Object.assign(new Error('Слишком большой запрос'), { status: 413 })); req.destroy(); } else parts.push(c); });
  req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || 'null')); } catch { fail(Object.assign(new Error('Плохой запрос'), { status: 400 })); } });
  req.on('error', fail);
});
const CODE = /^\/api\/(transfer|link)\/([\w-]{20,64})$/;

// HTTP поверх хранилища. → http.Server (уже слушает; адрес — server.address())
function listen(hub, { port = 0, host = '127.0.0.1', max = 64e6 } = {}) {
  if (!LOOPBACK.has(host)) throw new Error('Тестовый сервер слушает только 127.0.0.1: настоящие устройства к нему пока не подключаем');
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), c = CODE.exec(url.pathname);
      if (c) { // связка по одноразовому коду
        if (c[1] === 'transfer' && req.method === 'GET') return hub.paired(c[2]) ? send(res, 200, hub.summary()) : send(res, 410, { error: 'Код устарел — получите новый' });
        if (c[1] === 'link' && req.method === 'POST') {
          const b = await readBody(req, 4096).catch(() => null);
          // Только отладочная сборка (android/js/sync.js присылает debug): обычный Linkbox сюда не связывается
          if (!(b && b.debug === true)) return send(res, 403, { error: 'Тестовое хранилище — только для отладочной сборки Linkbox' });
          const r = hub.link(c[2], typeof b.name === 'string' ? b.name : '');
          return r ? send(res, 200, r) : send(res, 410, { error: 'Код устарел — получите новый' });
        }
        return send(res, 405, { error: 'Не тот запрос' });
      }
      if (url.pathname !== '/api/sync') return send(res, 404, { error: 'Нет такого' });
      const dev = hub.device(tokenOf(req));
      if (!dev) return send(res, 401, { error: 'Устройство не подключено' });
      if (req.method === 'GET') return send(res, 200, { hash: hub.hash(), at: Date.now() });
      if (req.method !== 'POST') return send(res, 405, { error: 'Только GET и POST' });
      const b = await readBody(req, max);
      const okDelta = b && b.delta && b.delta.v === 1 && typeof b.delta.base === 'string' && b.delta.tracks && typeof b.delta.tracks === 'object';
      const okView = b && b.view && b.view.v === 1 && b.view.tracks && typeof b.view.tracks === 'object' && Array.isArray(b.view.order);
      if (!okDelta && !okView) return send(res, 400, { error: 'Плохой запрос' });
      const r = hub.serve(dev, okDelta ? { delta: b.delta } : { view: b.view });
      return send(res, r.status, r.body);
    } catch (e) {
      if (!res.headersSent) send(res, e.status || 500, { error: String(e.message || e) });
    }
  });
  server.listen(port, host);
  return server;
}

module.exports = { openHub, listen, tokenOf, NAME };
