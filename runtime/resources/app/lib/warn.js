// Журнал для мест, где ошибку раньше молча глотали (catch { }). Пишем не чаще N раз в минуту и не больше
// max записей за запуск; одинаковые подряд — со счётчиком. Окно программы этим не забиваем: пишет в файл,
// который показывает Настройки → «Проблемы» (если включено), плюс console.warn для запуска из терминала.
'use strict';
const MAX_PER_MIN = 30, MAX_TOTAL = 500;
let sink = null, count = 0, windowStart = 0, perMin = 0, suppressed = 0, lastKey = '', same = 0;
const recent = [];

function setSink(fn) { sink = typeof fn === 'function' ? fn : null; }
function warn(where, e) {
  const msg = e && e.message ? e.message : String(e == null ? '' : e);
  const key = where + '|' + msg;
  if (key === lastKey) same++; else { same = 0; lastKey = key; }
  const now = Date.now();
  if (now - windowStart > 60e3) { windowStart = now; perMin = 0; }
  if (perMin >= MAX_PER_MIN || count >= MAX_TOTAL) { suppressed++; return null; }
  perMin++; count++;
  const line = `${new Date(now).toISOString().slice(11, 19)} ${where}: ${msg}${same > 1 ? ` (×${same + 1})` : ''}`;
  recent.push(line); if (recent.length > 200) recent.shift();
  try { if (sink) sink(line, e); else console.warn('[warn]', line); } catch { }
  return line;
}
const stats = () => ({ count, suppressed });
const list = () => recent.slice();

module.exports = { warn, setSink, stats, list };
