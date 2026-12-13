// Запасное узнавание — AcoustID (открытая база MusicBrainz). Нужны программа fpcalc (Chromaprint) и бесплатный ключ.
// Работает по целому треку (первые 2 минуты), поэтому годится для полных треков с плохим названием, а не для обрывков из TikTok.
'use strict';
const { execFile } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного

const fpcalcBin = () => require('./bins').findBin('fpcalc', ['/usr/bin/fpcalc', '/usr/local/bin/fpcalc']);

function fingerprint(file) {
  const bin = fpcalcBin();
  if (!bin) return Promise.reject(Object.assign(new Error('Не установлена программа fpcalc'), { code: 'NO_FPCALC' }));
  return new Promise((resolve, reject) => {
    CP.apply(execFile(bin, ['-json', '-length', '120', file], { timeout: 60e3, windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return reject(new Error('fpcalc: ' + String(err.message).split('\n')[0]));
      try { const d = JSON.parse(out); resolve({ duration: Math.round(d.duration), fingerprint: d.fingerprint }); } catch { reject(new Error('fpcalc вернул непонятный ответ')); }
    }));
  });
}

const artistOf = rec => (rec.artists || []).map(a => a.name + (a.joinphrase || '')).join('').trim();

// → { title, artist, album, cover, score } или null
async function lookup(key, file) {
  if (!key) throw Object.assign(new Error('Нет ключа AcoustID'), { code: 'NO_KEY' });
  const { duration, fingerprint: fp } = await fingerprint(file);
  const r = await fetch('https://api.acoustid.org/v2/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Linkbox/0.1' },
    body: new URLSearchParams({ client: key, duration: String(duration), fingerprint: fp, meta: 'recordings releasegroups compress', format: 'json' }),
    signal: AbortSignal.timeout(20000),
  });
  const d = await r.json().catch(() => ({}));
  if (d.status !== 'ok') throw new Error('AcoustID: ' + (d.error && d.error.code === 4 ? 'неверный ключ — проверьте его в Настройках' : (d.error && d.error.message) || `ответ ${r.status}`));
  for (const res of (d.results || []).sort((a, b) => b.score - a.score)) {
    if (res.score < 0.5) break;
    // У одной записи бывает много изданий — берём то, где есть и название, и исполнитель; альбом — первый «Album»
    const rec = (res.recordings || []).find(x => x.title && x.artists && x.artists.length);
    if (!rec) continue;
    const groups = rec.releasegroups || [];
    const rg = groups.find(g => g.type === 'Album' && !(g.secondarytypes || []).length) || groups.find(g => g.type === 'Single') || groups[0];
    return {
      title: rec.title, artist: artistOf(rec), album: rg ? rg.title : '', year: '',
      cover: rg ? `https://coverartarchive.org/release-group/${rg.id}/front-500` : '', score: res.score,
    };
  }
  return null;
}

module.exports = { lookup, fpcalcBin };
