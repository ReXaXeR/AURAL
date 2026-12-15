// Linkbox на телефоне: компьютер раздаёт веб-приложение (папка web/) и звук по домашней сети.
// Телефон открывает http://<адрес компьютера>:8790 в Safari и добавляет на экран «Домой».
// Вход — только с подтверждения на компьютере («Пустить устройство?»), дальше — постоянный ключ в cookie.
// Звук для айфона — AAC/MP3: opus/webm перекодируются один раз в ~/.cache/Linkbox/phone/<id>.m4a.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного
const { isId } = require('./util');

const PORT = +process.env.LBX_PHONE_PORT || 8790; // другой порт — только для тестовой копии
const WEB = path.join(__dirname, '..', 'web');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', webmanifest: 'application/manifest+json', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg' };
const IOS_OK = /\.(m4a|mp4|aac|mp3)$/i;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
// Страница для телефона — только свои скрипты (встроенный скрипт оформления — по отпечатку, он считается из самого файла):
// чужой текст в разметке не выполнится. Картинки, звук и запросы — только к этому компьютеру; в чужой фрейм не встраивается
function cspFor(html) {
  const inline = [...String(html).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  return ["default-src 'self'", ["script-src 'self'", ...inline].join(' '), "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob:",
    "connect-src 'self'", "font-src 'self' data:", "manifest-src 'self'", "worker-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"].join('; ');
}

// ctx: { lib, call(ch, args) → Promise, localFile(id) → Promise<путь>, thumbFile(url) → Promise<путь|null>,
//        askPair(name, code) → Promise<bool>, cacheDir, trimCache(dir, bytes) }
// Не больше n задач сразу, остальные ждут очереди (в очереди — не больше max: дальше «занято»)
function limiter(n, max = 64) {
  let active = 0;
  const q = [];
  const next = () => {
    if (active >= n || !q.length) return;
    active++;
    const { fn, res, rej } = q.shift();
    Promise.resolve().then(fn).then(res, rej).finally(() => { active--; next(); });
  };
  return fn => new Promise((res, rej) => {
    if (q.length >= max) return rej(new Error('Компьютер занят — слишком много запросов сразу'));
    q.push({ fn, res, rej }); next();
  });
}

function createPhoneServer(ctx) {
  const android=require('./aural-peer').create(ctx);
  // Isolated peer rehearsals must never advertise or bind a LAN interface.
  // route — адрес, через который компьютер выходит к роутеру (routeIp): он первый, если это адрес домашней сети
  let route = '';
  const addresses = () => ctx.loopbackOnly === true ? ['127.0.0.1'] : lanIps(require('os').networkInterfaces(), route);
  const MC = path.join(ctx.cacheDir, 'phone');
  const clients = new Map(); // открытые соединения событий (SSE) → id устройства (отключили устройство — рвём и их)
  const MAX_CLIENTS = 24;
  const pairs = new Map();   // ожидающие подключения: id → { name, code, status, token, at }
  const pairTries = new Map(); // адрес → когда пробовали подключиться (не больше 5 за 10 минут)
  let server = null, lastErr = '';
  // Перенос библиотеки в приложение для Android: одноразовый адрес из QR-кода, живёт 10 минут
  const transfers = new Map(); // ключ → { at, taken, n }

  const devices = () => ctx.lib.data.settings.devices || [];
  function deviceOf(req) {
    const m = (req.headers.cookie || '').match(/(?:^|;\s*)lbxt=([a-f0-9]{64})/);
    if (!m) return null;
    const h = sha(m[1]);
    const d = devices().find(x => x.hash === h);
    if (d && Date.now() - (d.seen || 0) > 3600e3) { d.seen = Date.now(); ctx.lib.save(); }
    return d || null;
  }

  // ── Звук: готовый файл для айфона ──
  // Тяжёлая работа для телефона (скачать, перекодировать ffmpeg, посчитать визуалы) — не больше нескольких сразу:
  // обычно это текущий и следующий трек, а сотня запросов подряд не запустит сотню ffmpeg
  const prepGate = limiter(3), vizGate = limiter(1);
  // Поколение звука трека (lib/resolve.js soundGen): запись сменили, пока готовили файл для айфона или визуалы, — это
  // файл прежней записи, под этим id ему не место (main/core.js dropCache его уже убрал бы, а он лёг бы потом)
  const soundGen = ctx.soundGen || (() => 0);
  const staleErr = () => Object.assign(new Error('Запись трека сменилась — прежняя не нужна'), { stale: true });
  // Одна работа на трек и поколение: та же запись — общий результат; запись сменили, пока шла прежняя, — новая после неё
  // (файлы у них общие), прежняя свой результат выбрасывает. Ждём прежнюю до очереди, а не внутри: иначе места в очереди
  // заняли бы те, кто ждёт
  function oneJob(map, id, gate, work) {
    const gen = soundGen(id), cur = map.get(id);
    if (cur && cur.gen === gen) return cur;
    const job = (async () => {
      if (cur) await cur.catch(() => { });
      return gate(async () => {
        const out = await work();
        // свой файл (для айфона, визуалы) — убрать; файл библиотеки или кэша компьютера — не наш, его не трогаем
        if (soundGen(id) !== gen) { if (out && out.startsWith(MC + path.sep)) try { fs.rmSync(out, { force: true }); } catch { } throw staleErr(); }
        return out;
      });
    })().finally(() => { if (map.get(id) === job) map.delete(id); });
    job.gen = gen; map.set(id, job);
    return job;
  }
  // Что сейчас слушают на телефоне (/m/track/<id>): пока его слушают (запросы не реже раза в 10 мин), все куски — из
  // того же файла. Иначе посреди песни (докачался файл в библиотеку, легла копия в кэш — и файл для айфона пересобран
  // из неё) Safari получал бы по тому же адресу байты уже другого файла: звук ломается, перемотка — мимо. Так же, как
  // окно компьютера (main/stream.js sessions). Сменили запись — поколение другое: уже не тот звук
  const PLAYING_MS = 10 * 60e3, playing = new Map(); // id → { file, size, mtimeMs, gen, at }
  function playingFile(id) {
    const p = playing.get(id);
    if (!p) return null;
    let st = null;
    try { st = fs.statSync(p.file); } catch { }
    if (!st || st.size !== p.size || st.mtimeMs !== p.mtimeMs || p.gen !== soundGen(id) || Date.now() - p.at > PLAYING_MS) { playing.delete(id); return null; }
    p.at = Date.now();
    return p.file;
  }
  function nowPlaying(id, file) {
    try {
      const st = fs.statSync(file);
      playing.delete(id); playing.set(id, { file, size: st.size, mtimeMs: st.mtimeMs, gen: soundGen(id), at: Date.now() });
      if (playing.size > 20) playing.delete(playing.keys().next().value);
    } catch { }
  }
  const converting = new Map();
  // again — запись сменили, пока готовили прежнюю: готовим новую (один раз)
  function phoneFile(id, again = false) {
    if (!isId(id)) return Promise.reject(new Error('Нет такого трека')); // id — часть имени файла
    const cur = playingFile(id);
    if (cur) return Promise.resolve(cur);
    return oneJob(converting, id, prepGate, async () => {
      const out = path.join(MC, `${id}.m4a`);
      const touch = () => { fs.utimesSync(out, new Date(), fs.statSync(out).mtime); return out; };
      // Трека нет ни на диске, ни в кэше компьютера: готовый для айфона файл — если уже есть; трек с YouTube — сразу
      // AAC от YouTube (lib/resolve.js m4aToFile): без перекодирования, 1–2 с вместо 6–10 (скачать + ffmpeg)
      let src = ctx.localNow ? ctx.localNow(id) : null;
      if (!src) {
        if (fs.existsSync(out)) return touch();
        fs.mkdirSync(MC, { recursive: true });
        const quick = ctx.quickM4a ? await ctx.quickM4a(id, out).catch(() => null) : null;
        if (quick) { ctx.trimCache(MC, 3 * 1024 ** 3); return quick; }
        src = await ctx.localFile(id);
      }
      if (IOS_OK.test(src)) return src;
      if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return touch();
      fs.mkdirSync(MC, { recursive: true });
      await new Promise((res, rej) => {
        const p = CP.apply(spawn(require('./bins').FFMPEG, ['-v', 'error', '-y', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out + '.part.m4a'], { windowsHide: true }));
        // Зависшее перекодирование держало бы очередь навсегда (их всего три) — ограничиваем по времени
        const kill = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, 15 * 60e3);
        let err = ''; p.stderr.on('data', d => { if (err.length < 65536) err += d; });
        p.on('error', e => { clearTimeout(kill); rej(e); });
        p.on('close', c => {
          clearTimeout(kill);
          if (c === 0) return res();
          try { fs.rmSync(out + '.part.m4a', { force: true }); } catch { } // недоделанный файл не оставляем (и не падаем)
          rej(new Error('Не получилось перекодировать для телефона: ' + err.trim().split('\n').pop()));
        });
      });
      fs.renameSync(out + '.part.m4a', out);
      ctx.trimCache(MC, 3 * 1024 ** 3);
      return out;
    }).catch(e => { if (e.stale && !again) return phoneFile(id, true); throw e; });
  }

  // ── Визуалы: спектр трека, заранее посчитанный компьютером (lib/vizdata.js) ──
  const VZ = path.join(MC, 'viz'), vizJobs = new Map();
  function vizFile(id, again = false) {
    if (!isId(id)) return Promise.reject(new Error('Нет такого трека'));
    return oneJob(vizJobs, id, vizGate, async () => {
      // Звук — что уже есть: файл, кэш компьютера или готовый для айфона (не качать трек второй раз ради визуалов)
      const m4a = path.join(MC, `${id}.m4a`);
      const src = (ctx.localNow && ctx.localNow(id)) || (fs.existsSync(m4a) ? m4a : await ctx.localFile(id)), out = path.join(VZ, `${id}.lbv`);
      if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return out;
      fs.mkdirSync(VZ, { recursive: true });
      await require('./vizdata').build(src, out);
      ctx.trimCache(VZ, 300 * 1024 ** 2);
      return out;
    }).catch(e => { if (e.stale && !again) return vizFile(id, true); throw e; });
  }

  // Поток файла с обработкой ошибок: кэш может почиститься в момент проигрывания (trimCache), и тогда без
  // обработчика падал весь главный процесс Electron. Теперь — обрываем этот ответ, телефон перезапросит.
  function pipeFile(res, file, opts) {
    const rs = fs.createReadStream(file, opts);
    rs.on('error', () => { try { res.destroy(); } catch { } });
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  }
  function sendFile(req, res, file, type) {
    const size = fs.statSync(file).size;
    type = type || TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
    const m = (req.headers.range || '').match(/bytes=(\d*)-(\d*)/);
    const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
    if (!m) { res.writeHead(200, { ...base, 'Content-Length': size }); return pipeFile(res, file); }
    const start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
    const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); } // «bytes=100-50» — плохой запрос
    res.writeHead(206, { ...base, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` });
    pipeFile(res, file, { start, end });
  }

  // Сжатие: библиотека ~300 КБ → ~40 КБ — по мобильному интернету / Tailscale заметно быстрее
  const send = (res, code, headers, buf) => {
    if (res.gz && buf.length > 1024) { buf = zlib.gzipSync(buf, { level: 6 }); headers = { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }; }
    res.writeHead(code, { ...headers, 'Content-Length': buf.length }); res.end(buf);
  };
  // Простая страница для телефона (QR отсканирован обычной камерой)
  const page = (res, code, title, html, headers = {}) => send(res, code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers }, Buffer.from(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;padding:32px 22px;background:#0b0b0c;color:#ededed;font:16px/1.45 system-ui,sans-serif}h1{font-size:24px}p{color:#8d8d92}.b{display:inline-block;margin:8px 0 18px;padding:14px 22px;border-radius:999px;background:#e8e8e8;color:#0b0b0c;font-weight:600;text-decoration:none}</style><h1>${title}</h1>${html.startsWith('<') ? html : `<p>${html}</p>`}`));
  const json = (res, code, data, headers = {}) => send(res, code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }, Buffer.from(JSON.stringify(data)));
  // Файлы приложения: телефон спрашивает «изменилось?» (ETag) и, если нет, берёт из своего кэша
  const statics = new Map(); // путь → { mtime, etag, buf }
  function serveStatic(req, res, f) {
    const st = fs.statSync(f);
    let c = statics.get(f);
    if (!c || c.mtime !== st.mtimeMs) { const buf = fs.readFileSync(f); c = { mtime: st.mtimeMs, buf, etag: '"' + sha(buf).slice(0, 16) + '"' }; statics.set(f, c); }
    const headers = { 'Content-Type': TYPES[path.extname(f).slice(1)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: c.etag };
    if (f.endsWith('.html')) { if (!c.csp) c.csp = cspFor(c.buf); headers['Content-Security-Policy'] = c.csp; }
    if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, headers); return res.end(); }
    const text = /^(text|application\/(json|manifest)|image\/svg)/.test(headers['Content-Type']);
    if (!text) { res.writeHead(200, { ...headers, 'Content-Length': c.buf.length }); return res.end(c.buf); }
    send(res, 200, headers, c.buf);
  }
  // Тело запроса — куски байтов, а не строк: русская буква (2 байта) на стыке двух кусков TCP иначе превращалась
  // в «��» (так портились названия и свои тексты из синхронизации телефона). Склеиваем байты, декодируем один раз
  const body = (req, max = 4e6) => new Promise((res, rej) => {
    const parts = []; let n = 0, over = false;
    req.on('data', d => {
      if (over) return;
      n += d.length;
      if (n > max) { over = true; rej(new Error('Слишком большой запрос')); req.destroy(); return; }
      parts.push(d);
    });
    req.on('end', () => {
      if (over) return;
      const b = Buffer.concat(parts, n).toString('utf8');
      try { res(b ? JSON.parse(b) : null); } catch { rej(new Error('Плохой запрос')); }
    });
  });

  // Как клиент видит этот сервер: за туннелем (Funnel, обратный прокси) приходит https, локально — http.
  // Схема нужна только для ссылок, которые отдаём тому же клиенту (QR, «открыть в приложении»), поэтому
  // заголовку прокси верим лишь настолько, насколько он влияет на нашу же страницу.
  const originOf = req => {
    const host = String(req.headers.host || `127.0.0.1:${PORT}`);
    const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const scheme = fwd === 'https' || req.socket.encrypted ? 'https' : 'http';
    return `${scheme}://${host}`;
  };
  async function handle(req, res) {
    const u = new URL(req.url, 'http://x');
    res.gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const p = decodeURIComponent(u.pathname);

    if(p==='/api/aural' && req.method==='POST' && ctx.sync){
      try{return json(res,200,android.exchange(await body(req,32e6)));}
      catch{return json(res,403,{error:'Проверьте код подключения'});}
    }
    // ── Подключение телефона ──
    if (p === '/api/pair' && req.method === 'POST') {
      const { name } = (await body(req)) || {};
      // Не больше нескольких попыток за 10 минут с одного адреса: приложение открыто в интернете (туннель),
      // иначе кто угодно мог заваливать компьютер окнами «Пустить?»
      const ip = (req.socket && req.socket.remoteAddress) || '';
      const now = Date.now(), tries = (pairTries.get(ip) || []).filter(t => now - t < 600e3);
      // старые адреса забываем: без этого карта росла от каждого нового адреса (перебор через туннель)
      for (const [k, v] of pairTries) if (!v.some(t => now - t < 600e3)) pairTries.delete(k);
      if (tries.length >= 5) return json(res, 429, { error: 'Слишком много попыток подключения — подождите немного' });
      tries.push(now); pairTries.set(ip, tries);
      if ([...pairs.values()].some(x => x.status === 'wait' && Date.now() - x.at < 300e3)) return json(res, 429, { error: 'На компьютере уже ждёт другое подключение — ответьте на него' });
      const id = crypto.randomBytes(12).toString('hex'), code = String(crypto.randomInt(1000, 10000));
      const nm = String(name || 'Телефон').replace(/[<>]/g, '').slice(0, 40) || 'Телефон';
      const pr = { name: nm, code, status: 'wait', at: Date.now() };
      pairs.set(id, pr);
      ctx.askPair(nm, code, ip).then(ok => {
        if (!ok) { pr.status = 'no'; return; }
        pr.token = crypto.randomBytes(32).toString('hex');
        ctx.lib.data.settings.devices = [...devices(), { id: crypto.randomBytes(6).toString('hex'), name: nm, hash: sha(pr.token), added: Date.now(), seen: Date.now() }];
        ctx.lib.save();
        pr.status = 'ok';
      }).catch(() => { pr.status = 'no'; });
      setTimeout(() => pairs.delete(id), 300e3).unref?.(); // просто уборка: процесс ради неё не держим
      return json(res, 200, { id, code });
    }
    if (p.startsWith('/api/pair/')) {
      const pr = pairs.get(p.slice(10));
      if (!pr) return json(res, 404, { status: 'gone' });
      if (pr.status !== 'ok') return json(res, 200, { status: pr.status });
      pairs.delete(p.slice(10));
      return json(res, 200, { status: 'ok' }, { 'Set-Cookie': `lbxt=${pr.token}; Path=/; Max-Age=315360000; HttpOnly; SameSite=Strict` });
    }

    // ── Перенос библиотеки на Android (по QR-коду; ключ в адресе вместо подтверждения) ──
    const CORS = { 'Access-Control-Allow-Origin': '*' }; // доступ — только по ключу из QR-кода
    const tm = p.match(/^\/(api\/transfer|t)\/([A-Za-z0-9_-]{20,})$/);
    if (tm) {
      const tr = transfers.get(tm[2]);
      if (!tr || tr.linked || Date.now() - tr.at > 600e3) return tm[1] === 't' ? page(res, 410, 'Код устарел', 'Откройте на компьютере «Перенести на Android» ещё раз и отсканируйте новый код.')
        : json(res, 410, { error: 'Код устарел — откройте перенос на компьютере ещё раз' }, CORS);
      if (tm[1] === 't') { // QR отсканировали обычной камерой — открыть приложение
        const back = encodeURIComponent(`${originOf(req)}/t/${tm[2]}`);
        return page(res, 200, 'Перенос в Linkbox', `<a class="b" href="intent://transfer?u=${back}#Intent;scheme=linkbox;package=io.github.binolbr.linkbox;end">Открыть Linkbox</a><p>Если кнопка не сработала: Linkbox → ⚙ Настройки → «Перенести с компьютера» → отсканируйте код ещё раз.</p>`, CORS);
      }
      const data = ctx.exportLib();
      tr.taken = Date.now(); tr.n = data.tracks.length;
      return json(res, 200, data, CORS);
    }
    // ── Связать приложение для Android с этим компьютером (тот же QR-код): постоянный ключ для синхронизации ──
    const lm = p.match(/^\/api\/link\/([A-Za-z0-9_-]{20,})$/);
    if (lm && req.method === 'POST') {
      const tr = transfers.get(lm[1]);
      if (!tr || Date.now() - tr.at > 600e3) return json(res, 410, { error: 'Код устарел — откройте QR-код на компьютере ещё раз' });
      if (tr.linked) return json(res, 409, { error: 'По этому коду уже связали телефон — покажите на компьютере новый' });
      tr.linked = Date.now(); // занято сразу: два одновременных запроса с одним кодом не получат два ключа
      let name;
      try { ({ name } = (await body(req)) || {}); } catch (e) { tr.linked = 0; throw e; }
      const nm = String(name || 'Телефон').replace(/[<>]/g, '').slice(0, 40) || 'Телефон';
      const token = crypto.randomBytes(32).toString('hex');
      const dev = { id: crypto.randomBytes(6).toString('hex'), name: nm, hash: sha(token), added: Date.now(), seen: Date.now(), sync: true };
      ctx.lib.data.settings.devices = [...devices(), dev];
      ctx.lib.save();
      tr.taken = tr.taken || Date.now();
      return json(res, 200, { token, id: dev.id, name: ctx.hostName ? ctx.hostName() : 'Компьютер' });
    }

    // ── Само веб-приложение (без ключа — это просто страница) ──
    if (p === '/viz.js') return serveStatic(req, res, path.join(__dirname, '..', 'src', 'viz.js')); // общие с компьютером визуалы
    if (p === '/smart.js') return serveStatic(req, res, path.join(__dirname, '..', 'src', 'smart.js')); // и условия умных плейлистов
    if (!p.startsWith('/api/') && !p.startsWith('/m/')) {
      const f = path.normalize(path.join(WEB, p === '/' ? 'index.html' : p));
      if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
      return serveStatic(req, res, f);
    }

    const dev = deviceOf(req);
    if (!dev) return json(res, 401, { error: 'Телефон не подключён' });

    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      if (clients.size >= MAX_CLIENTS) { res.end(); return; } // столько открытых вкладок не бывает — кто-то шалит
      res.write(': hi\n\n');
      clients.set(res, dev.id);
      const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    // Синхронизация с приложением для Android (lib/sync.js): GET — отпечаток (менялось ли), POST — свести библиотеки.
    // Только для связанных по QR-коду приложений (sync: true с 0.4.0): браузер телефона, подключённый кнопкой
    // «Пустить», работает через /api/call и всю библиотеку подменять не должен
    if (p === '/api/sync' && ctx.sync) {
      if (!dev.sync) return json(res, 403, { error: 'Синхронизация — только для приложения Linkbox, связанного по QR-коду' });
      if (req.method === 'GET') return json(res, 200, { hash: ctx.syncHash(), richPositions: true, at: Date.now() });
      if (req.method === 'POST') {
        try {
          const b = await body(req, 64e6);
          // Только изменённое с прошлого раза (0.5.9, lib/sync.js): базы нет (перезапуск) — 409, телефон пришлёт всё
          if (b && b.delta && ctx.syncDelta) {
            if (b.delta.v !== 1 || typeof b.delta.base !== 'string' || !b.delta.tracks || typeof b.delta.tracks !== 'object') return json(res, 400, { error: 'Плохой запрос' });
            const r = ctx.syncDelta(b.delta, dev);
            return r ? json(res, 200, { ...r, at: Date.now() }) : json(res, 409, { error: 'Нужна полная синхронизация', resync: true });
          }
          if (!b || !b.view || b.view.v !== 1 || typeof b.view.tracks !== 'object' || !Array.isArray(b.view.order)) return json(res, 400, { error: 'Плохой запрос' });
          return json(res, 200, { ...ctx.sync(b.view, dev), at: Date.now() });
        } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
      }
    }
    if (p.startsWith('/api/call/') && req.method === 'POST') {
      const args = (await body(req)) || [];
      try { return json(res, 200, { result: await ctx.call(p.slice(10), Array.isArray(args) ? args : [args], dev) }); }
      catch (e) { return json(res, 400, { error: String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); }
    }
    if (p.startsWith('/api/prep/')) { // подготовить трек заранее (скачать, перекодировать) — ответ, когда готово
      try { const f = await phoneFile(p.slice(10)); return json(res, 200, { ok: true, size: fs.statSync(f).size }); }
      catch (e) { return json(res, 400, { error: ctx.humanError(e) }); }
    }
    if (p.startsWith('/api/viz/')) {
      try { return send(res, 200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }, fs.readFileSync(await vizFile(p.slice(9)))); }
      catch (e) { return json(res, 400, { error: ctx.humanError(e) }); }
    }
    if (p.startsWith('/m/track/')) {
      try { const id = p.slice(9).replace(/\.m4a$/, ''), f = await phoneFile(id); nowPlaying(id, f); return sendFile(req, res, f); }
      catch (e) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(ctx.humanError(e)); }
    }
    if (p === '/m/thumb') {
      const f = await ctx.thumbFile(u.searchParams.get('u') || '').catch(() => null);
      if (!f) { res.writeHead(404); return res.end(); }
      const b = fs.readFileSync(f);
      const type = b[0] === 0x89 ? 'image/png' : b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : 'image/jpeg';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=2592000' });
      return res.end(b);
    }
    json(res, 404, { error: 'Нет такого адреса' });
  }

  return {
    PORT,
    phoneFile, // готовый для айфона файл трека (для проверок и /api/prep)
    androidCode: android.issue,
    start() {
      if (server) return;
      server = http.createServer((req, res) => handle(req, res).catch(e => { try { json(res, 500, { error: String(e.message || e) }); } catch { } }));
      server.on('error', e => { lastErr = e.code === 'EADDRINUSE' ? `Порт ${PORT} занят другой программой` : e.message; server = null; });
      server.listen(PORT, ctx.loopbackOnly === true ? '127.0.0.1' : '0.0.0.0', () => { lastErr = ''; });
    },
    stop() { if (!server) return; for (const c of clients.keys()) c.end(); clients.clear(); server.close(); server.closeAllConnections?.(); server = null; },
    // Событие всем открытым телефонам
    emit(name, data) { const s = `event: ${name}\ndata: ${JSON.stringify(data ?? null)}\n\n`; for (const c of clients.keys()) c.write(s); },
    status() {
      const ips = addresses();
      return { on: !!server, error: lastErr, port: PORT, urls: ips.map(ip => `http://${ip}:${PORT}`), devices: devices().map(({ id, name, added, seen, sync, syncAt }) => ({ id, name, added, seen, sync: !!sync, syncAt: syncAt || 0 })) };
    },
    // Новый QR-код для переноса: адрес телефону — первый адрес домашней сети (сначала тот, что смотрит на роутер:
    // routeIp), или выбранный в окне QR-кода из тех же адресов (want). Сеть у компьютера бывает не одна (кабель и Wi-Fi,
    // раздача Wi-Fi с компьютера, виртуальные сети): с неподходящим адресом телефон ждал ответа впустую.
    // iface — имя подключения этого адреса (на Windows по нему узнаётся тип сети: lib/winnet.js)
    transferStart(want = '', via = '') {
      for (const [k, v] of transfers) if (Date.now() - v.at > 600e3) transfers.delete(k);
      if (via) route = via;
      const key = crypto.randomBytes(18).toString('base64url');
      transfers.set(key, { at: Date.now(), taken: 0, n: 0 });
      const ips = addresses(), ip = ips.includes(want) ? want : ips[0] || '';
      return { key, on: !!server, url: ip ? `http://${ip}:${PORT}/t/${key}` : '', ips, ip, iface: ip ? ifaceOf(ip) : '' };
    },
    transferStatus(key) { const t = transfers.get(key); return t ? { taken: t.taken, n: t.n, linked: t.linked || 0, left: Math.max(0, 600e3 - (Date.now() - t.at)) } : null; },
    forget(id) {
      ctx.lib.data.settings.devices = devices().filter(d => d.id !== id); ctx.lib.save();
      for (const [c, dev] of clients) if (dev === id) { clients.delete(c); try { c.end(); } catch { } } // уже открытые события — тоже
    },
  };
}

