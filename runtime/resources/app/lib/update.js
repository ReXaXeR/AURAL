// Пакет обновления самого Linkbox (.lbu): код программы (main.js, main/, lib/, src/, web/, preload.js, package.json)
// с подписью автора (Ed25519). Пакет без подписи, с чужой подписью или испорченный — не ставится.
// Сам Electron, yt-dlp и ffmpeg в пакет не входят: они остаются от установленной программы.
//
// Файл: строка «LBU1», строка заголовка (JSON), дальше — содержимое (gzip от JSON { "путь/файла": base64 }).
// Заголовок: { version, electron (основная версия), date, notes, size, sha256 (содержимого), sig }.
// sig — подпись строки «LBU1|version|electron|sha256». latest.json на сайте обновлений — тот же заголовок плюс { file }.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MAGIC = 'LBU1';
const PARTS = ['main.js', 'preload.js', 'package.json', 'main', 'lib', 'src', 'web'];
const SAFE = /^[\w.-]+(\/[\w.-]+)*$/; // путь внутри пакета: без «..», без абсолютных путей и странных символов

const signedText = h => `${MAGIC}|${h.version}|${h.electron}|${h.sha256}`;
// sig2 (с 0.6.5) — ещё и подпись «что нового» и даты: раньше подпись их не касалась, и подменённый манифест мог показать
// чужой текст (код подменить нельзя и так). Старые версии поле sig2 не знают и просто пропускают
const notesText = h => `LBU2|${h.version}|${h.electron}|${h.sha256}|${h.date || ''}|${h.notes || ''}`;
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');

// Файлы программы из папки root → { 'lib/resolve.js': Buffer }
function collect(root) {
  const out = {};
  const walk = rel => {
    const abs = path.join(root, rel), st = fs.statSync(abs);
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) if (!n.startsWith('.')) walk(rel + '/' + n); }
    else if (st.isFile() && SAFE.test(rel)) out[rel] = fs.readFileSync(abs);
  };
  for (const p of PARTS) if (fs.existsSync(path.join(root, p))) walk(p);
  return out;
}

function pack(files, { version, electron, notes = '', date = new Date().toISOString().slice(0, 10) }, privateKey) {
  const payload = zlib.gzipSync(JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString('base64')]))), { level: 9 });
  const h = { version: String(version), electron: String(electron), date, notes, size: payload.length, sha256: sha256(payload) };
  h.sig = crypto.sign(null, Buffer.from(signedText(h)), privateKey).toString('base64');
  h.sig2 = crypto.sign(null, Buffer.from(notesText(h)), privateKey).toString('base64');
  return { header: h, buf: Buffer.concat([Buffer.from(`${MAGIC}\n${JSON.stringify(h)}\n`), payload]) };
}

function verifyHeader(h, publicKey) {
  if (!h || !h.electron || !/^[0-9a-f]{64}$/.test(h.sha256 || '') || !h.sig) return false;
  if (!/^\d{1,4}(\.\d{1,6}){1,3}(-[0-9A-Za-z]{1,20})?$/.test(String(h.version || ''))) return false; // версия станет именем папки
  try { return crypto.verify(null, Buffer.from(signedText(h)), publicKey, Buffer.from(h.sig, 'base64')); } catch { return false; }
}

// «Что нового» и дату показываем, только если они подписаны (sig2); заголовок сам по себе уже проверен verifyHeader
function verifyNotes(h, publicKey) {
  if (!h || typeof h.sig2 !== 'string' || (h.notes != null && typeof h.notes !== 'string') || (h.date != null && typeof h.date !== 'string')) return false;
  try { return crypto.verify(null, Buffer.from(notesText(h)), publicKey, Buffer.from(h.sig2, 'base64')); } catch { return false; }
}
// Имя пакета рядом с latest.json — из подписанной версии (tools/release.js кладёт его именно так), а не из неподписанного
// поля file: иначе подменённый манифест мог послать программу за «пакетом» куда угодно, хоть в домашнюю сеть
const packageName = version => `linkbox-${version}.lbu`;

// Проверить пакет → { header, files: { путь: Buffer } } или ошибка с понятным текстом
function open(buf, publicKey) {
  const a = buf.indexOf(10), b = a < 0 ? -1 : buf.indexOf(10, a + 1);
  if (a < 0 || b < 0 || buf.toString('latin1', 0, a) !== MAGIC) throw new Error('Это не пакет обновления Linkbox');
  let h;
  try { h = JSON.parse(buf.toString('utf8', a + 1, b)); } catch { throw new Error('Пакет обновления испорчен'); }
  if (!verifyHeader(h, publicKey)) throw new Error('Подпись пакета не совпала — такой пакет ставить нельзя');
  const payload = buf.subarray(b + 1);
  if (sha256(payload) !== h.sha256) throw new Error('Пакет обновления скачался не полностью или испорчен');
  let map;
  try { map = JSON.parse(zlib.gunzipSync(payload, { maxOutputLength: 512 * 1048576 }).toString('utf8')); } catch { throw new Error('Пакет обновления испорчен'); }
  const files = {};
  for (const [k, v] of Object.entries(map)) {
    if (!SAFE.test(k) || k.split('/').includes('..')) throw new Error('В пакете обновления неправильный путь: ' + k);
    files[k] = Buffer.from(v, 'base64');
  }
  for (const need of ['main.js', 'package.json', 'main/index.js']) if (!files[need]) throw new Error('В пакете обновления нет ' + need);
  return { header: h, files };
}

// Разложить файлы в папку dest (сначала во временную рядом, потом переименовать — чтобы не осталось половины)
function unpack(files, dest) {
  const tmp = dest + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(files)) {
    const f = path.join(tmp, ...k.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, v);
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  return dest;
}

module.exports = { verifyNotes, packageName, MAGIC, collect, pack, open, unpack, verifyHeader, sha256 };
