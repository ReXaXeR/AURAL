// Скачивание и офлайн: треки в <папка музыки>/Linkbox/Библиотека (по кнопке и фоновой очередью),
// папки «Лайки» и «Плейлисты», обложки на диске, есть ли интернет, кэш прослушивания.
'use strict';
const { ipcMain, net, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('../lib/resolve');
const { readCapped } = require('../lib/util');
const OFF = require('../lib/offline');
const BINS = require('../lib/bins');
const { lib, send, S, USER, CACHE, settings } = require('./core');
const U = require('./unavailable');
const ST = require('./stream');

// ── Обложки: храним на диске — нужны и без интернета ──
const THUMBS = path.join(USER, 'thumbs');
const thumbPath = u => path.join(THUMBS, crypto.createHash('sha1').update(u).digest('hex').slice(0, 24));
const thumbLoading = new Map();
async function thumbFile(u) {
  if (/^file:/.test(u || '')) return require('./edit').ownCoverPath(u); // своя обложка (Изменить… → картинка с диска)
  if (!u || !/^https?:/.test(u)) return null;
  const f = thumbPath(u);
  if (fs.existsSync(f)) return f;
  if (!S.online) return null;
  if (thumbLoading.has(f)) return thumbLoading.get(f);
  const job = (async () => {
    // Только публичные адреса (см. lib/util.js) — и каждый переход по редиректу проверяем ДО запроса:
    // иначе первый же редирект на 192.168.x.x выполнился бы автоматически, до любой проверки
    const U = require('../lib/util');
    let safe = await U.publicUrl(u), r = null;
    for (let hop = 0; hop < 4; hop++) {
      r = await net.fetch(safe, { signal: AbortSignal.timeout(20000), redirect: 'manual' });
      if (r.status < 300 || r.status >= 400) break;
      const next = r.headers.get('location');
      try { r.body && r.body.cancel(); } catch { }
      if (!next) return null;
      safe = await U.publicUrl(new URL(next, safe).href);
    }
    if (!r) return null;
    if (!r.ok) return null;
    const b = await readCapped(r, 15 * 1048576); // картинка больше 15 МБ — не обложка
    if (b.length < 100) return null;
    fs.mkdirSync(THUMBS, { recursive: true });
    fs.writeFileSync(f + '.tmp', b); fs.renameSync(f + '.tmp', f);
    return f;
  })().finally(() => thumbLoading.delete(f));
  thumbLoading.set(f, job);
  return job;
}
// Обложки всей библиотеки — заранее, чтобы были и без интернета
async function warmThumbs() {
  const list = [...new Set(lib.data.order.map(id => lib.data.tracks[id]?.thumb).filter(u => u && !fs.existsSync(thumbPath(u))))];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let u; S.online && (u = list.shift());) await thumbFile(u).catch(() => { }); }));
}

// ── Есть ли сеть: Chromium знает, подключён ли компьютер; проверяем раз в 10 с ──
function netChanged(o) {
  if (o === S.online) return false;
  S.online = o;
  require('../lib/resolve').resetDown(); // сеть сменилась — сайты, что не открывались, пробуем заново
  if (o) { scheduleOffline(); warmThumbs(); }
  offlineStatus();
  return true;
}
ipcMain.handle('net:status', () => { netChanged(net.isOnline()); return { online: S.online }; }); // спрашиваем заново, не дожидаясь проверки

