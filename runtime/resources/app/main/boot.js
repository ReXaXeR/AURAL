// Какой код запускать: встроенный (из папки программы) или установленное обновление
// (main/update.js кладёт его в <папка данных>/updates/<версия>, состояние — в updates/current.json).
// Обновление, которое дважды подряд не дошло до открытого окна, помечается плохим — снова запускается встроенный код.
// Здесь нет Electron — только файлы, чтобы это можно было проверить в tests/.
'use strict';
const fs = require('fs');
const path = require('path');
const { cmpVersion } = require('../lib/util');

const stateFile = userData => path.join(userData, 'updates', 'current.json');
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function write(f, d) {
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(d)); fs.renameSync(f + '.tmp', f); } catch { }
}
// Запуск из исходников (как у разработчика): обновляется самим git, пакеты не ставим
const isDev = base => fs.existsSync(path.join(base, '.git'));

// → папка обновления или null (запускать встроенный код)
function pick(base, userData, electronMajor) {
  if (isDev(base) || process.env.LBX_NO_UPDATE) return null;
  const f = stateFile(userData), cur = read(f);
  if (!cur || !cur.version || cur.bad) return null;
  const baseVer = (read(path.join(base, 'package.json')) || {}).version;
  if (cmpVersion(cur.version, baseVer) <= 0) return null; // встроенный код не старше — например, поставили новую сборку целиком
  if (String(cur.electron) !== String(electronMajor)) return null;
  const dir = path.join(userData, 'updates', cur.version);
  if (!fs.existsSync(path.join(dir, 'main', 'index.js'))) return null;
  if ((cur.tries || 0) >= 2) { write(f, { ...cur, bad: true, badAt: Date.now() }); return null; }
  write(f, { ...cur, tries: (cur.tries || 0) + 1 });
  return dir;
}
// Окно открылось — версия рабочая
function started(userData, version) {
  const f = stateFile(userData), cur = read(f);
  if (cur && cur.version === version && cur.tries) write(f, { ...cur, tries: 0 });
}
function markBad(userData) {
  const f = stateFile(userData), cur = read(f);
  if (cur) write(f, { ...cur, bad: true, badAt: Date.now() });
}
function install(userData, version, electron) {
  write(stateFile(userData), { version, electron: String(electron), tries: 0, at: Date.now() });
}

module.exports = { pick, started, markBad, install, isDev, stateFile, read };
