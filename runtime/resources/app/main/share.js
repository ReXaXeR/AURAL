// Поделиться плейлистом: файл «Название.linkbox» (обычный JSON: название, обложка, треки со ссылками).
// Друг перетаскивает файл в окно Linkbox (или «Открыть с помощью → Linkbox») — плейлист появляется у него,
// треки, которые у него уже есть, не дублируются. Звук в файле не передаётся — только ссылки и названия.
'use strict';
const { ipcMain, dialog, app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PF = require('../lib/playlist-file');
const { appendExtension, packetText } = require('./playlist-share-export');
const { selectPlaylist } = require('../lib/playlist-share');
const { savePlaylist } = require('../lib/playlist-save');
const { lib, S, send, showWin } = require('./core');

// Папка для сохранения — общий помощник (lib/save-dir.js): загрузки, документы, домашняя. Без запасных вариантов
// app.getPath('downloads') на Linux без папки «Загрузки» падал ещё до диалога — «Поделиться» молча не работало
const saveDir = () => require('../lib/save-dir').saveDir({ getPath: k => app.getPath(k), exists: p => fs.statSync(p).isDirectory(), fallback: () => os.homedir() });

ipcMain.handle('playlist:share', async (_e, id) => {
  const projected = selectPlaylist(lib.data, id);
  const privacy = `Поделиться плейлистом «${projected.name}»?\n\nТреков в файле: ${projected.total}. В пакет войдут названия и точный порядок всех именованных треков (включая повторы), а также только безопасные публичные ссылки. Аудиофайлы, локальные пути, лайки и личные заметки о версиях не передаются.${projected.missing ? `\n\nТреков без публичного источника: ${projected.missing}. Получатель сможет найти для них версию только вручную.` : ''}\n\nСохраните файл и отправьте его другу сами. Linkbox ничего не отправляет автоматически.`;
  const confirm = await dialog.showMessageBox(S.win, { type: 'warning', title: 'Поделиться плейлистом', message: privacy, buttons: ['Продолжить', 'Отмена'], defaultId: 1, cancelId: 1, noLink: true });
  if (confirm.response !== 0) return null;
  const r = await dialog.showSaveDialog(S.win, { title: 'Сохранить плейлист для друга', defaultPath: path.join(saveDir(), PF.safeName(projected.name) + '.lbxshare'), filters: [{ name: 'Плейлист Linkbox', extensions: ['lbxshare'] }] });
  if (r.canceled || !r.filePath) return null;
  const file = appendExtension(r.filePath);
  const text = packetText(projected, lib.data);
  try { fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 }); }
  catch (e) { if (e.code === 'EEXIST') throw new Error('Файл уже существует — выберите новое имя'); throw e; }
  return { file, count: projected.total, missing:projected.missing, skipped: projected.skipped, repeated:projected.repeated };
});

ipcMain.handle('playlist:export', async (_e, ref) => {
  let name, ids, cover = '';
  if (ref && Array.isArray(ref.ids)) { name = ref.name || 'Мои треки'; ids = ref.ids; cover = ref.cover || ''; } // «Любимые», умный плейлист, выделение
  else if (ref && ref.id) { const p = lib.data.playlists.find(x => x.id === ref.id); if (!p) throw new Error('Плейлист не найден'); ({ name, cover } = p); ids = p.tracks; }
  else { name = (ref && ref.name) || 'Мои треки'; ids = (ref && ref.ids) || []; }
  if (!ids || !ids.length) throw new Error('В плейлисте нет треков');
  const data = PF.pack({ name, ids, cover }, lib.data.tracks);
  if (!data.tracks.length) throw new Error('В плейлисте нет треков, которые можно передать (нет ссылки или названия для поиска)');
  if (data.tracks.length > PF.MAX) throw new Error(`В одном файле можно передать не больше ${PF.MAX} треков`);
  return savePlaylist(data, { directory: saveDir(), choose: defaultPath => {
    showWin();
    const options = { title: 'Сохранить плейлист для друга', defaultPath,
      filters: [{ name: 'Плейлист Linkbox', extensions: ['linkbox'] }] };
    const win = S.win;
    return win && !win.isDestroyed() ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
  } });
});

// ── Приём ──
function importText(text) {
  const pl = PF.parse(text);
  const list = PF.matchExisting(pl.tracks, lib.data);
  // Две строки файла могут указывать на один трек (например, исходник и эффект).
  const unique = new Map();
  for (const row of list) if (!unique.has(row.t.id)) unique.set(row.t.id, row);
  const fresh = [...unique.values()].filter(x => !x.had).map(x => x.t);
  if (fresh.length) lib.addList(fresh);
  const ids = [...unique.keys()];
  let name = pl.name;
  for (let k = 2; lib.data.playlists.some(p => p.name === name); k++) name = `${pl.name} (${k})`;
  const p = lib.createPlaylist(name, ids);
  if (pl.cover) { p.cover = pl.cover; lib.save(); }
  require('./meta').fillMeta(fresh);
  require('./downloads').scheduleOffline();
  return { playlist: p, added: fresh.length, had: unique.size - fresh.length, tracks: fresh, order: lib.data.order };
}
ipcMain.handle('playlist:importText', (_e, text) => importText(text));
ipcMain.handle('playlist:import', async () => {
  const r = await dialog.showOpenDialog(S.win, { title: 'Открыть плейлист Linkbox', properties: ['openFile'], filters: [{ name: 'Плейлист Linkbox', extensions: ['linkbox', 'json'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return importFile(r.filePaths[0]);
});
function importFile(file) {
  const st = fs.statSync(file);
  if (st.size > 20 * 1048576) throw new Error('Файл слишком большой для плейлиста');
  return importText(fs.readFileSync(file, 'utf8'));
}

// «Открыть с помощью → Linkbox» и двойной щелчок по .linkbox: путь приходит в аргументах запуска
const fromArgv = argv => (argv || []).filter(a => /\.linkbox$/i.test(a) && fs.existsSync(a));
function openFiles(files) {
  for (const f of files) {
    try { const r = importFile(f); send('playlist:imported', r); }
    catch (e) { send('toast', { kind: 'error', text: `${path.basename(f)}: ${e.message}` }); }
  }
  if (files.length) showWin();
}
function start() {
  const first = fromArgv(process.argv.slice(1));
  if (first.length && S.win) S.win.webContents.once('did-finish-load', () => setTimeout(() => openFiles(first), 1500));
  app.on('second-instance', (_e, argv) => openFiles(fromArgv(argv)));
}

Object.assign(module.exports, { start, importText });
