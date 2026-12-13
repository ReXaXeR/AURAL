// Общее для всех частей главного процесса: библиотека, папки, окно, события для окна и телефона,
// треки, которые ещё не в библиотеке (результаты поиска, подборки, волна).
'use strict';
const { app, ipcMain, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const R = require('../lib/resolve');
const { Library } = require('../lib/library');

// Все обработчики IPC запоминаем — телефон (main/phone.js) вызывает те же самые
const HANDLERS = new Map();
{ const h = ipcMain.handle.bind(ipcMain); ipcMain.handle = (ch, fn) => { HANDLERS.set(ch, fn); return h(ch, fn); }; }

const ROOT = path.join(__dirname, '..');        // код программы: src/, web/, preload.js
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const USER = app.getPath('userData');
// Кэш онлайн-прослушивания. LBX_CACHE — отдельный кэш для автопроверок (tests/), чтобы не смешивать с настоящим
const CACHE = process.env.LBX_CACHE || (process.platform === 'win32' ? path.join(USER, 'cache') : path.join(os.homedir(), '.cache', 'Linkbox'));
// Прототип общей библиотеки через тестовое хранилище (main/hubsync.js, lib/sync-server.js) — только для проверок:
// LBX_HUB=<файл с адресом и ключом> и обязательно отдельный профиль LBX_DATA. Тогда библиотека ведёт отметки «по полям»
// (lib/library.js fields). Без переключателя — выключено, Linkbox работает как раньше
const HUB = process.env.LBX_HUB && process.env.LBX_DATA ? process.env.LBX_HUB : '';
const lib = new Library(path.join(USER, 'library.json'), { fields: !!HUB });
if(!lib.data.settings.cliContinuation){
  lib.setSettings({wave:true,cliContinuation:true});
}

// Ошибки, которые раньше молча глотали, — в журнал (файл рядом с библиотекой, не больше 2 МБ)
{
  const W = require('../lib/warn'), f = path.join(USER, 'log.txt');
  W.setSink(line => { try { if (fs.existsSync(f) && fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, f + '.old'); fs.appendFileSync(f, line + '\n'); } catch { } });
}

// Что нужно разным частям: окно, есть ли интернет, что сейчас играет (для трея), выходим ли из программы
const S = { win: null, online: net.isOnline(), quitting: false, now: { id: '', title: '', artist: '', playing: false, has: false } };

if (!lib.data.settings.musicDir) {
  const ru = path.join(os.homedir(), 'Музыка');
  const en = path.join(os.homedir(), 'Music');
  lib.setSettings({ musicDir: fs.existsSync(en) && !fs.existsSync(ru) ? en : ru });
}
// Файлы, удалённые вручную, больше не считаем скачанными (если пропала вся папка — например, не подключён диск, — не трогаем)
for (const t of Object.values(lib.data.tracks)) if (t.file && !fs.existsSync(t.file) && fs.existsSync(path.dirname(t.file))) t.file = '';
// Треки, которые раньше не скачались из-за 18+, теперь играют заменой — пусть пробуют снова, не дожидаясь суток
for (const t of Object.values(lib.data.tracks)) if (/18\+/.test(t.dlError || '')) { t.dlFails = 0; t.dlError = ''; }

// События в окно; другие части (телефон) могут подписаться на них через onSend
const taps = [];
function send(ch, data) {
  if (S.win && !S.win.isDestroyed()) S.win.webContents.send(ch, data);
  for (const fn of taps) { try { fn(ch, data); } catch (e) { console.error('send', ch, e.message); } }
}
const onSend = fn => { taps.push(fn); };

// Не получилось записать библиотеку (диск полон и т. п.) — говорим в окне, не чаще раза в минуту
{ let at = 0; lib.onError = e => { if (Date.now() - at < 60e3) return; at = Date.now(); console.error('library', e.message);
  send('toast', { kind: 'error', text: e.code === 'ENOSPC' ? 'Диск заполнен — Linkbox не может сохранить библиотеку. Освободите место' : `Не получилось сохранить библиотеку: ${e.message}` }); }; }

// Результаты поиска, подборок, волны — ещё не в библиотеке. Держим последние ~8000, иначе за недели работы копится память
const tempTracks = new Map();
{ const set = tempTracks.set.bind(tempTracks); tempTracks.set = (k, v) => { tempTracks.delete(k); set(k, v); if (tempTracks.size > 8000) for (const old of tempTracks.keys()) { if (tempTracks.size <= 6000) break; if (!(S.now.has && S.now.id === old)) tempTracks.delete(old); } return tempTracks; }; }
const findTrack = id => lib.data.tracks[id] || tempTracks.get(id);
const remember = list => { for (const x of list) if (!lib.data.tracks[x.id]) tempTracks.set(x.id, x); return list.map(x => lib.data.tracks[x.id] || x); };

// Звук трека сменился (другая ссылка, замена): убрать его копии — в кэше прослушивания, готовую для айфона
// (lib/phone.js, она бывает и без копии в кэше — m4a прямо от YouTube) и визуалы для телефона. Поколение звука растёт
// (lib/resolve.js soundGen): копии прежней записи, которые ещё делаются (кэш, библиотека, айфон, громкость, начало
// в памяти), по готовности выбросятся. Громкость считали по прежней записи — посчитать заново
const dropCache = id => {
  R.dropCached(CACHE, id);
  if (/^[A-Za-z0-9_-]{1,64}$/.test(String(id))) for (const f of [path.join(CACHE, 'phone', id + '.m4a'), path.join(CACHE, 'phone', 'viz', id + '.lbv')]) try { fs.rmSync(f, { force: true }); } catch { }
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (t && t.lufs != null) { if (lib.data.tracks[id]) lib.update(id, { lufs: null }); else t.lufs = null; }
};
const settings = () => lib.data.settings;
function showWin() {
  if(process.env.LBX_CLI){require('./browser').open('import').catch(()=>{});return;}
  const w = S.win; if (!w || w.isDestroyed()) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); }

module.exports = { HANDLERS, ROOT, PKG, USER, CACHE, HUB, lib, S, send, onSend, tempTracks, findTrack, remember, dropCache, settings, showWin };
