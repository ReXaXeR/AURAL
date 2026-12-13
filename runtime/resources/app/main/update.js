// Обновления самого Linkbox.
//  • Запуск из исходников (в папке программы есть .git — так у разработчика): код меняется на месте.
//    Раз в 2 минуты смотрим, не появился ли новый коммит, и предлагаем перезапустить.
//  • Обычная установка (сборка для Windows и т. п.): вскоре после запуска и раз в 12 ч читаем latest.json
//    (адрес из настроек updateUrl, а если там пусто — DEFAULT_URL: выпуски на GitHub, их выкладывает tools/publish.sh),
//    скачиваем пакет .lbu, проверяем подпись (main/update-key.pub) и раскладываем в <папка данных>/updates/<версия>.
//    Новый код запускается со следующего старта (main.js → main/boot.js). Пакет можно поставить и из файла.
//    Пакеты делает tools/release.sh.
'use strict';
const { app, ipcMain, dialog, net } = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const UPK = require('../lib/update');
const { cmpVersion, isWebUrl, readCapped } = require('../lib/util');
const BOOT = require('./boot');
const { ROOT, PKG, USER, lib, send, S, settings } = require('./core');

const BASE = process.env.LBX_BASE || ROOT; // папка установленной программы
const DEV = BOOT.isDev(BASE);
const KEY = (() => { try { return fs.readFileSync(path.join(__dirname, 'update-key.pub'), 'utf8'); } catch { return null; } })();
const UPD = path.join(USER, 'updates');
const ELECTRON = process.versions.electron.split('.')[0];
const st = { checking: false, error: '', ready: null, latest: null, devCheck: null };
// Постоянная ссылка на последний выпуск (публичный репозиторий только с выпусками, код там не лежит)
const DEFAULT_URL = 'https://github.com/Binolbr/linkbox-updates/releases/latest/download/latest.json';
const updateUrl = () => (settings().updateUrl || '').trim() || DEFAULT_URL;

function status() {
  return {
    dev: DEV, version: PKG.version, fromUpdate: !!process.env.LBX_RUNNING, url: settings().updateUrl || '', defaultUrl: DEFAULT_URL,
    checking: st.checking, lastCheck: settings().updateCheckedAt || 0, error: st.error, ready: st.ready, latest: st.latest, devCheck: st.devCheck, key: !!KEY,
  };
}
function ready(r) { st.ready = r; send('update:ready', r); }

