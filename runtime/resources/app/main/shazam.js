// Shazam: узнать, что за трек звучит (TikTok, перезаливы, speed up / slowed). Запасной вариант — AcoustID.
'use strict';
const { ipcMain } = require('electron');
const fs = require('fs');
const R = require('../lib/resolve');
const SHZ = require('../lib/shazam');
const ACID = require('../lib/acoustid');
const { lib, send, findTrack, remember, settings } = require('./core');
const ST = require('./stream');

const shzTrack = r => ({
  id: R.idOf(`shz:${r.artist}|${r.title}`), title: r.title, artist: r.artist, album: r.album || '', duration: 0,
  thumb: r.cover || '', url: '', search: `${r.artist} - ${r.title}`, source: 'Shazam', added: Date.now(), from: 'shazam',
});
function shzReply(t) {
  const z = t.shazam;
  if (!z || z.none) return { id: t.id, found: false, deep: !!(z && z.deep), acidErr: (z && z.acidErr) || '' };
  const [track, original] = remember([shzTrack(z), ...(z.original ? [shzTrack(z.original)] : [])]);
  return { id: t.id, found: true, info: z, track, original: original || null };
}

// Shazam быстро начинает отказывать при частых запросах — узнаём строго по одному
let shzBusy = null;
async function identifyQuiet(src) { // для фоновых задач: ждём, пока освободится
  while (shzBusy) await new Promise(r => setTimeout(r, 2000));
  shzBusy = 'quiet';
  try { return await SHZ.identify(src, { quick: true }); } finally { shzBusy = null; }
}

// Как поставить fpcalc — подсказка под систему
const fpcalcHint = () => process.platform === 'win32' ? 'Положите fpcalc.exe в папку bin рядом с Linkbox'
  : fs.existsSync('/etc/gentoo-release') ? 'echo "media-libs/chromaprint tools" | sudo tee /etc/portage/package.use/chromaprint && inst media-libs/chromaprint'
    : fs.existsSync('/usr/bin/apt') ? 'sudo apt install libchromaprint-tools'
      : fs.existsSync('/usr/bin/pacman') ? 'sudo pacman -S chromaprint' : 'установите пакет chromaprint (программа fpcalc)';
ipcMain.handle('acoustid:status', () => ({ fpcalc: !!ACID.fpcalcBin(), key: !!(settings().acoustidKey || '').trim(), hint: fpcalcHint() }));

ipcMain.handle('track:shazam', async (_e, id, { deep = false, force = false } = {}) => {
  const t = findTrack(id);
  if (!t) throw new Error('Трек не найден');
  if (!deep && !force && t.shazam && (!t.shazam.none || Date.now() - t.shazam.at < 86400e3)) return shzReply(t);
  if (shzBusy) throw new Error(shzBusy === 'quiet' ? 'Shazam сейчас занят в фоне — попробуйте через пару секунд' : 'Уже узнаю другой трек — подождите');
  shzBusy = id;
  try {
    // Версию с эффектами узнаём по оригиналу
    const base = t.parent && lib.data.tracks[t.parent];
    const src = await ST.audioSource(base || t);
    const prev = t.shazam && !t.shazam.none ? t.shazam : null;
    const r = await SHZ.identify(src, { deep, exclude: deep && prev ? prev.key : '', onStep: (k, n, speed) => send('shazam:progress', { id, k, n, speed, deep }) });
    let z = null, acidErr = '';
    if (r) z = { title: r.title, artist: r.artist, album: r.album, year: r.year, cover: r.cover, genre: r.genre, speed: r.speed, key: r.key, original: r.original || null, at: Date.now(), ...(deep && prev ? { heard: { title: prev.title, artist: prev.artist } } : {}) };
    else if (deep && prev) return { ...shzReply(t), deepNone: true }; // оригинал не нашёлся — оставляем то, что узнали раньше
    else if (!deep) {
      // Shazam не узнал — запасной вариант AcoustID (если установлен fpcalc и указан ключ)
      const acKey = (settings().acoustidKey || '').trim();
      if (acKey && ACID.fpcalcBin()) {
        send('shazam:progress', { id, k: 0, n: 0, speed: 1, stage: 'acoustid' });
        try {
          const a = await ACID.lookup(acKey, src);
          if (a) z = { ...a, speed: 1, via: 'AcoustID', key: `${a.artist} ${a.title}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), original: null, at: Date.now() };
        } catch (e) { acidErr = e.message; }
      }
    }
    if (!z) z = { none: true, deep, at: Date.now(), ...(acidErr ? { acidErr } : {}) };
    if (lib.data.tracks[t.id]) lib.update(t.id, { shazam: z }); else t.shazam = z;
    return shzReply(findTrack(id));
  } finally { shzBusy = null; }
});

Object.assign(module.exports, { identifyQuiet, shzTrack });
