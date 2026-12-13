// Клавиши «везде»: управлять музыкой из любой программы — когда Linkbox свёрнут, в трее или идёт игра (globalShortcut).
// По умолчанию выключены (настройка hotkeysOn). Действия и сочетания по умолчанию — src/hotkeys.js, свои — hotkeys в
// настройках (только изменённые). Сочетание, которое уже держит другая программа, система не отдаёт — тогда в настройках
// «занято, выберите другое». Пока в настройках записывают новое сочетание, клавиши отпущены (pause): иначе нажатие
// перехватил бы Linkbox же, и окно его не увидело бы.
'use strict';
const { app, globalShortcut, ipcMain, Notification } = require('electron');
const path = require('path');
const HK = require('../src/hotkeys');
const { ROOT, S, send, settings, showWin } = require('./core');

let status = {}, paused = false, pauseT = 0, last = null;
// Зарегистрировать заново (включили, выключили, поменяли сочетание). Возвращает { действие: { acc, ok, err } }
function apply() {
  try { globalShortcut.unregisterAll(); } catch { }
  status = {};
  const s = settings();
  if (!s.hotkeysOn || paused) return status;
  const seen = new Set();
  for (const a of HK.merge(s.hotkeys)) {
    if (!a.acc) { status[a.id] = { acc: '', ok: false, err: '' }; continue; }
    if (seen.has(a.acc)) { status[a.id] = { acc: a.acc, ok: false, err: 'twice' }; continue; }
    seen.add(a.acc);
    let ok = false;
    try { ok = globalShortcut.register(a.acc, () => run(a.id)); } catch { ok = false; }
    status[a.id] = { acc: a.acc, ok: !!ok, err: ok ? '' : 'busy' };
  }
  return status;
}
// Нажали сочетание. Окно — показать или спрятать (спрятать — в трей, если он есть, иначе свернуть); остальное делает окно
// (src/app/hotkeys.js hotkeyRun), причём «от лица пользователя» (userGesture): «Узнать, что играет» записывает звук
// компьютера, а это окну можно только по действию человека
function run(id) {
  const w = S.win;
  if (!w || w.isDestroyed()) return;
  if (id === 'window') {
    if (w.isVisible() && !w.isMinimized() && w.isFocused()) { if (require('./window').hasTray()) w.hide(); else w.minimize(); }
    else showWin();
    return;
  }
  if (!HK.ACTIONS.some(a => a.id === id)) return;
  w.webContents.executeJavaScript(`typeof hotkeyRun === 'function' && hotkeyRun(${JSON.stringify(id)})`, true).catch(() => { });
}
// Что получилось («♥ Добавлено в Любимые — …»): окно перед глазами — подсказка в нём (если нужна), иначе — тихое
// уведомление системы (без звука, фокус не забирает); новое заменяет прошлое
function note(n) {
  if (!n || typeof n.text !== 'string' || !n.text) return;
  const text = n.text.slice(0, 200), w = S.win;
  const seen = w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused();
  if (seen) { if (n.inWindow) send('toast', { text }); return; }
  // Игровой режим — без всплывающих окошек поверх игры (такое окошко поверх игры на весь экран сбивает ей кадры)
  if (settings().gameMode) return;
  try {
    if (!Notification || !Notification.isSupported()) throw new Error('нет уведомлений');
    if (last) { try { last.close(); } catch { } }
    const x = last = new Notification({ title: typeof n.title === 'string' && n.title ? n.title.slice(0, 80) : 'Lyrics CLI', body: text, silent: true, icon: path.join(ROOT, 'src', 'icon.png') });
    x.on('click', showWin);
    x.show();
  } catch { send('toast', { text }); }
}
function list() {
  return { on: !!settings().hotkeysOn, paused, list: HK.merge(settings().hotkeys).map(a => ({ ...a, ok: false, err: '', ...(status[a.id] || {}) })) };
}
ipcMain.handle('hotkeys:get', () => list());
// Записывают сочетание в настройках — отпустить клавиши (не дольше 30 с), потом взять снова
ipcMain.handle('hotkeys:pause', (_e, on) => {
  paused = !!on; clearTimeout(pauseT);
  if (paused) pauseT = setTimeout(() => { paused = false; apply(); }, 30e3);
  apply(); return list();
});
ipcMain.on('hotkey:note', (_e, n) => note(n));

function start() {
  // One-time setup in the console profile. Leave customized shortcuts alone.
  const s=settings();
  if (process.env.LBX_CLI && !s.cliVolumeSetup) {
    const patch={cliVolumeSetup:true};
    if (!s.hotkeysOn && !Object.keys(s.hotkeys||{}).length) {
      patch.hotkeysOn=true;
      patch.hotkeys=Object.fromEntries(HK.ACTIONS.filter(a=>!['volUp','volDown'].includes(a.id)).map(a=>[a.id,'']));
    }
    require('./core').lib.setSettings(patch);
  }
  apply();
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { } });
}
Object.assign(module.exports, { start, apply, run, note, list });
