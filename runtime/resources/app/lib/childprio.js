// Программы, которые запускает Linkbox (yt-dlp, ffmpeg, fpcalc, whisper): в игровом режиме — с приоритетом «ниже
// обычного», чтобы уступали процессор игре. Сам Linkbox (главный процесс) — обычный: через него идёт звук трека,
// а на Windows новый процесс наследует приоритет родителя — поэтому каждой программе ставим свой сразу после запуска.
// Включает и выключает main/game.js (set). Здесь — без Electron; на телефоне (android/js/node) не делает ничего
'use strict';
const os = require('os');

let want = null; // приоритет для новых программ (os.constants.priority) или null — как у самого Linkbox
const set = p => { want = typeof p === 'number' ? p : null; };
// child — то, что вернул spawn/execFile; его же и возвращаем
function apply(child) {
  if (want != null && child && child.pid && typeof os.setPriority === 'function') { try { os.setPriority(child.pid, want); } catch { } }
  return child;
}
module.exports = { set, apply, get: () => want };
