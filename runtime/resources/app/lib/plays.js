// Прослушивания трека на нескольких устройствах (компьютер, телефоны) — без потерь. У каждого устройства свой счётчик
// (pd: { устройство: сколько раз послушали на нём }), p0 — сколько было до счётчиков (старые версии, перенос).
// plays = p0 + сумма pd — его показываем и по нему сортируем. Сводятся честно: было 10, на компьютере послушали 2 раза,
// на телефоне без сети — 3, после синхронизации 15 (раньше было «больше из двух» — 13). Старая версия на другой стороне
// счётчиков не знает — тогда как раньше: не меньше, чем у неё.
'use strict';
const sum = pd => { let s = 0; if (pd && typeof pd === 'object') for (const v of Object.values(pd)) if (Number.isFinite(v) && v > 0) s += v; return s; };
const dev = d => typeof d === 'string' && /^[a-z0-9]{4,20}$/.test(d);

// +1 прослушивание на устройстве d → { plays, pd, p0 } (поля трека)
function bump(t, d) {
  const prev = t.plays || 0;
  if (!dev(d)) return { plays: prev + 1 };
  const pd = { ...(t.pd && typeof t.pd === 'object' && !Array.isArray(t.pd) ? t.pd : {}) };
  pd[d] = (Number.isFinite(pd[d]) ? pd[d] : 0) + 1;
  const s = sum(pd);
  const p0 = Math.max(Number.isFinite(t.p0) ? t.p0 : 0, prev + 1 - s);
  return { plays: p0 + s, pd, p0 };
}
// Свести прослушивания одного трека с двух сторон → { plays } или { plays, pd, p0 }
function merge(x, y) {
  const pd = {};
  for (const src of [x.pd, y.pd]) if (src && typeof src === 'object') for (const [k, v] of Object.entries(src)) if (dev(k) && Number.isFinite(v) && v > (pd[k] || 0)) pd[k] = v;
  const s = sum(pd);
  const base = Math.max(Number.isFinite(x.p0) ? x.p0 : 0, Number.isFinite(y.p0) ? y.p0 : 0);
  const total = Math.max(x.plays || 0, y.plays || 0, base + s);
  return s ? { plays: total, pd, p0: total - s } : { plays: total };
}
// Свой номер устройства для счётчика (в настройках библиотеки — они между устройствами не ездят)
function devId(lib) {
  const s = lib.data.settings;
  if (!dev(s.devId)) { s.devId = require('crypto').randomBytes(5).toString('hex'); lib.save(); }
  return s.devId;
}

module.exports = { bump, merge, sum, devId };
