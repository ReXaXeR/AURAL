// Discord: «Слушает …» в профиле (Rich Presence) через локальный канал Discord — без библиотек и без интернета.
// Канал — сокет discord-ipc-N (Linux/macOS; у Flatpak/Snap — в своих папках), на Windows — \\?\pipe\discord-ipc-N.
// Пакет: [код операции int32 LE][длина int32 LE][JSON]. Нужен Application ID своего приложения (discord.com/developers).
// Presence — всё поведение: подключение и переподключение, «что играет» → карточка, не чаще раза в 4 с, пауза.
'use strict';
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isWebUrl } = require('./util');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

// Где Discord держит канал: обычный, Flatpak, Snap, Vesktop. Берём только существующие сокеты
function pipes(env = process.env, platform = process.platform) {
  if (platform === 'win32') return Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const dirs = [env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, '/tmp'].filter(Boolean);
  const subs = ['', 'app/com.discordapp.Discord', 'app/com.discordapp.DiscordCanary', 'app/dev.vencord.Vesktop', 'snap.discord', '.flatpak/com.discordapp.Discord/xdg-run'];
  const out = [];
  for (const d of dirs) for (const s of subs) for (let i = 0; i < 10; i++) out.push(path.join(d, s, `discord-ipc-${i}`));
  return [...new Set(out)].filter(p => { try { return fs.statSync(p).isSocket(); } catch { return false; } });
}

function encode(op, obj) {
  const body = Buffer.from(JSON.stringify(obj)), h = Buffer.alloc(8);
  h.writeInt32LE(op, 0); h.writeInt32LE(body.length, 4);
  return Buffer.concat([h, body]);
}
// Разбор входящих: отдаёт целые пакеты, остаток держит до следующего куска
function decoder(onPacket) {
  let buf = Buffer.alloc(0);
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const op = buf.readInt32LE(0), len = buf.readInt32LE(4);
      if (len < 0 || len > 1 << 20) { buf = Buffer.alloc(0); return; } // мусор — не копим
      if (buf.length < 8 + len) break;
      let data = null;
      try { data = JSON.parse(buf.subarray(8, 8 + len).toString('utf8')); } catch { }
      buf = buf.subarray(8 + len);
      onPacket(op, data);
    }
  };
}

// Первый живой канал из списка → сокет
function open(list) {
  return new Promise((resolve, reject) => {
    let i = 0;
    const next = () => {
      if (i >= list.length) return reject(new Error('Discord не запущен'));
      const sock = net.createConnection(list[i++]);
      const fail = () => { sock.destroy(); next(); };
      sock.once('error', fail);
      sock.once('connect', () => { sock.off('error', fail); resolve(sock); });
    };
    next();
  });
}

// «Что играет» (как шлёт окно: title, artist, album, thumb, url, dur, pos — в секундах, playing, has) → активность Discord
function activity(now, { plain = false } = {}) {
  if (!now || !now.has || !now.playing) return null;
  // Discord требует хотя бы 2 символа — короткое дополняем невидимым пробелом
  const clip = (s, n) => { s = String(s || '').trim().slice(0, n); return s.length >= 2 ? s : (s + '\u2800\u2800').slice(0, 2); };
  const a = { type: 2, details: clip(now.title, 128), state: clip(now.artist || 'Linkbox', 128), instance: false };
  if (!plain) a.status_display_type = 2; // в списке участников: «Слушает <название>», а не «Слушает Linkbox»
  if (now.dur > 0 && now.pos >= 0) { const start = Date.now() - now.pos * 1000; a.timestamps = { start: Math.round(start), end: Math.round(start + now.dur * 1000) }; }
  a.assets = { large_image: isWebUrl(now.thumb) && now.thumb.length < 256 ? now.thumb : 'linkbox', large_text: clip(now.album || now.title, 128) };
  if (!plain && isWebUrl(now.url) && now.url.length <= 512) a.buttons = [{ label: 'Открыть трек', url: now.url }];
  return a;
}

class Presence {
  // id() — Application ID из настроек, enabled() — включено ли, onStatus(status) — сообщить окну
  constructor(o = {}) {
    this.o = { id: () => '', enabled: () => true, onStatus: () => { }, list: () => pipes(), retryMs: 30e3, gapMs: 4000, pauseMs: 20e3, ...o };
    this.sock = null; this.ready = false; this.user = ''; this.error = ''; this.connecting = false; this.plain = false;
    this.last = null; this.sentAt = 0;
    this.t = { retry: 0, send: 0, pause: 0 };
  }
  get id() { return String(this.o.id() || '').trim(); }
  get on() { return !!this.o.enabled() && /^\d{15,22}$/.test(this.id); }
  status() { return { on: this.on, ready: this.ready, user: this.user, error: this.error, id: this.id }; }
  report() { this.o.onStatus(this.status()); }

