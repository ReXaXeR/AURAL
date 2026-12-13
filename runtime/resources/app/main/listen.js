// «Что сейчас играет?» — узнать песню по звуку:
//   screen — звук компьютера (браузер, игра, видео): на Linux пишем сами монитор звуковой карты (parec или ffmpeg),
//            на Windows звук системы записывает окно (getDisplayMedia + loopback) и присылает кусочками;
//   mic    — микрофон (записывает окно).
// Звук везде — 16 кГц моно int16. Shazam спрашиваем по мере записи (на 4, 8, 12… секунде), найдено — сразу стоп.
'use strict';
const { ipcMain, session, desktopCapturer } = require('electron');
const { spawn } = require('child_process');
const CP = require('../lib/childprio'); // в игровом режиме — ниже обычного
const SHZ = require('../lib/shazam');
const { joiner, levelOf } = require('../lib/pcm');
const BINS = require('../lib/bins');
const { send, remember, S } = require('./core');

const { SR } = require('../lib/pcm');
const LIMIT = { screen: 24, mic: 24 }; // дольше слушать бессмысленно
const CHECKS = [4, 8, 12, 16, 20, 24];          // когда спрашивать Shazam (секунды записи)
const sessions = new Map();
let nextSid = 1;

// ── Запись звука компьютера на Linux: монитор звуковой карты по умолчанию ──
// (LBX_LISTEN_DEV — другой источник, для проверок: чтобы не слушать настоящий звук системы)
function captureLinux(onData, onFail) {
  const dev = process.env.LBX_LISTEN_DEV || '@DEFAULT_MONITOR@';
  const tries = [
    ['parec', ['-d', dev, '--format=s16le', `--rate=${SR}`, '--channels=1', '--latency-msec=100', '--raw']],
    [BINS.FFMPEG, ['-v', 'error', '-f', 'pulse', '-i', dev, '-ac', '1', '-ar', String(SR), '-f', 's16le', '-']],
  ];
  let proc = null, got = false, stopped = false, i = 0;
  const next = () => {
    if (stopped) return;
    if (i >= tries.length) return onFail(new Error('Не получилось записать звук компьютера: нужен PulseAudio или PipeWire (программа parec из pulseaudio-utils)'));
    const [cmd, args] = tries[i++];
    let err = '';
    try { proc = CP.apply(spawn(cmd, args, { windowsHide: true })); } catch { return next(); }
    proc.stdout.on('data', d => { got = true; onData(d); });
    proc.stderr.on('data', d => { err += d; });
    proc.on('error', () => { if (!got) next(); });
    proc.on('close', () => { if (!got && !stopped) { if (err) console.warn('listen:', cmd, err.trim().slice(0, 200)); next(); } });
  };
  next();
  return { stop() { stopped = true; try { proc && proc.kill(); } catch { } } };
}

function start(mode) {
  if (!['screen', 'mic'].includes(mode)) throw new Error('Неизвестный режим');
  if (!S.online) throw new Error('Нет интернета — узнать песню получится, когда он появится'); // Shazam — в сети
  for (const s of sessions.values()) finish(s, { state: 'cancel' }); // слушаем что-то одно
  const s = { sid: nextSid++, mode, parts: [], samples: 0, loud: 0, asking: false, asked: new Set(), done: false, cap: null, lastProg: 0, peak: 0, join: joiner() };
  sessions.set(s.sid, s);
  const byMain = mode === 'screen' && process.platform === 'linux';
  if (byMain) s.cap = captureLinux(d => feed(s, d), e => finish(s, { state: 'error', error: e.message }));
  s.timer = setTimeout(() => stop(s.sid), (LIMIT[mode] + 6) * 1000); // окно пропало и не прислало «стоп»
  return { sid: s.sid, capture: byMain ? 'main' : 'window', limit: LIMIT[mode] };
}

function feed(s, buf) {
  if (s.done || s.stopping) return;
  const x = s.join(buf);
  if (!x.length) return;
  s.parts.push(Int16Array.from(x));
  s.samples += x.length;
  const lv = levelOf(x);
  s.peak = Math.max(s.peak, lv);
  if (lv > 0.02) s.loud += x.length;
  const sec = s.samples / SR;
  if (Date.now() - s.lastProg > 120) { s.lastProg = Date.now(); send('listen:progress', { sid: s.sid, sec, level: lv, stage: 'record' }); }
  const due = CHECKS.find(c => sec >= c && !s.asked.has(c));
  if (due != null && !s.asking) { s.asked.add(due); askShazam(s).catch(() => { }); }
  if (sec >= LIMIT[s.mode]) stop(s.sid);
}

// Последние 12 секунд записи
function tail(s, sec = 12) {
  const all = new Int16Array(s.samples);
  let o = 0; for (const p of s.parts) { all.set(p, o); o += p.length; }
  return all.subarray(Math.max(0, all.length - sec * SR));
}
async function askShazam(s, { last = false } = {}) {
  if (s.done) return null;
  if (s.loud < SR * 1.5) { // почти тишина — Shazam не спрашиваем
    if (last || s.samples / SR >= 8) finish(s, { state: 'silence' });
    return null;
  }
  s.asking = true;
  try {
    const r = await SHZ.ask(tail(s));
    if (r && !s.done) {
      const t = require('./shazam').shzTrack(r);
      finish(s, { state: 'found', track: remember([t])[0], info: { title: r.title, artist: r.artist, album: r.album, year: r.year, cover: r.cover, genre: r.genre } });
      return r;
    }
  } catch (e) { if (last && !s.done) finish(s, { state: 'error', error: e.message }); }
  finally { s.asking = false; }
  return null;
}

// Запись кончилась (кнопка «Стоп» или вышло время): последняя попытка
async function stop(sid) {
  const s = sessions.get(+sid);
  if (!s || s.done || s.stopping) return false;
  s.stopping = true;
  if (s.cap) s.cap.stop();
  while (s.asking) await new Promise(r => setTimeout(r, 100));
  if (s.done) return true;
  const sec = s.samples / SR;
  if (sec < 2.5) { finish(s, { state: 'short' }); return true; }
  send('listen:progress', { sid: s.sid, sec, level: 0, stage: 'shazam' });
  await askShazam(s, { last: true });
  if (!s.done) finish(s, { state: 'none' });
  return true;
}

function finish(s, res) {
  if (s.done) return;
  s.done = true;
  clearTimeout(s.timer);
  if (s.cap) s.cap.stop();
  sessions.delete(s.sid);
  if (res.state !== 'cancel') send('listen:result', { sid: s.sid, mode: s.mode, sec: s.samples / SR, ...res });
}

ipcMain.handle('listen:start', (_e, mode) => start(mode));
ipcMain.on('listen:chunk', (_e, sid, buf) => { const s = sessions.get(+sid); if (s && !s.cap) feed(s, buf); });
ipcMain.handle('listen:stop', (_e, sid) => stop(sid));
ipcMain.handle('listen:cancel', (_e, sid) => { const s = sessions.get(+sid); if (s) finish(s, { state: 'cancel' }); return true; });

// Windows: «звук компьютера» — окно просит запись экрана со звуком системы (loopback), картинку сразу выкидывает
function setup() {
  if (process.platform !== 'win32') return;
  try {
    session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
      desktopCapturer.getSources({ types: ['screen'] }).then(src => cb(src[0] ? { video: src[0], audio: 'loopback' } : {})).catch(() => cb({}));
    }, { useSystemPicker: false });
  } catch (e) { console.warn('listen: display media', e.message); }
}

Object.assign(module.exports, { start: setup, _sessions: sessions, _feed: feed, _start: start, _stop: stop });
