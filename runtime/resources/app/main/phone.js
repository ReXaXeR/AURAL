// Телефон (iPhone и др.): веб-приложение по домашней сети, сервер — lib/phone.js.
// С телефона можно вызывать только действия из списка, и с ограничениями (например, файлы на компьютере не удаляются).
'use strict';
const { dialog, ipcMain } = require('electron');
const crypto = require('crypto');
const R = require('../lib/resolve');
const { isId, cleanResolved } = require('../lib/util');
const { HANDLERS, lib, send, onSend, S, CACHE, showWin } = require('./core');
const ST = require('./stream');
const DL = require('./downloads');

const PHONE_CALLS = new Set(['lib:get', 'tracks:remember', 'link:resolve', 'link:add', 'track:update', 'track:played', 'track:listened', 'track:remove', 'playlist:create', 'playlist:update', 'playlist:delete', 'smart:save', 'smart:delete',
  'home:get', 'mix:get', 'releases:get', 'wave:more', 'similar:get', 'lyrics:get', 'lyrics:set', 'lyrics:search', 'lyrics:pick', 'lyrics:translate', 'lyrics:prefetch', 'track:candidates', 'track:setAlt', 'track:shazam',
  'search:songs', 'search:artists', 'search:youtube', 'search:lyrics', 'search:local', 'artist:get', 'album:get', 'artist:mix', 'artist:stats', 'artist:plays']);
const PHONE_WRITES = new Set(['link:add', 'track:update', 'track:remove', 'playlist:create', 'playlist:update', 'playlist:delete', 'smart:save', 'smart:delete', 'track:setAlt', 'lyrics:set', 'lyrics:pick']);
// Первый аргумент — id трека или плейлиста: попадает в имена файлов (текст песни, кэш) — только «буквы, цифры, _ и -»
const ID_FIRST = new Set(['track:update', 'track:played', 'track:listened', 'track:remove', 'lyrics:get', 'lyrics:translate', 'lyrics:set', 'lyrics:pick', 'track:candidates', 'track:setAlt', 'track:shazam', 'similar:get', 'playlist:update', 'playlist:delete', 'smart:delete']);
// Телефону — без того, что имеет смысл только на этом компьютере (lib/util.js LOCAL_FIELDS): путь к файлу на диске
// (телефону нужен лишь признак «скачано на компьютере») и ошибки скачивания. Раньше с каждой библиотекой уходили
// абсолютные пути вроде C:\Users\…\Music\…, хотя синхронизация (lib/sync.js) эти поля намеренно вырезает
const forPhone = t => { const { file, dlError, dlFailAt, dlFails, ...o } = t; if (file) o.file = true; return o; };
function scrub(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 5) return v;
  if (Array.isArray(v)) { let out = null; v.forEach((x, i) => { const y = scrub(x, depth + 1); if (y !== x) { out = out || v.slice(); out[i] = y; } }); return out || v; }
  if (typeof v.id === 'string' && ('file' in v || 'dlError' in v || 'dlFailAt' in v || 'dlFails' in v)) return forPhone(v);
  let out = null;
  for (const [k, x] of Object.entries(v)) { const y = scrub(x, depth + 1); if (y !== x) { out = out || { ...v }; out[k] = y; } }
  return out || v;
}
async function phoneCall(ch, args) {
  if (!PHONE_CALLS.has(ch) || !HANDLERS.has(ch)) throw new Error('С телефона это действие недоступно');
  args = Array.isArray(args) ? args : [];
  if (ID_FIRST.has(ch) && !isId(args[0])) throw new Error('Нет такого трека');
  if (ch === 'lib:get') { const d = lib.snapshot(); return scrub({ tracks: d.tracks, order: d.order, playlists: d.playlists, smart: d.smart || [] }); }
  if (ch === 'track:remove') args = [args[0], false]; // файлы на компьютере с телефона не удаляем
  if (ch === 'track:update') { const x = args[1] || {}; args = [args[0], Object.fromEntries(['liked', 'title', 'artist', 'duration'].filter(k => k in x && (k !== 'duration' || (Number.isFinite(x[k]) && x[k] > 0 && x[k] < 86400))).map(k => [k, x[k]]))]; }
  if (ch === 'track:listened') args = [args[0], args[1], 'phone'];
  // Готовый список с телефона: только проверенные треки (lib/util.js cleanResolved — id, ссылки, без путей), без своих замен
  if (ch === 'link:add' && args[0] && typeof args[0] === 'object' && args[0].resolved) {
    const r = cleanResolved(args[0].resolved);
    for (const t of r.tracks) { delete t.alt; delete t.altReason; }
    args = [{ input: '', asPlaylist: !!args[0].asPlaylist, resolved: r }];
  }
  const r = await HANDLERS.get(ch)({ sender: null }, ...args);
  if (PHONE_WRITES.has(ch)) send('lib:remote');
  return scrub(r);
}
async function askPair(name, code, ip) {
  showWin();
  const opts = { type: 'question', title: 'Linkbox — телефон', message: `Пустить «${name}» в Linkbox?`,
    detail: `На телефоне сейчас показан код ${code}. Устройство увидит вашу библиотеку и сможет слушать музыку через этот компьютер.`
      + (ip ? `\n\nПришло из сети ${ip} — если это не вы, нажмите «Нет».` : ''),
    buttons: ['Пустить', 'Нет'], defaultId: 1, cancelId: 1, noLink: true };
  const w = S.win;
  const r = w && !w.isDestroyed() ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
}
// Синхронизация с приложением для Android: свести его библиотеку со своей, применить у себя, отдать итог —
// целиком ({ view }) или только изменённое с прошлого раза ({ delta }, lib/sync.js serve). Базы дельты — у каждого
// телефона свои, последние две, только в памяти (после перезапуска первая синхронизация — полная)
const peer = require('../lib/direct-peer').directPeer(lib, () => {
  send('lib:remote'); DL.syncFoldersSoon && DL.syncFoldersSoon();
});
const phone = require('../lib/phone').createPhoneServer({
  lib, call: phoneCall, exportLib: () => require('../lib/phone').exportLib(lib.data, require('os').hostname()), localFile: ST.localFile, localNow: ST.localNow, quickM4a: ST.quickM4a, soundGen: R.soundGen, thumbFile: u => DL.thumbFile(u), askPair, cacheDir: CACHE, trimCache: R.trimCache, humanError: R.humanError,
  sync: peer.sync, syncDelta: peer.syncDelta, syncHash: peer.syncHash, hostName: () => require('os').hostname(),
});
onSend((ch, data) => { if (ch === 'track:changed' || ch === 'tracks:meta') phone.emit(ch, scrub(data)); });

