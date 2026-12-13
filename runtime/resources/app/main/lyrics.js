// Тексты песен (lrclib), перевод на русский (Google) и распознавание слов из звука (whisper.cpp).
'use strict';
const { ipcMain } = require('electron');
const path = require('path');
const R = require('../lib/resolve');
const { LyricsStore, search: lyricsSearch } = require('../lib/lyrics');
const GN = require('../lib/genius'); // сеть Electron ему задаёт main/search.js
const { translate, isRussian, foreignIdx } = require('../lib/translate');
const { Transcriber } = require('../lib/transcribe');
const { lib, send, USER, S, tempTracks } = require('./core');
const { sleep } = require('../lib/util');
const ST = require('./stream');

const lyrics = new LyricsStore(path.join(USER, 'lyrics'), { genius: GN.lyricsFor });

function lyricsCtx(id) {
  const t = lib.data.tracks[id] || tempTracks.get(id);
  if (!t) throw new Error('Трек не найден');
  // Сохранённая версия с эффектами: текст от оригинала, время в файле = время оригинала / скорость
  let base = null, scale = 1;
  if (t.parent) {
    scale = (t.fx && t.fx.speed) || 1;
    base = lib.data.tracks[t.parent] || { id: t.parent, title: t.title, artist: t.artist, duration: Math.round((t.duration || 0) * scale) };
  }
  return { t, base, scale, key: base ? base.id : t.id };
}
const lyricLines = d => (d.synced ? d.synced.map(l => l[1]) : (d.plain || '').split('\n'));
// isRu — песня на русском; foreign — сколько строк не на русском (их и переводим: в русской песне — английский припев)
const withMeta = (d, key, scale) => {
  const l = lyricLines(d), out = { ...d, key, scale, isRu: isRussian(l), foreign: foreignIdx(l).length };
  if (out.tr && out.tr.hash !== R.idOf(l.join('\n'))) delete out.tr; // перевод другого текста (например, свой текст поверх найденного)
  return out;
};
ipcMain.handle('lyrics:get', async (_e, id) => {
  const { t, base, scale, key } = lyricsCtx(id);
  return withMeta(await lyrics.forTrack(t, base), key, scale);
});
ipcMain.handle('lyrics:search', (_e, q) => lyricsSearch(q));
// Свой текст (вставили или поправили) — в самом треке библиотеки (t.myLyrics): так он уходит и на телефон.
// У версии с эффектами — в оригинале, если он в библиотеке (время строк — оригинала)
function setMine(id, text) {
  const { t, key } = lyricsCtx(id);
  const owner = lib.data.tracks[key] ? key : lib.data.tracks[id] ? id : null;
  const v = String(text || '').replace(/\r/g, '').trim().slice(0, 30000);
  const val = v ? { text: v, at: Date.now() } : null;
  const cur = owner ? lib.data.tracks[owner] : t;
  if (!val && !cur.myLyrics) return;
  if (owner) { lib.update(owner, val ? { myLyrics: val } : { myLyrics: null, myLyricsDel: Date.now() }); if (!val) { delete cur.myLyrics; lib.save(); } }
  else if (val) t.myLyrics = val; else delete t.myLyrics;
  if (owner) send('lib:remote');
}
ipcMain.handle('lyrics:set', async (_e, id, text) => {
  setMine(id, text);
  const { t, base, scale, key } = lyricsCtx(id);
  // Свой убрали, а найденный не загрузился (нет сети) — так и показать, а не оставлять на экране убранный
  try { return withMeta(await lyrics.forTrack(t, base), key, scale); } catch (e) { return { found: false, error: e.message, key, scale }; }
});
ipcMain.handle('lyrics:pick', async (_e, id, lrclibId) => { const { key, scale } = lyricsCtx(id); const d = await lyrics.pick(key, lrclibId); setMine(id, ''); return withMeta(d, key, scale); });
ipcMain.handle('lyrics:offset', (_e, key, offset) => lyrics.setOffset(key, offset));

