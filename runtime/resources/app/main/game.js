// Игровой режим (Настройки → «Игры», трей → «Игровой режим»): пока играете, Linkbox почти не нагружает компьютер.
// Окно — без анимаций, визуалов и фона (body.game, src/app/look.js). Фоновые задачи (скачивание библиотеки, громкость,
// тексты, год выхода, «Вышло новое», перепроверка недоступных) ждут, пока режим не выключат. Процесс видеокарты — с
// пониженным приоритетом. Главный процесс — нет: через него идёт сам звук трека (lbx://app/track, main/window.js)
// и включение следующего; до 0.6.7 он тоже был «ниже обычного», а с ним — процесс звука Chromium (наследовал),
// и под нагрузкой игры звук мог прерываться. Процесс звука — выше обычного всегда (audioPriority, Windows). Программы,
// которые запускает Linkbox (yt-dlp, ffmpeg…), в игре — ниже обычного (lib/childprio.js), а ffmpeg громкости — только
// свободным процессором (main/loudness.js). По желанию — без видеокарты совсем (gameNoGpu, после перезапуска): Linkbox
// не занимает видеопамять и не делит GPU с игрой.
'use strict';
const { app } = require('electron');
const os = require('os');
const { S, lib, settings, send } = require('./core');

const on = () => !!settings().gameMode;
// Можно ли сейчас делать необязательную фоновую работу
const idleOk = () => !on();

const PRI = (os.constants && os.constants.priority) || {}; // в приложении для Android (main/releases.js тянет и этот файл) — пусто
// Процесс видеокарты: в игровом режиме — ниже обычного, иначе — обычный
function applyPriority() {
  // программы, которые запускает Linkbox (yt-dlp, ffmpeg…), — в игре ниже обычного (lib/childprio.js); до 0.6.7 они
  // получали это по наследству от главного процесса, который сам был «ниже обычного»
  require('../lib/childprio').set(on() ? PRI.PRIORITY_BELOW_NORMAL : null);
  const p = on() ? PRI.PRIORITY_BELOW_NORMAL : PRI.PRIORITY_NORMAL;
  if (p == null) return;
  try { for (const m of app.getAppMetrics()) if (m.type === 'GPU') os.setPriority(m.pid, p); } catch { }
  audioPriority();
}
// Процесс звука Chromium (появляется с первым звуком) — выше обычного: ключ Chromium audio-process-high-priority в
// Electron его не поднимает (замер 0.6.7), а ниже обычного он бывал вместе с главным. Работы у него — немного
// процессора, но вовремя: опоздал — в наушниках щелчок или тишина
let audioPid = 0;
function audioPriority() {
  // только Windows: на Linux и macOS поднять приоритет без прав администратора нельзя (там и не опускали)
  if (process.platform !== 'win32' || PRI.PRIORITY_ABOVE_NORMAL == null) return;
  try {
    const m = app.getAppMetrics().find(x => x.type === 'Utility' && /audio/i.test(String(x.serviceName || x.name || '')));
    if (!m || m.pid === audioPid) return;
    os.setPriority(m.pid, PRI.PRIORITY_ABOVE_NORMAL); audioPid = m.pid;
  } catch (e) { require('../lib/warn').warn('game:audio', e); }
}
// Главный процесс — всегда обычный. Прежняя версия опускала его в игровом режиме, а перезапуск после обновления
// (app.relaunch) на Windows наследует «ниже обычного» — вместе с ним и все дочерние, включая процесс звука
function normalMain() {
  try { if (PRI.PRIORITY_NORMAL != null && os.getPriority(process.pid) > PRI.PRIORITY_NORMAL) os.setPriority(process.pid, PRI.PRIORITY_NORMAL); } catch { }
}

let timer = null;
function changed() {
  applyPriority();
  clearInterval(timer);
  // процесс видеокарты может перезапуститься — раз в минуту проверяем приоритет заново
  if (on()) timer = setInterval(applyPriority, 60e3);
  else require('./downloads').scheduleOffline(0); // отложенное — снова в работу
  send('game', { on: on(), noGpu: !!settings().gameNoGpu });
  try { require('./window').updateTray(); } catch { }
}
function set(v) { lib.setSettings({ gameMode: !!v }); changed(); }

// Сколько Linkbox берёт прямо сейчас: процессор (% от одного ядра, сумма по процессам) и память
function metrics() {
  let cpu = 0, mem = 0, gpu = false;
  for (const m of app.getAppMetrics()) {
    cpu += m.cpu ? m.cpu.percentCPUUsage : 0;
    mem += m.memory ? m.memory.workingSetSize : 0; // КБ
    if (m.type === 'GPU') gpu = true;
  }
  return { cpu: Math.round(cpu * 10) / 10, memMb: Math.round(mem / 1024), gpu: gpu && app.getGPUFeatureStatus().gpu_compositing !== 'disabled_software', game: on() };
}

const { ipcMain } = require('electron');
ipcMain.handle('app:metrics', () => metrics());
// «Без видеокарты» включается только при запуске — перезапуск по кнопке
ipcMain.handle('app:relaunch', () => { S.quitting = true; app.relaunch(); app.quit(); });

// Chromium сам поднимает процесс видеокарты (выше обычного) через пару секунд после запуска и после его перезапуска
// (сменилось разрешение экрана — игра со своим разрешением): ставим свой приоритет и после этого, а не через минуту
function start() {
  normalMain();
  if (on()) changed();
  for (const ms of [4000, 15000]) setTimeout(() => { if (on()) applyPriority(); }, ms);
  app.on('child-process-gone', (_e, d) => { if (d && d.type === 'GPU' && on()) setTimeout(applyPriority, 4000); });
  try { require('electron').screen.on('display-metrics-changed', () => { if (on()) setTimeout(applyPriority, 4000); }); } catch { }
}

module.exports = { on, idleOk, set, changed, metrics, start, applyPriority, audioPriority };
