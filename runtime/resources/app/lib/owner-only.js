// «Только для владельца» на Windows — для файлов с ключами и кодами тестового хранилища (lib/sync-server.js,
// tools/sync-server.js, tools/hub-snapshot.js). На Linux и macOS это права 0600 у файла и 0700 у папки — их ставят
// там же (mode, chmod), а здесь ничего не делаем. На Windows таких прав нет: Node принимает mode и chmod, но меняет
// только «только чтение», и файл открыт всем, кому открыта папка. Поэтому на Windows — список доступа (icacls):
// наследование от папки выключено, доступ — только у этого пользователя, системы и администраторов (как root на Linux).
// Новые файлы в такой папке получают те же права. Не получилось — ошибка: ключ не должен лечь в файл, открытый другим.
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

const WIN = process.platform === 'win32';
const sys32 = exe => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);
let me = '';
// Кто запустил: SID (не зависит от языка Windows и букв в имени)
function userSid() {
  if (!me) {
    const m = /S-1-5-[\d-]+/.exec(execFileSync(sys32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }));
    if (!m) throw new Error('не удалось узнать учётную запись (whoami)');
    me = m[0];
  }
  return me;
}
// Файл или папка (dir: true) p — уже созданные — только для владельца. Не Windows — ничего
function restrict(p, { dir = false } = {}) {
  if (!WIN) return;
  const inh = dir ? '(OI)(CI)' : '';
  try {
    execFileSync(sys32('icacls.exe'), [p, '/inheritance:r', '/grant:r', `*${userSid()}:${inh}F`, `*S-1-5-18:${inh}F`, `*S-1-5-32-544:${inh}F`],
      { stdio: 'ignore', windowsHide: true });
  } catch (e) {
    throw new Error(`Не получилось закрыть «${p}» от других пользователей Windows (icacls): ${e.message}`);
  }
}
module.exports = { restrict, WIN };