// ── Скачивание трека ──
const downloading = new Set();
const activeFiles = new Map();
// Трек удалили, пока он качается, — скачивание останавливаем (main/tracks.js → cancelDownload), файл не остаётся
const aborts = new Map(); // id → AbortController
const cancelDownload = id => { const a = aborts.get(id); if (a) a.abort(); };
ipcMain.handle('track:download', async (_e, id) => {
  const t = lib.data.tracks[id];
  if (!t || (t.file && fs.existsSync(t.file))) return t;
  if (activeFiles.has(id)) return activeFiles.get(id);
  downloading.add(id);
  try { return await doDownload(id); } catch (e) { if (e && e.cancelled) return null; throw new Error(R.humanError(e)); } finally { downloading.delete(id); syncFoldersSoon(); offlineStatus(); }
});
// Скачать трек в <папка музыки>/Linkbox/Библиотека. Если он уже есть в кэше прослушивания — просто копируем
function doDownload(id) {
  const task = downloadOnce(id).finally(() => activeFiles.delete(id));
  activeFiles.set(id, task);
  return task;
}
async function downloadOnce(id) {
  const ac = new AbortController();
  aborts.set(id, ac);
  try { return await downloadTrack(id, ac.signal); } finally { if (aborts.get(id) === ac) aborts.delete(id); }
}
async function downloadTrack(id, signal) {
  const t = lib.data.tracks[id];
  // Поколение звука (lib/resolve.js soundGen): запись сменили, пока качали, — файл прежней в библиотеку не ставим
  let gen = R.soundGen(id);
  const {downloadDir,downloadFormat,musicDir}=settings();
  const dir = downloadDir || OFF.roots(musicDir).lib;
  let last = 0;
  const onPct = pct => { if (pct - last >= 2 || pct === 100) { last = pct; send('dl:progress', { id, pct }); } };
  let cached = R.cacheFile(CACHE, id), fresh = false;
  let file;
  // YouTube: сам файл по прямой ссылке (lib/resolve.js directToFile — 1–2 с вместо 6–7 у yt-dlp) — сразу в папку
  // библиотеки под временным именем, потом своё имя, теги и обложка. Кэш прослушивания не трогаем: его файл в этот
  // момент может играть или уходить на телефон. Не вышло — как раньше, yt-dlp (он же решает, недоступен ли трек)
  if (!cached && !(t.unavail && !t.alt)) {
    const url = await ST.trackUrl(t).catch(() => null);
    if (url && R.isYT(url)) {
      fs.mkdirSync(dir, { recursive: true });
      let d = null;
      try { d = await R.directUrl(url); cached = await R.directToFile(d, path.join(dir, `.lbx-${id}`), { onProgress: onPct, signal }); fresh = true; }
      catch (e) {
        if (e.cancelled || signal.aborted) throw Object.assign(new Error('Скачивание отменено'), { cancelled: true });
        if (e.status && d) R.directFailed(url, d);
      }
      // не вышло пересобрать (нет ffmpeg — webm) — пусть скачает yt-dlp, как раньше
      if (fresh && !/\.(opus|m4a|mp3|ogg|flac|aac)$/i.test(cached)) { try { fs.rmSync(cached, { force: true }); } catch { } cached = null; fresh = false; }
    }
  }
  if (cached && /\.(opus|m4a|mp3|ogg|flac|aac)$/i.test(cached)) {
    file = R.saveFromCache(t, cached, dir, { move: fresh });
    const cover = await thumbFile(t.thumb).catch(() => null);
    await R.tag(file, cover, t).catch(() => { });
  } else {
    try { file = await R.download(t, await ST.trackUrl(t), dir, onPct, { signal }); }
    catch (e) {
      if (e.cancelled || signal.aborted) throw e;
      const kind = R.unavailableKind(e.message);
      if ((!t.search && (R.isSC(t.url) || R.isYT(t.url))) || !U.canReplace(t, kind)) throw e;
      const alt = await U.replaceUnavailable(id, kind); // тот же трек с YouTube — это и есть смена записи
      gen = R.soundGen(id);
      file = await R.download(t, alt, dir, onPct, { signal });
    }
  }
  if (downloadFormat && downloadFormat!=='original' && !signal.aborted) {
    try {
      const cover = t.thumb ? await thumbFile(t.thumb).catch(()=>null) : null;
      file = await R.convertDownload(file,downloadFormat,t,cover);
    } catch(e) {
      // This copy belongs to the current job. The playback cache is separate.
      await fs.promises.unlink(file).catch(()=>{});
      throw Error('Ошибка конвертации в '+downloadFormat.toUpperCase()+' · '+e.message);
    }
  }
  // Пока качали, трек удалили из библиотеки или сменили его запись («Выбрать другую») — файл не нужен (он наш: только
  // что создан в папке Linkbox). Раньше после смены записи сюда ложилась прежняя, и трек играл её с диска
  if (signal.aborted || !lib.data.tracks[id] || R.soundGen(id) !== gen) {
    try { fs.rmSync(file, { force: true }); } catch { }
    throw Object.assign(new Error('Скачивание отменено'), { cancelled: true });
  }
  const nt = lib.update(id, { file, dlFails: 0, dlError: '' });
  if (!nt.duration) { const d = await BINS.durationOf(file).catch(() => 0); if (d && lib.data.tracks[id]) lib.update(id, { duration: d }); }
  send('dl:done', nt);
  return nt;
}