// Изменения библиотеки (с компьютера или другого телефона) — телефонам «обновитесь».
// Только если поменялось то, что телефон показывает: прослушивания, скачивание на ПК, служебные отметки — не повод
// гонять всю библиотеку (~300 КБ) по мобильному интернету
const phoneSig = () => {
  const h = crypto.createHash('sha1');
  h.update(JSON.stringify([lib.data.order, lib.data.playlists, lib.data.smart || []]));
  for (const id of lib.data.order) { const t = lib.data.tracks[id]; if (t) h.update(`${id}|${t.title}|${t.artist}|${t.thumb}|${t.liked ? 1 : 0}|${t.duration}|${t.unavail || ''}|${t.alt || ''}\n`); }
  return h.digest('hex');
};
{ const save = lib.save.bind(lib); let tm = null, sig = '';
  lib.save = (...a) => { const r = save(...a); clearTimeout(tm); tm = setTimeout(() => { if (!phone.status().on) return; const x = phoneSig(); if (x !== sig) { sig = x; phone.emit('lib'); } }, 1200); return r; }; }

ipcMain.handle('phone:status', () => phone.status());
// На время переноса сервер нужен, даже если «Linkbox на телефоне» выключен: включаем и после окна выключаем обратно
let tempOn = false;
// ip — другой адрес этого компьютера, выбранный в окне QR-кода (иначе — тот, что смотрит на роутер: lib/phone.js routeIp)
ipcMain.handle('phone:transfer', async (_e, ip) => {
  if (!phone.status().on) { phone.start(); tempOn = true; await new Promise(r => setTimeout(r, 200)); }
  const st = phone.status();
  if (!st.on) return { error: st.error || 'Не получилось открыть порт для телефона' };
  const t = phone.transferStart(typeof ip === 'string' ? ip : '', await require('../lib/phone').routeIp());
  return { ...t, win: process.platform === 'win32', svg: t.url ? require('../lib/qr').toSvg(require('../lib/qr').encode(t.url)) : '' };
});
// Windows: пустит ли брандмауэр телефон к Linkbox из этой сети (lib/winnet.js); на других системах — не проверяем
ipcMain.handle('phone:netcheck', (_e, iface) => process.platform === 'win32' ? require('../lib/winnet').check(process.execPath, String(iface || '')) : { cat: '', fw: '' });
// Исправить — с подтверждением Windows: разрешить Linkbox в брандмауэре для частных сетей; makePrivate — и сделать
// эту сеть частной (она «Общественная»: из неё брандмауэр по умолчанию никого не пускает)
ipcMain.handle('phone:netfix', (_e, iface, makePrivate) => process.platform === 'win32'
  ? require('../lib/winnet').fix(process.execPath, String(iface || ''), !!makePrivate) : { error: 'Только для Windows' });
ipcMain.handle('phone:transferEnd', () => { if (tempOn && lib.data.settings.phoneServer === false) phone.stop(); tempOn = false; });
ipcMain.handle('phone:transferStatus', (_e, key) => phone.transferStatus(key));
ipcMain.handle('phone:forget', (_e, id) => { phone.forget(id); peer.forget(id); return phone.status(); });

Object.assign(module.exports, { phone });
