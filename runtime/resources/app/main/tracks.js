// Библиотека: ссылки → треки, добавление, лайки, удаление, плейлисты, настройки, версии с эффектами.
'use strict';
const { ipcMain, dialog, shell, clipboard, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../lib/resolve');
const FXR = require('../lib/render');
const { isWebUrl, isId, cleanTrack, cleanResolved, str } = require('../lib/util');
const { lib, send, S, tempTracks, settings } = require('./core');

// Что окно (и телефон через main/phone.js) может поменять у трека напрямую. Остальное (файл, ссылка, замена с YouTube,
// прослушивания) меняет только сам Linkbox — иначе одна ошибка в окне давала бы доступ к любому файлу на диске
const PATCH = {
  liked: v => !!v,
  duration: v => (Number.isFinite(v) && v > 0 && v < 86400 ? v : undefined),
  title: v => str(v, 300).trim() || undefined,
  artist: v => str(v, 300).trim(),
  verOf: v => (v === '' || isId(v) ? v : undefined),
  verLabel: v => str(v, 60),
};
function cleanPatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const [k, fix] of Object.entries(PATCH)) if (k in patch) { const v = fix(patch[k]); if (v !== undefined) out[k] = v; }
  return out;
}
const ids = list => (Array.isArray(list) ? list.filter(isId) : []);
const ST = require('./stream');
const DL = require('./downloads');
const META = require('./meta');

ipcMain.handle('lib:get', () => lib.snapshot());

