// Недоступные треки: DRM и 30-секундные отрывки SoundCloud, блокировка в стране, удалённые записи, 18+
// → тот же трек с YouTube (поле alt). Не нашлось — трек помечается unavail и попадает в «Недоступные»,
// где замену можно выбрать руками. И бережная фоновая проверка треков SoundCloud.
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const R = require('../lib/resolve');
const SIM = require('../lib/similar');
const OFF = require('../lib/offline');
const { safeUrl } = require('../lib/portable-core');
const { lib, send, S, tempTracks, dropCache, settings } = require('./core');
const DL = require('./downloads');

const REASON = { age: 'с ограничением 18+', drm: 'защищён от копирования', preview: 'на SoundCloud только отрывком', geo: 'заблокирован в стране', gone: 'удалён с сайта', nf: 'не нашёлся на YouTube', manual: 'заменён вручную' };
const NOT_FOUND = /не найдено|не нашёл/i;
const ownDir = () => OFF.roots(settings().musicDir).lib;

// Исполнитель для поиска: у части треков SoundCloud его нет — берём из адреса («soundcloud.com/konfuz-scmusic/…» → «konfuz»)
function artistHint(t) {
  if (t.artist) return t.artist;
  const m = String(t.url || '').match(/soundcloud\.com\/([^/?#]+)/i);
  return m ? m[1].replace(/[-_]?(sc)?(music|official|records|beats)$/i, '').replace(/[-_]+/g, ' ').trim() : '';
}
// Тот же трек на YouTube, кроме уже пробованных роликов (оригинал с YouTube, прежние замены).
// Длительность — только оригинала: у трека с заменой t.duration — уже длительность замены
async function findReplacement(t) {
  if (!t.title) throw new Error('не найдено: у трека нет названия');
  const skip = [t.url, t.alt, ...(t.altTried || [])].map(u => SIM.ytIdOf(u || '')).filter(Boolean);
  const dur = t.alt ? 0 : t.duration;
  if (t.search && !t.artist) { const [a, ...rest] = t.search.split(' - '); return R.findOnYouTube(a, rest.join(' - ') || t.title, dur, skip); }
  return R.findOnYouTube(artistHint(t), t.title, dur, skip);
}
const fixing = new Map();
// Можно ли искать (ещё одну) замену: первой замены нет, или пробовали меньше трёх
const canReplace = (t, kind) => !!t && !t.exactSource && !t.needsSource && !!kind && (!t.alt || (t.altTried || []).length < 2);
function replaceUnavailable(id, kind) {
  if (fixing.has(id)) return fixing.get(id);
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t || t.needsSource || t.exactSource) return Promise.reject(new Error('Для этой записи версию можно выбрать только вручную'));
  const save = patch => { Object.assign(t, patch); if (lib.data.tracks[id]) { lib.update(id, patch); send('track:changed', t); } };
  const job = (async () => {
    let alt;
    try { alt = await findReplacement(t); }
    catch (e) {
      if (!NOT_FOUND.test(e.message)) throw e; // нет сети и т.п. — не помечаем
      save({ unavail: kind, unavailAt: Date.now() });
      throw new Error(`Трек ${REASON[kind]}, а на YouTube замена не нашлась. Выберите сами: меню «…» → «Найти замену»`);
    }
    dropCache(id);
    if (t.alt) R.forgetDirect(t.alt);
    save({ alt, altReason: t.altReason || kind, unavail: '', unavailAt: 0, ...(t.alt ? { altTried: [...(t.altTried || []), t.alt].slice(-5) } : {}) });
    return alt;
  })().finally(() => fixing.delete(id));
  fixing.set(id, job);
  return job;
}

// Раньше замена подбиралась без длительности оригинала и иногда оказывалась подборкой на полчаса или «7 часов».
// Такие (длиннее 15 минут при обычном названии песни) подбираем заново, а их файлы из своей папки удаляем
async function fixLongAlts() {
  if (!S.online) return;
  const later = () => setTimeout(() => fixLongAlts().catch(e => console.error('fixLongAlts', e.message)), 30 * 60e3);
  if (require('./game').on()) return later(); // поиск на YouTube на каждый трек — не во время игры
  const own = ownDir();
  const bad = Object.values(lib.data.tracks).filter(t => !t.exactSource && !t.needsSource && t.alt && t.altReason && t.altReason !== 'manual' && !t.altLongFix
    && t.duration > 900 && !R.LONGFORM.test(t.title || '') && !/\b(set|сет)\b/i.test(t.title || ''));
  for (const t of bad) {
    if (require('./game').on()) { later(); break; }
    let alt = null;
    try { alt = await findReplacement(t); } catch (e) { console.log('fixLongAlts', t.title, e.message); }
    if (!lib.data.tracks[t.id]) continue;
    if (!alt) { lib.update(t.id, { altLongFix: Date.now() }); continue; }
    dropCache(t.id); R.forgetDirect(t.alt);
    if (t.file && path.dirname(t.file) === own) fs.rmSync(t.file, { force: true });
    lib.update(t.id, { alt, altTried: [...(t.altTried || []), t.alt].slice(-5), file: '', duration: 0, altLongFix: Date.now(), dlFails: 0, dlError: '' });
    send('track:changed', t);
    console.log('fixLongAlts:', t.title, '→', alt);
  }
  if (bad.length) { DL.syncFoldersSoon(); DL.scheduleOffline(); }
}

// Бережная проверка SoundCloud: по одному треку раз в 6 с, на 403/429 — пауза 30 минут (иначе SoundCloud блокирует)
let scBlockedUntil = 0;
const scTrack = t => !!t && !t.exactSource && !t.needsSource && !t.parent && !t.alt && !t.unavail && R.isSC(t.url);
const scBusy = () => [...DL.DLQ.active].some(x => scTrack(lib.data.tracks[x]));
const scWaiting = () => Date.now() < scBlockedUntil;
function scBlocked(e) {
  if (!/HTTP Error (403|429)|too many requests/i.test(e.message)) return false;
  scBlockedUntil = Date.now() + 30 * 60e3;
  setTimeout(() => DL.scheduleOffline(), 30 * 60e3 + 5000);
  return true;
}
let checkTimer = null;
function scheduleCheck(ms = 6000) { clearTimeout(checkTimer); checkTimer = setTimeout(checkNext, ms); }
async function checkNext() {
  if (require('./game').on()) return scheduleCheck(60e3); // yt-dlp на каждую проверку — не во время игры
  if (!S.online || scWaiting() || scBusy()) return scheduleCheck(Math.max(20000, scBlockedUntil - Date.now()));
  const t = lib.data.order.map(id => lib.data.tracks[id]).find(t => scTrack(t) && !DL.DLQ.active.has(t.id)
    && !(t.file && fs.existsSync(t.file)) && Date.now() - (t.scChecked || 0) > 30 * 86400e3);
  if (!t) return scheduleCheck(15 * 60e3);
  try {
    const r = await R.probe(t.url);
    const patch = { scChecked: Date.now() };
    if (r.duration && !t.duration) patch.duration = r.duration;
    lib.update(t.id, patch); send('track:changed', t);
  } catch (e) {
    if (scBlocked(e)) return scheduleCheck();
    const kind = R.unavailableKind(e.message);
    if (kind) { dropCache(t.id); await replaceUnavailable(t.id, kind).catch(() => { }); }
    if (lib.data.tracks[t.id]) lib.update(t.id, { scChecked: Date.now() });
  }
  scheduleCheck();
}

// Выбор замены руками
ipcMain.handle('track:candidates', async (_e, id, q) => {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) throw new Error('Нет такого трека');
  const query = String(q || '').trim() || (t.search || (t.artist ? `${t.artist} - ${t.title}` : t.title));
  return { query, list: await R.youtubeCandidates(query) };
});
ipcMain.handle('track:setAlt', (_e, id, url) => {
  const t = lib.data.tracks[id];
  const canonical=safeUrl(url);
  if (!t || !/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(canonical)) return null;
  dropCache(id); R.forgetDirect(t.alt || t.url || '');
  DL.cancelDownload(id); // качается прежняя запись — останавливаем (новую поставит scheduleOffline ниже)
  const patch = { alt: canonical, altReason: t.altReason || (t.unavail || 'manual'), unavail: '', unavailAt: 0, dlFails: 0, dlError: '', exactSource: true, needsSource: false };
  // Старый скачанный файл — другая версия: свой (из папки Linkbox) удаляем, чужой не трогаем, но больше не играем
  if (t.file) { if (path.dirname(t.file) === ownDir()) fs.rmSync(t.file, { force: true }); patch.file = ''; }
  lib.update(id, patch);
  DL.syncFoldersSoon(); DL.scheduleOffline();
  return lib.data.tracks[id];
});

// «Недоступные» без замены перепроверяем раз в 3 дня, не больше 10 за раз: поиск на YouTube мог научиться их находить
// («kurokov - тревога (feat. schastlivj)» с фильтром «только видео» не находился, без него — сразу), а песню могли залить
async function recheckUnavail() {
  if (!S.online || require('./game').on()) return;
  const due = Object.values(lib.data.tracks).filter(t => !t.needsSource && !t.exactSource && t.unavail && !t.alt && !t.parent && Date.now() - (t.unavailAt || 0) > 3 * 864e5).slice(0, 10);
  let found = 0;
  for (const t of due) {
    if (require('./game').on()) break; // включили игровой режим посреди проверки — остальные в следующий раз
    try { await replaceUnavailable(t.id, t.unavail); found++; console.log('recheckUnavail:', t.title, '→', lib.data.tracks[t.id]?.alt); }
    catch { if (!S.online || R.isDown('YouTube')) break; } // не нашлось — время проверки обновлено, следующая через 3 дня
  }
  if (found) { DL.syncFoldersSoon(); DL.scheduleOffline(); }
}

function start() {
  setTimeout(() => recheckUnavail().catch(e => console.error('recheckUnavail', e.message)), 60e3);
  setInterval(() => recheckUnavail().catch(() => { }), 12 * 3600e3);
  setTimeout(() => fixLongAlts().catch(e => console.error('fixLongAlts', e.message)), 45e3);
  setTimeout(() => scheduleCheck(20000), 5000);
}

Object.assign(module.exports, { recheckUnavail, REASON, NOT_FOUND, artistHint, findReplacement, canReplace, replaceUnavailable, scTrack, scBusy, scWaiting, scBlocked, start });
