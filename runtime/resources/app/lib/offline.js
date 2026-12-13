// Офлайн-папки: <папка музыки>/Linkbox/{Библиотека, Лайки, Плейлисты/<название>}.
// Сам файл трека лежит в «Библиотеке» (или там, куда его скачали раньше), а в «Лайках» и «Плейлистах» —
// жёсткие ссылки на тот же файл: выглядят как обычные файлы, а место на диске занимают один раз.
// Удаляем только то, что создали сами (список — в .linkbox-links.json), чужие файлы не трогаем.
'use strict';
const fs = require('fs');
const path = require('path');
const { fileName } = require('./util');

const safe = s => fileName(String(s || '').replace(/^[.\s]+/, '')) || 'Без названия';

function roots(musicDir) {
  const root = path.join(musicDir, 'Linkbox');
  return { root, lib: path.join(root, 'Библиотека'), liked: path.join(root, 'Лайки'), pls: path.join(root, 'Плейлисты'), manifest: path.join(root, '.linkbox-links.json') };
}

// bigint: на Windows номер файла бывает больше 2^53 — обычным числом соседние файлы могли бы «совпасть»
const sameFile = (a, b) => { try { const x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino === y.ino && x.dev === y.dev; } catch { return false; } };

// Жёсткая ссылка; на другом диске — символьная (Linux) или копия (Windows без прав администратора). → 'copy', если копия
function link(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.linkSync(src, dst); return 'link'; } catch (e) { if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK'].includes(e.code)) throw e; }
  try { fs.symlinkSync(src, dst); return 'link'; } catch { fs.copyFileSync(src, dst); return 'copy'; }
}
// У копии номер файла свой, поэтому sameFile её не узнаёт: раньше она удалялась и копировалась заново при каждой сверке (после
// каждого лайка и скачивания). Теперь в списке своих файлов копия записана вместе с источником и его размером и временем
// изменения: источник тот же и не менялся — копия годная
const sig = f => { try { const s = fs.statSync(f); return s.size + ':' + Math.round(s.mtimeMs); } catch { return ''; } };

// data — библиотека ({ tracks, playlists }), settings.likedOffline/autoDownload не важны: раскладываем всё скачанное
// Работа с файлами — с передышками: на большой музыке синхронный проход держал главный процесс
// (и окно, и сервер телефона) на время создания сотен ссылок. Теперь между порциями отдаём очередь.
async function sync(data, musicDir, { yieldEvery = 250 } = {}) {
  const R = roots(musicDir);
  const want = new Map(); // путь ссылки → файл
  const has = t => t && t.file && fs.existsSync(t.file);
  const tracks = Object.values(data.tracks).filter(has);
  // Библиотека: файлы, скачанные в другое место (раньше — прямо в папку музыки), тоже показываем здесь
  for (const t of tracks) if (path.dirname(t.file) !== R.lib) want.set(path.join(R.lib, path.basename(t.file)), t.file);
  for (const t of tracks) if (t.liked) want.set(path.join(R.liked, path.basename(t.file)), t.file);
  const used = new Set();
  for (const p of data.playlists) {
    let dir = safe(p.name);
    while (used.has(dir.toLowerCase())) dir += ' (2)';
    used.add(dir.toLowerCase());
    const ids = p.tracks.filter(id => has(data.tracks[id]));
    const w = String(ids.length).length < 2 ? 2 : String(ids.length).length;
    ids.forEach((id, i) => { const f = data.tracks[id].file; want.set(path.join(R.pls, dir, `${String(i + 1).padStart(w, '0')}. ${path.basename(f)}`), f); });
  }
  let made = [];
  try { made = JSON.parse(fs.readFileSync(R.manifest, 'utf8')); } catch { }
  if (!Array.isArray(made)) made = [];
  // Список своих: строка — ссылка, { p, src, sig } — копия (с 0.6.5)
  const mine = new Set(), copies = new Map();
  for (const e of made) {
    if (typeof e === 'string') mine.add(e);
    else if (e && typeof e.p === 'string') { mine.add(e.p); if (typeof e.src === 'string' && typeof e.sig === 'string') copies.set(e.p, e); }
  }
  const fresh = (dst, src) => sameFile(dst, src) || (copies.has(dst) && copies.get(dst).src === src && copies.get(dst).sig === sig(src) && fs.existsSync(dst));
  const entry = dst => (copies.has(dst) && !sameFile(dst, copies.get(dst).src) ? copies.get(dst) : dst);
  let added = 0, removed = 0;
  // Убираем свои старые ссылки, которые больше не нужны (трек удалён, лайк снят, порядок сменился)
  for (const p of mine) {
    if (want.has(p) && fresh(p, want.get(p))) continue;
    try { fs.rmSync(p, { force: true }); removed++; } catch { }
  }
  const now = [];
  let n = 0;
  for (const [dst, src] of want) {
    if (++n % yieldEvery === 0) await new Promise(r => setImmediate(r)); // дать поработать окну
    if (fs.existsSync(dst)) {
      if (fresh(dst, src)) { now.push(entry(dst)); continue; }
      if (!mine.has(dst)) continue; // чужой файл с таким именем — не трогаем
      fs.rmSync(dst, { force: true });
    }
    try { const how = link(src, dst); now.push(how === 'copy' ? { p: dst, src, sig: sig(src) } : dst); added++; } catch { }
  }
  // Пустые папки удалённых плейлистов
  try {
    for (const d of fs.readdirSync(R.pls)) { const p = path.join(R.pls, d); try { if (!fs.readdirSync(p).length) fs.rmdirSync(p); } catch { } }
  } catch { }
  fs.mkdirSync(R.root, { recursive: true });
  fs.writeFileSync(R.manifest, JSON.stringify(now));
  return { added, removed, links: now.length };
}

module.exports = { roots, sync, safe };