  async connect() {
    if (!this.on || this.connecting || this.sock) return;
    const id = this.id;
    this.connecting = true;
    let sock;
    try { sock = await open(this.o.list()); }
    catch (e) { this.connecting = false; this.error = e.message; this.report(); this.retryLater(); return; }
    this.connecting = false;
    if (!this.on || this.id !== id || this.sock) { sock.destroy(); return; } // пока подключались, настройки сменились
    this.sock = sock; this.error = '';
    sock.on('data', decoder((op, d) => this.packet(op, d)));
    sock.on('error', () => { });
    sock.on('close', () => { if (this.sock === sock) this.dropped(); });
    sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: id }));
  }
  packet(op, d) {
    if (op === OP.PING) { if (this.sock) this.sock.write(encode(OP.PONG, d || {})); return; }
    if (op === OP.CLOSE) {
      const m = String((d && d.message) || '');
      this.error = (d && d.code === 4000) || /client.?id/i.test(m) ? 'Discord не принял этот Application ID — проверьте его' : `Discord закрыл подключение${m ? ': ' + m : ''}`;
      this.report();
      return;
    }
    if (op !== OP.FRAME || !d) return;
    if (d.evt === 'READY') {
      const u = d.data && d.data.user;
      this.ready = true; this.error = ''; this.user = (u && (u.global_name || u.username)) || '';
      this.report(); this.push(true);
      return;
    }
    if (d.evt === 'ERROR') {
      const msg = (d.data && d.data.message) || 'ошибка';
      // Старый Discord не знает новых полей — повторяем без них
      if (!this.plain && /status_display_type|buttons|not allowed|invalid/i.test(msg)) { this.plain = true; this.push(true); return; }
      this.error = `Discord: ${msg}`; this.report();
    }
  }
  dropped() {
    const was = this.ready;
    this.sock = null; this.ready = false; this.connecting = false;
    if (was && !this.error) this.error = 'Discord закрыт';
    this.report();
    this.retryLater();
  }
  retryLater() { clearTimeout(this.t.retry); if (this.on) this.t.retry = setTimeout(() => this.connect(), this.o.retryMs); }
  close() {
    for (const k in this.t) clearTimeout(this.t[k]);
    const s = this.sock;
    this.sock = null; this.ready = false; this.connecting = false; this.user = ''; this.error = '';
    if (s) { try { s.write(encode(OP.CLOSE, {})); } catch { } s.destroy(); }
    this.report();
  }
  restart() { this.close(); this.plain = false; if (this.on) this.connect(); }

  // Discord разрешает ~5 обновлений за 20 с — шлём не чаще раза в gapMs, всегда последнее
  push(force = false) {
    if (!this.ready || !this.sock) return;
    clearTimeout(this.t.send);
    const wait = force ? 0 : Math.max(0, this.sentAt + this.o.gapMs - Date.now());
    this.t.send = setTimeout(() => {
      if (!this.ready || !this.sock) return;
      this.sentAt = Date.now();
      this.sock.write(encode(OP.FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: activity(this.last, { plain: this.plain }) }, nonce: crypto.randomUUID() }));
    }, wait);
  }
  // Окно прислало «что играет» (смена трека, пауза, перемотка)
  now(d) {
    const prev = this.last;
    this.last = d;
    if (!this.ready) { if (d && d.playing) this.connect(); return; }
    clearTimeout(this.t.pause);
    // Пауза: карточку держим ещё pauseMs (вдруг сейчас продолжат), потом убираем
    if (prev && prev.playing && d && !d.playing && d.has) { this.t.pause = setTimeout(() => this.push(true), this.o.pauseMs); return; }
    const jumped = prev && d && Math.abs((Date.now() - (prev.at || 0)) / 1000 - ((d.pos || 0) - (prev.pos || 0))) > 3;
    if (d) d.at = Date.now();
    if (!prev || !d || prev.id !== d.id || prev.playing !== d.playing || jumped) this.push();
  }
}

module.exports = { OP, pipes, encode, decoder, open, activity, Presence };
