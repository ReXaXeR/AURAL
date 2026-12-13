// Изменить трек: название, исполнитель, альбом, обложка (своя картинка или из каталога). Скачанный файл
// получает новые теги и обложку и переименовывается в «Исполнитель - Название»; папки офлайна пересобираются.
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const R = require('../lib/resolve');
const { isWebUrl } = require('../lib/util');
const { lib, send, USER } = require('./core');

const COVERS = path.join(USER, 'covers');
const str = (v, n) => String(v == null ? '' : v).replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Своя обложка лежит в <данные>/covers и записывается в трек как file://… (окно берёт её через lbx://app/thumb)
const isOwnCover = u => { try { return /^file:/.test(u || '') && path.dirname(fileURLToPath(u)) === COVERS && fs.existsSync(fileURLToPath(u)); } catch { return false; } };
const ownCoverPath = u => (isOwnCover(u) ? fileURLToPath(u) : null);

function saveCover(id, file) {
  if (!/\.(jpe?g|png|webp|gif)$/i.test(file) || !fs.existsSync(file)) throw new Error('Обложка — картинка JPG, PNG, WebP или GIF');
  if (fs.statSync(file).size > 15 * 1048576) throw new Error('Картинка слишком большая (больше 15 МБ)');
  fs.mkdirSync(COVERS, { recursive: true });
  const dst = path.join(COVERS, `${id}-${Date.now().toString(36)}${path.extname(file).toLowerCase()}`);
  fs.copyFileSync(file, dst);
  return pathToFileURL(dst).href;
}

ipcMain.handle('track:edit', async (_e, id, patch) => {
  const t = lib.data.tracks[id];
  if (!t) throw new Error('Трек не в библиотеке');
  const was = { title: t.title, artist: t.artist, thumb: t.thumb };
  const p = {};
  if (patch.title != null) { const v = str(patch.title, 300); if (!v) throw new Error('Название не может быть пустым'); p.title = v; }
  if (patch.artist != null) p.artist = str(patch.artist, 300);
  if (patch.album != null) p.album = str(patch.album, 300);
  if (patch.coverFile) p.thumb = saveCover(id, patch.coverFile);
  else if (patch.coverUrl && isWebUrl(patch.coverUrl)) p.thumb = patch.coverUrl;
  // Трек из каталога/Shazam ещё без ссылки — ищем на YouTube уже по новым данным
  if (!t.url && t.search && (p.title || p.artist)) p.search = `${p.artist ?? t.artist} - ${p.title ?? t.title}`;
  p.edited = Date.now();
  lib.update(id, p);
  // Старую свою обложку, если её заменили, удаляем
  if (p.thumb && was.thumb !== p.thumb) { const old = ownCoverPath(was.thumb); if (old) fs.rmSync(old, { force: true }); }
  // Название сменилось — текст песни ищем заново (кроме выбранного вручную)
  if (p.title !== was.title || p.artist !== was.artist) {
    try { const LY = require('./lyrics').lyrics; const c = LY.read(id); if (c && !c.manual) fs.rmSync(LY.file(id), { force: true }); } catch { }
  }
  let warn = '';
  if (t.file && fs.existsSync(t.file)) {
    try { await retag(t); } catch (e) { warn = 'Данные сохранены, но файл не обновился: ' + e.message; }
  }
  require('./downloads').syncFoldersSoon();
  send('track:changed', lib.data.tracks[id]);
  return { track: lib.data.tracks[id], warn };
});

// Теги и обложка в файле, имя файла — «Исполнитель - Название» (если такое имя свободно)
async function retag(t) {
  const DL = require('./downloads');
  const cover = ownCoverPath(t.thumb) || (isWebUrl(t.thumb) ? await DL.thumbFile(t.thumb).catch(() => null) : null);
  await R.tag(t.file, cover, t);
  const dir = path.dirname(t.file), ext = path.extname(t.file);
  const want = (t.artist ? `${t.artist} - ${t.title}` : t.title).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!want || path.basename(t.file, ext) === want) return;
  let dst = path.join(dir, want + ext);
  for (let k = 2; fs.existsSync(dst) && k < 50; k++) dst = path.join(dir, `${want} (${k})${ext}`);
  if (fs.existsSync(dst)) return;
  fs.renameSync(t.file, dst);
  lib.update(t.id, { file: dst });
}

Object.assign(module.exports, { ownCoverPath, isOwnCover, COVERS });