// Адреса, по которым телефон может зайти на ПК: без VPN/TUN (happ-xray, WireGuard…), виртуальных сетей
// (Docker, WSL, VirtualBox) и самоназначенных 169.254. Tailscale (100.64.0.0/10) оставляем — последним.
const VIRTUAL = /docker|veth|virbr|vbox|virtualbox|vmware|vethernet|hyper-v|^br-|xray|v2ray|clash|sing-?box|happ|wintun|^tun|^tap|^wg|wireguard|zerotier|openvpn/i;
// Библиотека для переноса в приложение для Android: всё, что играет по ссылке, с лайками, историей и плейлистами.
// Не уходит только то, что имеет смысл лишь на этом компьютере: файлы, ошибки скачивания, локальные обложки
function exportLib(d, from = '') {
  const v = require('./sync').view(d), tracks = v.order.map(id=>v.tracks[id]);
  // Keep the legacy pairing envelope, using exactly the same public fields as direct sync.
  const playlists = v.playlists.map(p=>({id:p.gid,name:p.name,tracks:p.tracks,
    ...(p.cover ? {cover:p.cover} : {}), ...(p.src ? {src:p.src} : {})}));
  return { linkbox: 1, from, at: Date.now(), tracks, playlists };
}

// Имя подключения с этим адресом (на Windows — как в «Сетевых подключениях»: «Беспроводная сеть», «Ethernet»)
function ifaceOf(ip, ifaces = require('os').networkInterfaces()) {
  for (const [name, list] of Object.entries(ifaces || {})) if ((list || []).some(x => x && x.address === ip)) return name;
  return '';
}