ipcMain.handle('link:resolve', async (_e, input, opts) => {
  let r;
  const source = (opts && opts.source) || settings().searchSource; // телефон источник не передаёт — берём выбор с ПК
  try { r = await R.resolve(input, { source: ['ym','sc'].includes(source) ? source : 'yt' }); } catch (e) { throw new Error(R.humanError(e)); }
  if (!r.url && /^https?:\/\//i.test(input.trim())) r.url = input.trim(); // чтобы повторное добавление обновило тот же плейлист
  for (const t of r.tracks) if (!lib.data.tracks[t.id]) tempTracks.set(t.id, t);
  if (r.kind === 'track' && r.tracks[0]) { const t = r.tracks[0]; ST.trackUrl(t).then(u => R.directUrl(u)).catch(() => { }); }
  META.fillMeta(r.tracks);
  return r;
});

// Треки, которые окно помнит с прошлого раза (очередь), а главный процесс после перезапуска — нет
ipcMain.handle('tracks:remember', (_e, list) => {
  for (const x of (Array.isArray(list) ? list : []).slice(0, 1000)) { const t = cleanTrack(x); if (t && !lib.data.tracks[t.id] && !tempTracks.has(t.id)) tempTracks.set(t.id, t); }
  return true;
});

// Плейлист в библиотеке: если такой уже добавляли (тот же адрес) — обновляем, иначе создаём
function upsertPlaylist({ name, ids, cover = '', src = '' }) {
  const spotifyId=src.match(/^https:\/\/open\.spotify\.com\/playlist\/([A-Za-z0-9]{22})/)?.[1];
  const ex = src && lib.data.playlists.find(p => p.src === src || (spotifyId && (p.spotifyId===spotifyId || p.src?.split('?')[0]===src)));
  const keep=spotifyId||src.startsWith('spotify-export:');
  const tracks=keep ? ids.slice() : [...new Set(ids)];
  const p=ex ? lib.updatePlaylist(ex.id,{tracks,name}) : lib.createPlaylist(name,tracks);
  if (keep) p.tracks=tracks;
  if (spotifyId) p.spotifyId=spotifyId;
  Object.assign(p, cover ? { cover } : {}, src ? { src } : {});
  lib.save();
  return p;
}

ipcMain.handle('link:add', async (_e, { input, resolved, asPlaylist } = {}) => {
  // Готовый список (из поиска, каталога, с телефона) проверяем: id, ссылки, без путей к файлам (lib/util.js cleanResolved)
  if (resolved?.tracks?.length>10000) throw Error('Больше 10 000 позиций. Разделите плейлист.');
  const r = resolved ? cleanResolved(resolved) : await R.resolve(String(input || ''));
  const tracks = lib.addList(r.tracks);
  let playlist = null;
  const playlists = [];
  if (asPlaylist && r.playlists && r.playlists.length) { // все плейлисты профиля SoundCloud
    for (const p of r.playlists) playlists.push(upsertPlaylist({ name: p.name, ids: p.ids.filter(id => lib.data.tracks[id]), cover: p.cover, src: p.url }));
  } else if (asPlaylist && r.name && r.tracks.length) playlist = upsertPlaylist({ name: r.name, ids: r.tracks.map(t => t.id), cover: r.cover, src: r.url });
  META.fillMeta(tracks);
  DL.scheduleOffline();
  return { tracks, playlist, playlists, name: r.name, order: lib.data.order };
});

ipcMain.handle('track:update', (_e, id, patch) => { const p = cleanPatch(patch); const t = lib.update(id, p); if ('liked' in p) { send('likes:changed',lib.data.playlists.find(x=>x.autoLikes)); DL.scheduleOffline(); } return t; });
// Несколько треков сразу (выделение в списке): { liked } и т. п.
ipcMain.handle('tracks:update', (_e, list, patch) => {
  const out = [], p = cleanPatch(patch);
  lib.deferLikes=true;
  try { for (const id of ids(list)) { const t = lib.update(id, p); if (t) out.push(t); } }
  finally { lib.deferLikes=false; }
  if ('liked' in p) {
    lib.syncLikes();
    send('likes:changed',lib.data.playlists.find(x=>x.autoLikes));
    DL.scheduleOffline();
  }
  return out;
});
ipcMain.handle('track:played', (_e, id) => { lib.played(id); });
function removeTrack(id, withFile) {
  const t = lib.data.tracks[id];
  DL.cancelDownload(id); // качается прямо сейчас — останавливаем, недокачанное убираем
  if (t && withFile && t.file) fs.rmSync(t.file, { force: true });
  lib.remove(id);
}
ipcMain.handle('track:remove', (_e, id, withFile) => { removeTrack(id, withFile); DL.syncFoldersSoon(); DL.offlineStatus(); });
ipcMain.handle('tracks:remove', (_e, ids, withFile) => { for (const id of ids || []) removeTrack(id, withFile); DL.syncFoldersSoon(); DL.offlineStatus(); return true; });

// Версия трека с эффектами → новый файл m4a в папке музыки и новый трек в библиотеке
const safeName = s => (s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 140);
ipcMain.handle('track:render', async (_e, id, fx, label) => {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) throw new Error('Трек не найден');
  const src = await ST.audioSource(t);
  const dir = settings().musicDir; fs.mkdirSync(dir, { recursive: true });
  const base = safeName(`${t.artist ? t.artist + ' - ' : ''}${t.title} (${label})`);
  let out = path.join(dir, base + '.m4a');
  for (let k = 2; fs.existsSync(out); k++) out = path.join(dir, `${base} ${k}.m4a`);
  let last = 0;
  await FXR.render(src, out, fx, t.duration || 0, pct => { if (pct - last >= 3) { last = pct; send('render:progress', { id, pct }); } });
  // Обложка: из источника (если есть), иначе скачиваем картинку
  const cover = t.thumb ? await DL.thumbFile(t.thumb).catch(() => null) : null; // та же обложка, что в окне (с диска или скачанная)
  const nt = {
    id: R.idOf(`${id}|${label}|${out}`), title: `${t.title} (${label})`, artist: t.artist, album: t.album || '',
    duration: Math.round((t.duration || 0) / (fx.speed || 1)), thumb: t.thumb, url: '', file: out,
    source: 'Linkbox', parent: id, fx, added: Date.now(),
  };
  await R.tag(out, cover && fs.existsSync(cover) ? cover : null, nt).catch(() => { });
  send('render:progress', { id, pct: 100 });
  return lib.addTracks([nt])[0];
});
ipcMain.handle('track:show', (_e, id) => {
  const t = lib.data.tracks[id];
  if (t?.file) shell.showItemInFolder(t.file);
  else if (t?.url && isWebUrl(t.url)) shell.openExternal(t.url);
});

ipcMain.handle('playlist:create', (_e, name, list) => { const p = lib.createPlaylist(str(name, 120).trim(), ids(list)); DL.scheduleOffline(); return p; });
ipcMain.handle('playlist:update', (_e, id, patch) => {
  patch = patch && typeof patch === 'object' ? patch : {};
  const q = {};
  if (patch.name != null) q.name = str(patch.name, 120).trim();
  if (patch.add) q.add = ids(patch.add);
  if (patch.tracks) q.tracks = ids(patch.tracks);
  if (isId(patch.removeTrack)) q.removeTrack = patch.removeTrack;
  const p = lib.updatePlaylist(id, q);
  if (p && 'offline' in patch) { p.offline = !!patch.offline; lib.save(); }
  DL.scheduleOffline();
  return p;
});
ipcMain.handle('playlist:delete', (_e, id) => { lib.deletePlaylist(id); DL.syncFoldersSoon(); });
// Умные плейлисты (src/smart.js): свои и поправленные готовые
ipcMain.handle('smart:save', (_e, def) => lib.saveSmart(def));
ipcMain.handle('smart:delete', (_e, id) => lib.deleteSmart(String(id || '')));

