// Linkbox — главный процесс: собирает части и открывает окно.
//   core.js        библиотека, папки, окно, события            stream.js     звук трека (файл → кэш → сайт)
//   unavailable.js недоступные → замена с YouTube, SoundCloud    downloads.js  скачивание, офлайн, обложки, сеть
//   meta.js        исполнитель, обложки, длительность в фоне      tracks.js     ссылки, треки, плейлисты, настройки
//   lyrics.js      тексты, перевод, распознавание слов           discover.js   похожие, волна, главная
//   shazam.js      узнать трек                                   spotify.js    импорт из Spotify
//   history.js     история прослушиваний и статистика            dupes.js      одинаковые треки
//   phone.js       телефон                                       ytdlp.js      обновление yt-dlp
//   update.js      обновления самого Linkbox (boot.js — какой код запускать)   window.js  окно, трей, lbx://app
//   search.js      поиск: песни, исполнители, по словам; страница исполнителя  listen.js  «что играет?» по звуку
//   loudness.js    выравнивание громкости (LUFS)                share.js      плейлист файлом для друга
//   discord.js     «Слушает …» в Discord                         edit.js       изменить название, обложку
//   releases.js    «Вышло новое»: свежие релизы любимых исполнителей
//   game.js        игровой режим: без визуала и фоновых задач, пониженный приоритет
//   hotkeys.js     клавиши «везде» — в любой программе (globalShortcut)
'use strict';
const { app, protocol, ipcMain } = require('electron');

app.setName('Lyrics CLI');
if (process.env.LBX_DATA) app.setPath('userData', process.env.LBX_DATA); // отдельная папка для тестов
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// Окно со звуком Chromium не опускает в «фоновый» приоритет (Idle), когда оно спрятано — под игрой, в трее: на паузе
// спрятанное окно было Idle, и трек, включённый из-под игры (клавишами, из трея), ждал, пока игра отпустит процессор.
// Процесс звука Chromium поднимает main/game.js (audioPriority)
app.commandLine.appendSwitch('disable-renderer-backgrounding');

protocol.registerSchemesAsPrivileged([{
  scheme: 'lbx',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

const C = require('./core');
// Игровой режим «без видеокарты» (main/game.js): решается до запуска окна, поэтому — только после перезапуска
if (C.settings().gameMode && C.settings().gameNoGpu) app.disableHardwareAcceleration();
// Части обращаются друг к другу только во время работы, поэтому порядок здесь не важен
const parts = ['stream', 'unavailable', 'downloads', 'meta', 'tracks', 'lyrics', 'discover', 'shazam', 'spotify', 'history', 'dupes', 'ytdlp', 'update',
  'search', 'listen', 'loudness', 'discord', 'share', 'edit', 'releases', 'game', 'hotkeys'].map(n => require('./' + n));
require('./portable');
const { phone } = require('./phone');
require('./hubsync'); // прототип общей библиотеки — только с переключателем для проверок (main/core.js HUB)
const W = require('./window');

app.on('second-instance', C.showWin);

app.whenReady().then(() => {
  if (C.settings().phoneServer !== false) phone.start();
  W.registerProtocol();
  const win = W.createWindow();
  if (!process.env.LBX_CLI) W.createTray();
  if (process.env.LBX_CLI) require('./terminal').connect(win);
  for (const p of parts) if (typeof p.start === 'function') p.start();
  // Версия рабочая, когда окно загрузило библиотеку и показало первый экран (src/app/start.js → app:ready), а не когда
  // просто загрузился HTML: обновление с ошибкой в скриптах окна дважды не дойдёт сюда — и откатится (main/boot.js)
  ipcMain.handle('app:ready', () => { require('./boot').started(C.USER, C.PKG.version); return true; });

  // Windows при выключении, перезагрузке и выходе из системы закрывает программу без before-quit: библиотеку (с
  // настройками) и сохранённое окном (очередь, место в треке) пишем на диск сразу. Linux и macOS — powerMonitor
  win.on('session-end', lastSave);
  require('electron').powerMonitor.on('shutdown', lastSave);
});
function lastSave() {
  try { C.lib.flush(); } catch (e) { console.error('library', e.message); }
  try { require('electron').session.defaultSession.flushStorageData(); } catch { }
}

app.on('window-all-closed', () => { C.lib.flush(); app.quit(); });
app.on('before-quit', () => { C.S.quitting = true; C.lib.flush(); });
