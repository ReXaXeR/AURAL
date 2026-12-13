// История прослушиваний и статистика (lib/history.js). Прослушивание приходит, когда трек сменился или закончился:
// сколько секунд он реально звучал. Меньше 30 секунд (или половины короткого трека) — не считается.
'use strict';
const { ipcMain } = require('electron');
const path = require('path');
const { History } = require('../lib/history');
const { USER, findTrack } = require('./core');

const H = new History(path.join(USER, 'history.jsonl'));

// sec — сколько звучал; src — 'pc' или 'phone' (с телефона подставляет main/phone.js)
ipcMain.handle('track:listened', (_e, id, sec, src = 'pc') => {
  const t = findTrack(id);
  if (!t) return null;
  sec = Math.round(+sec || 0);
  const need = t.duration > 0 ? Math.min(30, t.duration / 2) : 30;
  if (sec < need) return null;
  return H.add({ id, at: Date.now() - sec * 1000, s: sec, t: t.title, a: t.artist || '', d: t.duration || 0, u: t.url || '', th: t.thumb || '', src });
});

const DAY = 86400e3;
function range(period) {
  const now = Date.now(), d = new Date(); d.setHours(0, 0, 0, 0);
  const today = d.getTime();
  if (period === 'today') return { from: today, to: now };
  if (period === 'week') return { from: today - 6 * DAY, to: now };
  if (period === 'month') return { from: today - 29 * DAY, to: now };
  if (period === 'year') { const y = new Date(today); y.setMonth(y.getMonth() - 11, 1); return { from: y.getTime(), to: now }; }
  return { from: 0, to: now };
}
ipcMain.handle('history:stats', (_e, period = 'week') => ({ period, ...H.stats(range(period)) }));
ipcMain.handle('history:recent', (_e, n = 50) => H.recent(Math.min(500, +n || 50)));

Object.assign(module.exports, { H });
