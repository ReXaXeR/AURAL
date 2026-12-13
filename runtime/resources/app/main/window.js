// Окно, трей и адрес lbx://app — с него окно берёт интерфейс, звук и обложки.
'use strict';
const { app, BrowserWindow, ipcMain, protocol, net, shell, Tray, Menu, nativeImage, nativeTheme, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const R = require('../lib/resolve');
const { isWebUrl } = require('../lib/util');
const { ROOT, lib, send, S, settings, showWin } = require('./core');
const ST = require('./stream');
const DL = require('./downloads');
const WS = require('../lib/winstate');

const SRC = path.join(ROOT, 'src');
// Окну — только свои скрипты и файлы (lbx://app): даже если в разметку попадёт чужой текст, он не выполнится, а окно
// не сможет никуда его отправить. Картинки — свои, data: (аватарка) и blob: (обложка до сохранения).
// Автопроверки (tests/smoke, LBX_SHOT) из окна ещё изображают телефон — им можно к своему серверу на 127.0.0.1
const CSP = ["default-src 'self' lbx:", "script-src 'self' lbx:", "style-src 'self' lbx: 'unsafe-inline'", "img-src 'self' lbx: data: blob:",
  "media-src 'self' lbx: blob: data:", `connect-src 'self' lbx: data: blob:${process.env.LBX_SHOT ? ' http://127.0.0.1:*' : ''}`,
  "font-src 'self' lbx: data:", "worker-src 'self' lbx: blob:", "object-src 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');

function createWindow() {
  // Размер и место — как при прошлом запуске (lib/winstate.js; мониторы поменялись — как обычно, по центру)
  let st = null;
  try { st = WS.fit(settings().win, screen.getAllDisplays().map(d => d.workArea), { width: 820, height: 560 }); } catch (e) { require('../lib/warn').warn('window:bounds', e); }
  const win = S.win = new BrowserWindow({
    ...(st ? { x: st.x, y: st.y, width: st.width, height: st.height } : { width: 1280, height: 820 }), minWidth: 820, minHeight: 560,
    show: !process.env.LBX_CLI, backgroundColor: '#0b0b0c', title: 'Linkbox', autoHideMenuBar: true,
    icon: path.join(SRC, 'icon.png'),
    // sandbox: окно (и preload.js — ему хватает contextBridge и ipcRenderer) без доступа к Node и файлам
    webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  if (!process.env.LBX_CLI && st && st.max) win.maximize();
  keepBounds(win);
  win.loadURL('lbx://app/index.html');
  if (lib.recovered) win.webContents.once('did-finish-load', () => setTimeout(() => send('toast', { kind: 'error', text: lib.recovered.missing
    ? `Файл библиотеки пропал — восстановил из ${/\.tmp$/.test(lib.recovered.from) ? 'последней записи' : 'копии ' + path.basename(lib.recovered.from).replace(/^library-|\.json$/g, '')}`
    : lib.recovered.from
    ? `Файл библиотеки был повреждён — восстановил из копии ${path.basename(lib.recovered.from).replace(/^library-|\.json$/g, '')}. Испорченный файл сохранён рядом`
    : 'Файл библиотеки повреждён, а копий нет — испорченный файл сохранён рядом (library.json.broken-…)' }), 1500));
  // Крестик — в трей (если включено), музыка продолжает играть
  win.on('close', e => {
    if (!S.quitting && settings().closeToTray !== false && tray) { e.preventDefault(); win.hide(); }
  });
  // Ссылки из окна — в браузере, и только обычные веб-адреса (не file:, не программы)
  const openOut = url => { if (isWebUrl(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { openOut(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('lbx://')) { e.preventDefault(); openOut(url); } });
  return win;
}

// Размер и место окна — в настройки (win), чтобы после перезапуска окно открылось таким же. Развёрнутое — запоминаем
// «развёрнуто» и прежний обычный размер. Свёрнутое и во весь экран — не запоминаем
function keepBounds(win) {
  let t = 0;
  const save = () => {
    clearTimeout(t);
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const max = win.isMaximized(), v = WS.snap(max ? win.getNormalBounds() : win.getBounds(), max);
    if (v && !WS.same(v, settings().win)) lib.setSettings({ win: v });
  };
  const later = () => { clearTimeout(t); t = setTimeout(save, 800); };
  win.on('resize', later); win.on('move', later);
  win.on('maximize', save); win.on('unmaximize', save);
  win.on('close', save);
  win.on('session-end', save); // Windows выключается — запомнить сейчас (main/index.js затем пишет всё на диск)
}

// ── Трей ──
let tray = null;
const trayIcon = () => nativeImage.createFromPath(path.join(SRC,
  process.platform === 'win32' && !nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'tray-dark.png' : 'tray.png'));
function createTray() {
  try {
    tray = new Tray(trayIcon());
  } catch { tray = null; return; }
  // Windows: светлая панель задач — тёмный значок (светлый на ней не видно); следим за сменой темы
  if (process.platform === 'win32') nativeTheme.on('updated', () => { if (tray) tray.setImage(trayIcon()); });
  tray.setToolTip('Linkbox');
  tray.on('click', () => (S.win.isVisible() && S.win.isFocused() ? S.win.hide() : showWin()));
  updateTray();
}
function updateTray() {
  if (!tray) return;
  const now = S.now;
  const cmd = c => () => send('cmd', c);
  tray.setToolTip(now.has ? `${now.title}${now.artist ? ' — ' + now.artist : ''}` : 'Linkbox');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: now.has ? `${now.title}${now.artist ? ' — ' + now.artist : ''}`.slice(0, 60) : 'Ничего не играет', enabled: false },
    { type: 'separator' },
    { label: now.playing ? 'Пауза' : 'Играть', click: cmd('toggle') },
    { label: 'Следующий', click: cmd('next'), enabled: now.has },
    { label: 'Предыдущий', click: cmd('prev'), enabled: now.has },
    { label: 'Лайк', click: cmd('like'), enabled: now.has },
    { type: 'separator' },
    { label: 'Игровой режим', type: 'checkbox', checked: !!settings().gameMode, click: m => require('./game').set(m.checked) },
    { label: 'Изменить раскладку…', click: () => { showWin(); send('cmd', 'layout'); } },
    { label: 'Показать Linkbox', click: showWin },
    { label: 'Выход', click: () => { S.quitting = true; app.quit(); } },
  ]));
}
// Значок окна (заголовок, панель задач, Alt+Tab) — в цвет обложки, как знак в меню (src/app/look.js paintAppIcon):
// картинка data:image/png;base64 до 300 КБ; null — обычный значок. На macOS у окна значка нет — ничего
ipcMain.on('win:icon', (_e, png) => {
  const w = S.win;
  if (!w || w.isDestroyed() || typeof w.setIcon !== 'function') return;
  let img = null;
  if (png === null) img = nativeImage.createFromPath(path.join(SRC, 'icon.png'));
  else if (typeof png === 'string' && png.length < 300000 && png.startsWith('data:image/png;base64,')) img = nativeImage.createFromDataURL(png);
  if (img && !img.isEmpty()) w.setIcon(img);
});
ipcMain.on('now', (_e, d) => {
  const was = S.now;
  const changed = d.title !== was.title || d.playing !== was.playing || d.has !== was.has;
  S.now = d; if (changed) updateTray();
  if (d.playing && !was.playing) require('./game').audioPriority(); // звук пошёл — процесс звука Chromium выше обычного
});

// ── lbx://app ──
function registerProtocol() {
  protocol.handle('lbx', async req => {
    const u = new URL(req.url);
    try {
      // Всё отдаём с одного адреса lbx://app — иначе Web Audio глушит «чужой» звук, а canvas не читает обложки
      if (u.host !== 'app') return new Response('', { status: 404 });
      const p = decodeURIComponent(u.pathname);
      // Трек не включился: окну — одной запиской, почему и связь ли это (тогда оно попробует ещё раз), и в журнал.
      // s — сеанс плеера (main/stream.js: все куски одного включения — из одного источника)
      if (p.startsWith('/track/')) {
        const id = p.slice(7), sid = u.searchParams.get('s') || '';
        try { return await ST.serveTrack(id, req, sid); } catch (e) {
          // запись трека сменили, пока он готовился: этот запрос уже никому не нужен (окно включило новую) — не ошибка
          if (e && e.stale) return new Response('', { status: 409 });
          require('../lib/warn').warn('stream:play', e);
          send('track:error', { id, sid, text: R.humanError(e), net: R.connErr(e) || !!(e && e.retry) });
          return new Response(String(e && e.message), { status: 500 });
        }
      }
      if (p === '/thumb/' || p === '/thumb') { // обложки через главный процесс
        const src = u.searchParams.get('u');
        if (!/^(https?:\/\/|file:)/.test(src || '')) return new Response('', { status: 400 }); // file: — только свои обложки (проверяет thumbFile)
        const f = await DL.thumbFile(src).catch(() => null); // храним на диске — нужны и без интернета
        if (!f) return new Response('', { status: 404 });
        const b = fs.readFileSync(f);
        const type = b[0] === 0xff ? 'image/jpeg' : b[0] === 0x89 ? 'image/png' : b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : b[0] === 0x47 ? 'image/gif' : 'image/jpeg';
        return new Response(b, { headers: { 'Content-Type': type, 'Cache-Control': 'max-age=604800' } });
      }
      if (p === '/img/' || p === '/img') { // своя картинка фона
        const f = settings().bgImage;
        return f && /\.(jpe?g|png|webp|gif)$/i.test(f) && fs.existsSync(f) ? net.fetch(pathToFileURL(f).href) : new Response('', { status: 404 });
      }
      const file = path.normalize(path.join(SRC, p));
      if (!file.startsWith(SRC + path.sep)) return new Response('', { status: 403 });
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response('', { status: 404 });
      const r = ST.serveFile(file, req, ST.UI);
      if (file.endsWith('.html')) r.headers.set('Content-Security-Policy', CSP);
      return r;
    } catch (e) {
      send('toast', { kind: 'error', text: R.humanError(e) });
      return new Response(e.message, { status: 500 });
    }
  });
}

Object.assign(module.exports, { createWindow, createTray, registerProtocol, updateTray, hasTray: () => !!tray });