// Настройки из окна — только известные (lib/library.js DEFAULT_SETTINGS и ещё несколько). Список подключённых телефонов
// (их ключи) окно не меняет — только «Пустить» и «Отключить»; аватарка — только картинка data:image (она подставляется
// в стиль), имя — короткая строка, папка музыки и картинка фона — полный путь, адрес обновлений — http(s)
const AVA_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const SETTINGS_OK = new Set([...Object.keys(require('../lib/library').DEFAULT_SETTINGS), 'releasesNotify', 'searchSource', 'sideMini', 'vizMode', 'updateUrl']);
SETTINGS_OK.delete('devices');
SETTINGS_OK.add('syncMusic');SETTINGS_OK.add('syncWeb');
function cleanSettings(patch) {
  const p = {};
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) for (const k of Object.keys(patch)) {
    if (SETTINGS_OK.has(k)) p[k] = patch[k]; else console.warn('settings:set: такой настройки нет —', k);
  }
  if ('musicDir' in p && !(typeof p.musicDir === 'string' && (p.musicDir === '' || path.isAbsolute(p.musicDir)))) delete p.musicDir;
  if ('downloadFormat' in p && !['original','mp3','m4a','opus','flac','wav'].includes(p.downloadFormat)) delete p.downloadFormat;
  if ('downloadDir' in p && !(typeof p.downloadDir==='string' && (!p.downloadDir || path.isAbsolute(p.downloadDir)))) delete p.downloadDir;
  if ('bgImage' in p && !(p.bgImage === '' || (typeof p.bgImage === 'string' && path.isAbsolute(p.bgImage) && /\.(jpe?g|png|webp|gif)$/i.test(p.bgImage)))) delete p.bgImage;
  if ('profileAva' in p && !(p.profileAva === '' || (typeof p.profileAva === 'string' && p.profileAva.length < 4e6 && AVA_RE.test(p.profileAva)))) delete p.profileAva;
  if ('profileName' in p) p.profileName = str(p.profileName, 40);
  if ('updateUrl' in p && p.updateUrl && !isWebUrl(p.updateUrl)) delete p.updateUrl;
  if ('accentWhere' in p && !['all', 'main', 'mono'].includes(p.accentWhere)) delete p.accentWhere;
  if ('hotkeysOn' in p) p.hotkeysOn = p.hotkeysOn === true;
  if ('hotkeys' in p) p.hotkeys = require('../src/hotkeys').clean(p.hotkeys);
  if ('layout' in p) p.layout = require('../src/layout').clean(p.layout);
  if ('sideStyle' in p && !['normal', 'light', 'tiles', 'capsule'].includes(p.sideStyle)) delete p.sideStyle;
  if ('follows' in p) p.follows = require('../lib/releases').cleanFollows(p.follows);
  if ('releasesNotify' in p) p.releasesNotify = p.releasesNotify !== false;
  return p;
}
ipcMain.handle('settings:set', (_e, raw) => {
  const patch = cleanSettings(raw);
  const s = lib.setSettings(patch);
  if (['autoDownload', 'likedOffline', 'musicDir', 'offlineFolders'].some(k => k in patch)) DL.scheduleOffline();
  if ('phoneServer' in patch) { const { phone } = require('./phone'); if (patch.phoneServer) phone.start(); else phone.stop(); }
  if ('updateUrl' in patch && patch.updateUrl) require('./update').checkSoon();
  if ('discord' in patch || 'discordId' in patch) require('./discord').settingsChanged();
  if ('gameMode' in patch) require('./game').changed();
  if ('hotkeysOn' in patch || 'hotkeys' in patch) require('./hotkeys').apply();
  if ('follows' in patch) require('./releases').soon(); // подписались — его свежие релизы сразу в ленту
  return s;
});
ipcMain.handle('dialog:dir', async e => {
  const options={ properties: ['openDirectory','createDirectory'], defaultPath: (e.browser && settings().downloadDir)||settings().musicDir };
  const r = e.browser ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(S.win,options);
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:image', async () => {
  const r = await dialog.showOpenDialog(S.win, { properties: ['openFile'], filters: [{ name: 'Картинки', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
  return r.canceled ? null : r.filePaths[0];
});
// Аватарка профиля: выбранная картинка целиком (data:), окно само уменьшит её до 256×256 (src/app/hub.js)
ipcMain.handle('dialog:avatar', async () => {
  const r = await dialog.showOpenDialog(S.win, { properties: ['openFile'], filters: [{ name: 'Картинки', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] });
  if (r.canceled) return null;
  const f = r.filePaths[0];
  if (require('fs').statSync(f).size > 20 * 1048576) throw new Error('Картинка больше 20 МБ');
  const ext = require('path').extname(f).slice(1).toLowerCase();
  return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${require('fs').readFileSync(f).toString('base64')}`;
});
ipcMain.handle('clipboard:read', () => clipboard.readText());

Object.assign(module.exports, { upsertPlaylist });