// Адрес, через который компьютер выходит в сеть (маршрут по умолчанию — к роутеру): «соединение» UDP пакетов не шлёт,
// а адрес отправителя система выбирает по таблице маршрутов. Это адрес той сети, где роутер — и, скорее всего, телефон.
// Нет сети или не вышло за 0,5 с — ''
function routeIp(dgram = require('dgram')) {
  return new Promise(res => {
    let s = null, done = false;
    const end = ip => { if (done) return; done = true; clearTimeout(t); try { s && s.close(); } catch { } res(ip || ''); };
    const t = setTimeout(() => end(''), 500);
    try {
      s = dgram.createSocket('udp4');
      s.on('error', () => end(''));
      s.connect(53, '192.0.2.1', () => { try { end(s.address().address); } catch { end(''); } }); // TEST-NET-1: адрес из документации, пакетов туда нет
    } catch { end(''); }
  });
}

// first — адрес к роутеру (routeIp): если он среди адресов для телефона — первым
function lanIps(ifaces, first = '') {
  const isTs = ip => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
  const prefix = mask => mask.split('.').reduce((n, o) => n + (+o).toString(2).replace(/0/g, '').length, 0);
  const rank = ip => (/^192\.168\./.test(ip) ? 0 : /^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? 1 : isTs(ip) ? 3 : 2);
  const out = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const x of list || []) {
      if (!x || x.family !== 'IPv4' && x.family !== 4 || x.internal || /^169\.254\./.test(x.address)) continue;
      const ts = isTs(x.address) || /tailscale/i.test(name);
      if (!ts && (VIRTUAL.test(name) || (x.netmask && prefix(x.netmask) >= 30))) continue; // точка-точка = туннель
      out.push(x.address);
    }
  }
  const list = [...new Set(out)].sort((a, b) => rank(a) - rank(b));
  return list.includes(first) ? [first, ...list.filter(ip => ip !== first)] : list;
}

module.exports = { createPhoneServer, PORT, lanIps, routeIp, ifaceOf, exportLib, limiter };
