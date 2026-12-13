// Размер и место окна между запусками (настройка win: { x, y, width, height, max }). Здесь — только расчёт без
// Electron: куда поставить окно по сохранённому, если мониторы с тех пор поменялись (второй отключили, разрешение
// сменили — например, игра на своём разрешении). Окно, которое оказалось бы за экраном, ставим как обычно.
'use strict';

const num = v => typeof v === 'number' && Number.isFinite(v);
// Пересечение двух прямоугольников { x, y, width, height }: { w, h } видимой части (0, если не пересекаются)
function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? { w, h } : { w: 0, h: 0 };
}

// saved — из настроек; areas — рабочие области мониторов (без панели задач); min — { width, height } окна.
// → { x, y, width, height, max } или null (поставить окно как обычно)
function fit(saved, areas, min = { width: 820, height: 560 }) {
  if (!saved || typeof saved !== 'object' || !Array.isArray(areas) || !areas.length) return null;
  const { x, y, width, height } = saved;
  if (![x, y, width, height].every(num) || width < 100 || height < 100) return null;
  const r = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  // монитор, на который приходится больше всего окна
  let best = null, most = 0, vis = null;
  for (const a of areas) { if (!a || ![a.x, a.y, a.width, a.height].every(num)) continue; const o = overlap(r, a); if (o.w * o.h > most) { most = o.w * o.h; best = a; vis = o; } }
  // на экране — заметная часть окна (хотя бы 160×80) и его верхний край: окно можно взять мышью за заголовок
  if (!best || vis.w < 160 || vis.h < 80 || r.y < best.y - 8 || r.y > best.y + best.height - 40) return null;
  // не больше монитора и не меньше допустимого
  const w = Math.max(Math.min(r.width, best.width), Math.min(min.width, best.width));
  const h = Math.max(Math.min(r.height, best.height), Math.min(min.height, best.height));
  // целиком внутрь монитора
  const nx = Math.min(Math.max(r.x, best.x), best.x + best.width - w);
  const ny = Math.min(Math.max(r.y, best.y), best.y + best.height - h);
  return { x: nx, y: ny, width: w, height: h, max: saved.max === true };
}

// Что сохранить: обычные (не развёрнутые) размеры и место плюс «развёрнуто». null — сохранять нечего
function snap(bounds, max) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(num)) return null;
  return { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height), max: !!max };
}
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && !!a.max === !!b.max;

module.exports = { fit, snap, same, overlap };
