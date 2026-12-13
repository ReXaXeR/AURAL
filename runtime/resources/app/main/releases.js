// «Вышло новое» (lib/releases.js): свежие альбомы, синглы и EP любимых исполнителей из каталога Deezer.
// Через 4 минуты после запуска и потом каждые 3 часа; каждого исполнителя — не чаще раза в сутки, по одному с паузой.
// Лента — releases.json; новое — уведомление (на компьютере) и событие releases:new для окна и приложения для Android
// (там этот же файл собирается вместе с main/discover.js, уведомлений нет — только лента на главной).
// Подписки (настройка follows): есть — уведомления только об их релизах; подписались — сразу проверяем его (soon).
'use strict';
const electron = require('electron');
const { ipcMain } = electron;
const fs = require('fs');
const path = require('path');
const RL = require('../lib/releases');
const DZ = require('../lib/deezer');
const { lib, USER, ROOT, S, send, settings, showWin } = require('./core');

const FILE = path.join(USER, 'releases.json');
let st = RL.freshState();
try { st = RL.clean(JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch { st = RL.freshState(); }
const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(st)); } catch (e) { console.error('releases', e.message); } };
const out = () => ({ at: st.at, seen: st.seen, items: st.items });

// Уведомление Windows/Linux; не показалось (нет поддержки, Windows отказал) — подсказка в окне
function notify(n) {
  if (!n || settings().releasesNotify === false) return;
  const toast = () => send('toast', { text: `${n.title} — ${n.text}` });
  const N = electron.Notification;
  if (!N || !N.isSupported()) return toast();
  try {
    const x = new N({ title: n.title, body: n.text, silent: true, icon: path.join(ROOT, 'src', 'icon.png') });
    x.on('click', () => { showWin(); send('releases:open'); });
    x.on('failed', toast);
    x.show();
  } catch { toast(); }
}

const follows = () => RL.cleanFollows(settings().follows);
let busy = false, again = false;
// onlyFollows — только подписки (после «Подписаться»); идёт полная проверка — подписки проверим сразу после неё
async function run({ onlyFollows = false } = {}) {
  if (busy) { if (onlyFollows) again = true; return []; }
  const fl = follows();
  if (!S.online || S.quitting || (!lib.data.order.length && !fl.length) || settings().gameMode) return []; // игровой режим (main/game.js) — потом
  busy = true;
  try {
    // online() → false — проверка останавливается: и когда посреди неё включили игровой режим
    const found = await RL.check(st, lib.data, { dz: DZ, online: () => S.online && !S.quitting && !settings().gameMode, save, follows: fl, onlyFollows });
    if (found.length) { send('releases:new', out()); notify(RL.note(found, { follows: follows() })); }
    return found;
  } catch (e) { console.error('releases', e.message); return []; }
  finally { busy = false; if (again) { again = false; setTimeout(() => run({ onlyFollows: true }), 1000); } }
}
// Подписались — через пару секунд проверить подписки (нажали несколько раз подряд — одна проверка)
let soonT = null;
function soon() { clearTimeout(soonT); soonT = setTimeout(() => run({ onlyFollows: true }), 1500); }

ipcMain.handle('releases:get', () => out());
ipcMain.handle('releases:seen', () => { st.seen = Date.now(); save(); return true; });

function start() {
  setTimeout(run, 4 * 60e3);
  setInterval(run, 3 * 3600e3);
}

module.exports = { start, run, soon };