// ── Из исходников: новый коммит → «перезапустить» ──
function gitDir() { return path.join(BASE, '.git'); }
function gitHead() {
  try {
    const head = fs.readFileSync(path.join(gitDir(), 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head;
    const ref = head.slice(4).trim();
    try { return fs.readFileSync(path.join(gitDir(), ref), 'utf8').trim(); } catch { }
    const line = fs.readFileSync(path.join(gitDir(), 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
    return line ? line.split(' ')[0] : '';
  } catch { return ''; }
}
// Заголовок коммита (если объект лежит отдельным файлом; упакованные не читаем — тогда без описания)
function commitSubject(sha) {
  try {
    const raw = zlib.inflateSync(fs.readFileSync(path.join(gitDir(), 'objects', sha.slice(0, 2), sha.slice(2)))).toString('utf8');
    const msg = raw.slice(raw.indexOf('\n\n') + 2);
    return msg.split('\n')[0].trim().slice(0, 300);
  } catch { return ''; }
}
// Код, с которым запустились: новый коммит после него → «Код обновился — перезапустить»
const HEAD0 = DEV ? gitHead() : '';
function checkGit() {
  if (!st.ready) {
    const h = gitHead();
    if (h && HEAD0 && h !== HEAD0) {
      let version = PKG.version;
      try { version = JSON.parse(fs.readFileSync(path.join(BASE, 'package.json'), 'utf8')).version; } catch { }
      ready({ kind: 'source', version, notes: commitSubject(h) });
    }
  }
  return status();
}
function watchGit() {
  if (HEAD0) setInterval(checkGit, 120e3);
}

// В исходниках ручная проверка читает только официальный подписанный манифест.
// Никакие адреса из настроек здесь не используются; .lbu не загружается и не устанавливается.
async function checkDevRelease() {
  checkGit(); // показываем независимо обнаруженные локальные изменения до проверки выпуска
  if (running) { await running; return status(); }
  st.checking = true; st.error = ''; st.devCheck = null;
  let done; running = new Promise(r => (done = r));
  try {
    if (!S.online) throw new Error('Нет интернета — проверить выпуск не получится');
    const h = JSON.parse((await fetchBuf(DEFAULT_URL, 20000, 1048576)).toString('utf8'));
    if (!KEY || !UPK.verifyHeader(h, KEY)) throw new Error('Подпись манифеста не совпала — сведения о выпуске не подтверждены');
    const order = cmpVersion(h.version, PKG.version);
    // Notes/date/file are not covered by the signature; do not display or use them in dev mode.
    st.devCheck = { version: h.version, relation: order > 0 ? 'newer' : order < 0 ? 'ahead' : 'equal' };
    lib.setSettings({ updateCheckedAt: Date.now() });
  } catch (e) { st.error = e.message; }
  finally { st.checking = false; running = null; done(); send('update:status', status()); }
  return status();
}

// ── Пакеты ──
// max — сколько байт ждём самое большее (latest.json — килобайты, пакет — около мегабайта): подпись проверяется после
// скачивания, и без предела подменённый адрес мог бы забить память
async function fetchBuf(url, ms, max) {
  const r = await net.fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-store' });
  if (!r.ok) throw new Error(`Сервер обновлений ответил ${r.status}`);
  return readCapped(r, max);
}
function install(buf) {
  if (!KEY) throw new Error('В этой сборке нет ключа для проверки обновлений');
  const { header, files } = UPK.open(buf, KEY);
  if (cmpVersion(header.version, PKG.version) <= 0) throw new Error(`Версия ${header.version} не новее установленной (${PKG.version})`);
  if (String(header.electron) !== ELECTRON) throw new Error(`Версии ${header.version} нужен другой Electron (${header.electron}) — скачайте сборку целиком`);
  UPK.unpack(files, path.join(UPD, header.version));
  BOOT.install(USER, header.version, header.electron);
  // Старые обновления больше не нужны (кроме того, что запущено сейчас)
  const keep = new Set([header.version, process.env.LBX_RUNNING ? path.basename(process.env.LBX_RUNNING) : '']);
  try { for (const n of fs.readdirSync(UPD)) if (n !== 'current.json' && !keep.has(n)) fs.rmSync(path.join(UPD, n), { recursive: true, force: true }); } catch { }
  ready({ kind: 'package', version: header.version, notes: UPK.verifyNotes(header, KEY) ? header.notes || '' : '' }); // неподписанный текст не показываем
  return status();
}
async function check({ manual = false } = {}) {
  if (DEV) return manual ? checkDevRelease() : checkGit(); // только ручная проверка signed manifest, без скачивания/установки пакета
  // Сама (не по кнопке) — не в игровом режиме: пакет обновления — десятки мегабайт, скачивание во время игры поднимает
  // пинг. Но не дольше 3 дней с прошлой проверки: игровой режим бывает включён всегда — без обновлений тогда остаться нельзя
  if (!manual && require('./game').on() && Date.now() - (lib.data.settings.updateCheckedAt || 0) < 3 * 864e5) return status();
  const url = updateUrl();
  if (!isWebUrl(url)) throw new Error('Адрес обновлений должен начинаться с https://');
  // Проверка уже идёт (автопроверка после запуска) — дожидаемся её, а не отвечаем «последняя версия» раньше времени
  if (running) { await running; if (manual && st.error) throw new Error(st.error); return status(); }
  if (!S.online) { if (manual) throw new Error('Нет интернета — проверить обновления не получится'); return status(); }
  st.checking = true; st.error = '';
  let done; running = new Promise(r => (done = r));
  try {
    let h;
    try { h = JSON.parse((await fetchBuf(url, 20000, 1048576)).toString('utf8')); } catch (e) { throw new Error(/JSON/.test(e.message) ? 'По адресу обновлений не latest.json' : e.message); }
    lib.setSettings({ updateCheckedAt: Date.now() });
    if (!KEY || !UPK.verifyHeader(h, KEY)) throw new Error('Подпись обновления не совпала — такое ставить нельзя');
    st.latest = { version: h.version, ...(UPK.verifyNotes(h, KEY) ? { notes: h.notes || '', date: h.date || '' } : {}) }; // текст и дата — только подписанные
    if (cmpVersion(h.version, PKG.version) <= 0 || (st.ready && st.ready.version === h.version)) return status();
    if (String(h.electron) !== ELECTRON) throw new Error(`Версии ${h.version} нужен другой Electron — скачайте сборку целиком`);
    install(await fetchBuf(new URL(UPK.packageName(h.version), url).href, 180000, 200 * 1048576)); // имя — из подписанной версии, не из h.file
  } catch (e) { st.error = e.message; if (manual) throw e; }
  finally { st.checking = false; running = null; done(); send('update:status', status()); } // окно настроек перерисует кнопку
  return status();
}
let running = null;
let soon = null;
const checkSoon = () => { clearTimeout(soon); soon = setTimeout(() => check().catch(() => { }), 3000); };

ipcMain.handle('update:status', () => status());
ipcMain.handle('update:check', () => check({ manual: true }));
ipcMain.handle('update:file', async () => {
  const r = await dialog.showOpenDialog(S.win, { title: 'Пакет обновления Linkbox', properties: ['openFile'], filters: [{ name: 'Обновление Linkbox', extensions: ['lbu'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return install(fs.readFileSync(r.filePaths[0]));
});
ipcMain.handle('app:restart', () => { S.quitting = true; app.relaunch(); app.quit(); });

function start() {
  if (process.env.LBX_CLI) return;
  if (process.env.LBX_SHOT) return; // автопроверки
  if (DEV) return watchGit();
  setTimeout(() => check().catch(() => { }), 15e3);
  setInterval(() => check().catch(() => { }), 12 * 3600e3);
}

Object.assign(module.exports, { start, check, checkSoon, status, install, gitHead });