// Перевод текста на русский (кэшируется вместе с текстом; другой текст — другой перевод). Переводятся только
// строки не на русском: в русской песне с английским припевом — припев. { ru: true } — переводить нечего
const trBusy = new Map();
async function translateFor(id) {
  const { t, base, key } = lyricsCtx(id);
  const d = await lyrics.forTrack(t, base);
  const lines = lyricLines(d);
  if (!lines.some(l => l.trim())) throw new Error('Нет текста для перевода');
  const idx = foreignIdx(lines);
  if (!idx.length) return { ru: true };
  const hash = R.idOf(lines.join('\n'));
  if (d.tr && d.tr.hash === hash) return d.tr;
  if (trBusy.has(hash)) return trBusy.get(hash); // уже переводим (заранее или с телефона) — ждём тот же ответ
  const p = (async () => {
    const r = await translate(idx.map(i => lines[i]));
    const out = lines.map(() => '');
    idx.forEach((i, k) => { out[i] = r.lines[k] || ''; });
    const tr = { hash, lines: out, engine: r.engine };
    lyrics.write(key, { ...(lyrics.read(key) || d), tr });
    return tr;
  })().finally(() => trBusy.delete(hash));
  trBusy.set(hash, p);
  return p;
}
ipcMain.handle('lyrics:translate', (_e, id) => translateFor(id));

// Заранее: текст (и перевод, если он включён) текущего и следующего трека — открыть текст можно будет сразу,
// без «Ищу текст…». По одному, в фоне; ошибки не важны (при открытии спросим ещё раз)
let preQ = [], preBusy = false;
async function prefetchLoop() {
  if (preBusy) return;
  preBusy = true;
  try {
    for (let job; (job = preQ.shift());) {
      try {
        const { t, base } = lyricsCtx(job.id);
        const d = await lyrics.forTrack(t, base);
        if ((job.tr || lib.data.settings.lyricsTranslate) && d && d.found && foreignIdx(lyricLines(d)).length) await translateFor(job.id);
      } catch (e) { require('../lib/warn').warn('lyrics:prefetch', e); }
    }
  } finally { preBusy = false; }
}
// tr — перевести заранее, даже если на компьютере перевод выключен (так просит телефон, где он включён)
function lyricsAhead(ids, tr = false) {
  const want = (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)).slice(0, 3);
  preQ = [...want.map(id => ({ id, tr: !!tr })), ...preQ.filter(x => !want.includes(x.id))].slice(0, 6);
  prefetchLoop();
  return true;
}
ipcMain.handle('lyrics:prefetch', (_e, ids, tr) => lyricsAhead(ids, tr));

// Распознавание слов из звука (whisper.cpp)
const transcriber = new Transcriber(path.join(USER, 'models'));
ipcMain.handle('whisper:status', () => transcriber.status());
let asrBusy = null;
ipcMain.handle('lyrics:transcribe', async (_e, id, lang) => {
  if (asrBusy) throw new Error('Уже распознаю другой трек — подождите');
  const { t, base, scale, key } = lyricsCtx(id);
  asrBusy = id;
  try {
    // Для версии с эффектами распознаём оригинал, если он есть — таймкоды тогда совпадут
    const orig = base && lib.data.tracks[base.id];
    const src = await ST.audioSource(orig || t);
    const lng = lang || (/[а-яё]/i.test(`${t.title} ${t.artist}`) ? 'ru' : 'auto');
    let lines = await transcriber.run(src, lng, (stage, pct) => send('asr:progress', { id, stage, pct }));
    if (!orig && scale !== 1) lines = lines.map(([tm, tx]) => [tm * scale, tx]); // распознали сам файл версии
    const old = lyrics.read(key) || {};
    const d = lyrics.write(key, {
      found: true, manual: true, source: 'whisper', lang: lng, synced: lines, plain: lines.map(l => l[1]).join('\n'),
      artist: t.artist || '', track: t.title, at: Date.now(), offset: old.offset || 0,
    });
    return withMeta(d, key, scale);
  } finally { asrBusy = null; }
});

// Тексты всей библиотеки — заранее и медленно (один трек в 4 с, до 300 за запуск): по ним работает поиск
// по словам среди своих треков, и текст открывается сразу. «Не найдено» тоже запоминается — второй раз не спрашиваем
async function prefetchLyrics() {
  if (require('./game').on()) return setTimeout(() => prefetchLyrics().catch(() => { }), 30 * 60e3); // игровой режим — позже
  let n = 0;
  for (const id of [...lib.data.order]) {
    if (n >= 300) break;
    while (!S.online) await sleep(60e3);
    // включили игровой режим посреди прохода — доделаем позже (как и при включённом на входе)
    if (require('./game').on()) return setTimeout(() => prefetchLyrics().catch(() => { }), 30 * 60e3);
    const t = lib.data.tracks[id];
    if (!t || t.parent || lyrics.read(t.id)) continue;
    try { await lyrics.forTrack(t); } catch (e) { require('../lib/warn').warn('lyrics:background', e); }
    n++;
    await sleep(4000);
  }
}
function start() { setTimeout(() => prefetchLyrics().catch(() => { }), 90e3); }

Object.assign(module.exports, { lyrics, transcriber, start });