// ── Фоновая очередь: что скачивать для офлайна ──
const DLQ = { queue: [], active: new Set(), done: 0, failed: 0 };
function wantOffline(t) {
  if (!t || t.parent || (t.file && fs.existsSync(t.file)) || (t.unavail && !t.alt)) return false;
  if ((t.dlFails || 0) >= 3 && Date.now() - (t.dlFailAt || 0) < 86400e3) return false; // трижды не скачался — попробуем завтра
  const s = settings();
  if (s.autoDownload) return true;
  if (s.likedOffline && t.liked) return true;
  return lib.data.playlists.some(p => p.offline && p.tracks.includes(t.id));
}
let dlTimer = null;
function scheduleOffline(delay = 1500) { clearTimeout(dlTimer); dlTimer = setTimeout(refillOffline, delay); }
function refillOffline() {
  // Сначала лайки, потом остальное в порядке библиотеки (новые сверху)
  const ids = lib.data.order.filter(id => !DLQ.active.has(id) && wantOffline(lib.data.tracks[id]));
  DLQ.queue = [...ids.filter(id => lib.data.tracks[id].liked), ...ids.filter(id => !lib.data.tracks[id].liked)];
  pumpOffline();
  syncFoldersSoon();
}
function pumpOffline() {
  while (S.online && !settings().offlinePaused && !require('./game').on() && DLQ.active.size < 3 && DLQ.queue.length) {
    // SoundCloud — строго по одному (и не во время паузы после блокировки), остальное — по три (с YouTube трек
    // теперь качается за 1–2 с, и узкое место — не сеть, а ожидание ответа сайта)
    const scWait = U.scBusy() || U.scWaiting();
    const k = DLQ.queue.findIndex(x => !(scWait && U.scTrack(lib.data.tracks[x])));
    if (k < 0) break;
    const id = DLQ.queue.splice(k, 1)[0];
    const t = lib.data.tracks[id];
    if (downloading.has(id) || !wantOffline(t)) continue;
    const sc = U.scTrack(t);
    DLQ.active.add(id); downloading.add(id);
    send('dl:progress', { id, pct: 0 });
    doDownload(id)
      .then(() => { DLQ.done++; })
      .catch(e => {
        if (e && e.cancelled) { if (lib.data.tracks[id]) scheduleOffline(); return; } // удалили — всё; сменили запись — качаем новую
        if (sc && U.scBlocked(e)) return; // SoundCloud временно не пускает — не считаем ошибкой, повторим позже
        DLQ.failed++;
        const x = lib.data.tracks[id];
        if (x) lib.update(id, { dlFails: (x.dlFails || 0) + 1, dlFailAt: Date.now(), dlError: R.humanError(e) });
        send('dl:done', lib.data.tracks[id] || { id });
      })
      .finally(() => { DLQ.active.delete(id); downloading.delete(id); syncFoldersSoon(); pumpOffline(); });
  }
  offlineStatus();
}
let stTimer = null;
function offlineStatus() {
  clearTimeout(stTimer);
  stTimer = setTimeout(() => {
    const all = lib.data.order.map(id => lib.data.tracks[id]).filter(t => t && !t.parent);
    send('offline:status', {
      online: S.online, paused: !!settings().offlinePaused, queue: DLQ.queue.length, active: DLQ.active.size, done: DLQ.done, failed: DLQ.failed,
      have: all.filter(t => t.file).length, total: all.length, root: OFF.roots(settings().musicDir).root,
    });
  }, 200);
}
let fsTimer = null, fsBusy = null, fsAgain = false;
// Проход по папкам может идти дольше паузы между заказами (медленный диск, сетевая папка). Два прохода сразу
// писали один манифест и старый мог перезаписать новый — поэтому запускаем строго по одному, а заказ,
// пришедший во время прохода, выполняем сразу после него.
function syncFoldersSoon() {
  clearTimeout(fsTimer);
  if (fsBusy) { fsAgain = true; return; }
  fsTimer = setTimeout(async () => {
    if (settings().offlineFolders === false) return;
    if (fsBusy) { fsAgain = true; return; }
    fsBusy = (async () => {
      try { await OFF.sync(lib.data, settings().musicDir); } catch (e) { require('../lib/warn').warn('offline:sync', e); }
    })();
    try { await fsBusy; } finally { fsBusy = null; }
    if (fsAgain) { fsAgain = false; syncFoldersSoon(); }
  }, 3000);
}
ipcMain.handle('offline:pause', (_e, paused) => { lib.setSettings({ offlinePaused: !!paused }); if (!paused) scheduleOffline(0); offlineStatus(); return !!paused; });
ipcMain.handle('offline:status', () => { offlineStatus(); return true; });
ipcMain.handle('offline:open', () => { const r = settings().downloadDir || OFF.roots(settings().musicDir).root; fs.mkdirSync(r, { recursive: true }); return shell.openPath(r); });

// ── Кэш онлайн-прослушивания ──
ipcMain.handle('cache:ids', () => {
  try { return fs.readdirSync(CACHE).filter(n => !n.endsWith('.part') && /\.(opus|m4a|mp3|ogg|webm|flac|aac|mp4)$/.test(n)).map(n => n.split('.')[0]); } catch { return []; }
});
ipcMain.handle('cache:clear', () => { fs.rmSync(CACHE, { recursive: true, force: true }); R.forgetListing(CACHE); return true; });
ipcMain.handle('cache:size', () => {
  if (!fs.existsSync(CACHE)) return 0;
  return fs.readdirSync(CACHE).reduce((s, n) => s + fs.statSync(path.join(CACHE, n)).size, 0);
});

function start() {
  setInterval(() => { if (netChanged(net.isOnline())) send('net:status', { online: S.online }); }, 10000);
  // Через 5 с после запуска: докачать недостающее, разложить папки, запасти обложки
  setTimeout(() => { scheduleOffline(0); if (S.online) warmThumbs(); }, 5000);
  // обрывки скачивания, прерванного закрытием программы (R.sweepStaging — только свои и старше 10 мин)
  setTimeout(() => { try { R.sweepStaging(OFF.roots(settings().musicDir).lib); } catch { } }, 20000);
}

Object.assign(module.exports, { thumbFile, cancelDownload, DLQ, downloading, scheduleOffline, offlineStatus, syncFoldersSoon, start });
