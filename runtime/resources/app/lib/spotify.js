// Вход в Spotify и импорт: любимые треки и плейлисты. Звук Spotify не отдаёт — берём название/исполнителя,
// а сам трек при первом воспроизведении ищется на YouTube (как и у ссылок Spotify).
// Вход — Authorization Code + PKCE: нужен только Client ID приложения пользователя (секрет не нужен и не хранится).
// С февраля 2026 у приложений в Development Mode: владелец должен иметь Premium, до 5 пользователей,
// содержимое плейлистов отдаётся только для своих/совместных — чужие (подписки) читаем через открытую страницу.
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const R = require('./resolve');

const PORT = 8888;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = 'user-library-read playlist-read-private playlist-read-collaborative';
const API = 'https://api.spotify.com/v1';
const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sleep = ms => new Promise(res => setTimeout(res, ms));

// Трек Spotify → трек Linkbox (id такой же, как у треков, добавленных по ссылке Spotify, — без дублей)
function toTrack(tr, addedAt) {
  if (!tr || tr.type !== 'track' || tr.is_local || !tr.uri || !tr.name) return null;
  const artist = (tr.artists || []).map(a => a.name).filter(Boolean).join(', ');
  const img = tr.album && tr.album.images && tr.album.images[0];
  return {
    id: R.idOf(tr.uri), title: tr.name, artist, album: (tr.album && tr.album.name) || '',
    duration: Math.round((tr.duration_ms || 0) / 1000), thumb: img ? img.url : '', url: '',
    spotify: tr.uri, search: `${artist} - ${tr.name}`, source: 'Spotify', added: addedAt ? Date.parse(addedAt) || Date.now() : Date.now(),
  };
}

class Spotify {
  constructor(file, clientId) { this.file = file; this.clientId = clientId; this.s = this.load(); }
  load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; } }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.s), { mode: 0o600 }); }
  status() {
    const id = this.clientId();
    const ok = !!(this.s && this.s.refresh && this.s.clientId === id);
    return { clientId: !!id, loggedIn: ok, user: ok ? this.s.user : '', redirect: REDIRECT };
  }
  logout() { this.s = null; fs.rmSync(this.file, { force: true }); }

  // Открывает браузер, ждёт возврата на 127.0.0.1:8888/callback, меняет код на токены
  async login(openUrl) {
    const clientId = this.clientId();
    if (!clientId) throw new Error('Сначала вставьте Client ID в настройках');
    const verifier = b64url(crypto.randomBytes(64));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const code = await new Promise((resolve, reject) => {
      const done = (err, val) => { clearTimeout(timer); server.close(); server.closeIdleConnections(); err ? reject(err) : resolve(val); };
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, REDIRECT);
        if (u.pathname !== '/callback') { res.writeHead(404, { Connection: 'close' }); return res.end(); }
        const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>Linkbox</title><body style="font:16px system-ui;background:#0b0b0c;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p style="color:#999">${text}</p></div>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }); // иначе браузер при повторном входе постучится в старый сервер
        if (u.searchParams.get('state') !== state) { res.end(page('Что-то не так', 'Попробуйте войти ещё раз из Linkbox.')); return done(new Error('Ответ Spotify не совпал с запросом — попробуйте ещё раз')); }
        const err = u.searchParams.get('error');
        if (err) { res.end(page('Вход отменён', 'Можно закрыть эту вкладку.')); return done(new Error(err === 'access_denied' ? 'Вход отменён' : `Spotify: ${err}`)); }
        res.end(page('Готово!', 'Linkbox подключён к Spotify. Эту вкладку можно закрыть.'));
        done(null, u.searchParams.get('code'));
      });
      const timer = setTimeout(() => { server.close(); reject(new Error('Не дождался входа (5 минут) — попробуйте ещё раз')); }, 5 * 60e3);
      server.on('error', e => { clearTimeout(timer); reject(new Error(e.code === 'EADDRINUSE' ? `Порт ${PORT} занят другой программой — закройте её и попробуйте снова` : e.message)); });
      server.listen(PORT, '127.0.0.1', () => {
        openUrl('https://accounts.spotify.com/authorize?' + new URLSearchParams({
          client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state,
        }));
      });
    });
    const t = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
    this.s = { clientId, access: t.access_token, refresh: t.refresh_token, exp: Date.now() + (t.expires_in - 60) * 1000, user: '' };
    const me = await this.api('/me');
    this.s.user = me.display_name || me.id; this.s.userId = me.id;
    this.save();
    return this.status();
  }

  async tokenRequest(params) {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params), signal: AbortSignal.timeout(20000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = d.error_description || d.error || r.status;
      if (/invalid_client/i.test(d.error || '') || /client/i.test(why)) throw new Error('Spotify не принял Client ID — проверьте его в настройках');
      if (/redirect/i.test(why)) throw new Error(`В приложении на developer.spotify.com не добавлен адрес возврата ${REDIRECT}`);
      throw new Error(`Spotify: ${why}`);
    }
    return d;
  }
  async token() {
    if (!this.s || !this.s.refresh) throw Object.assign(new Error('Сначала войдите в Spotify (Настройки → Spotify)'), { code: 'NO_LOGIN' });
    if (this.s.access && Date.now() < this.s.exp) return this.s.access;
    let t;
    try { t = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.s.refresh, client_id: this.s.clientId }); }
    catch (e) { if (/invalid_grant|revoked/i.test(e.message)) { this.logout(); throw new Error('Вход в Spotify устарел — войдите заново'); } throw e; }
    this.s.access = t.access_token; this.s.exp = Date.now() + (t.expires_in - 60) * 1000;
    if (t.refresh_token) this.s.refresh = t.refresh_token;
    this.save();
    return this.s.access;
  }
  async api(path, tries = 4) {
    for (let i = 0; ; i++) {
      const endpoint = new URL(path.startsWith('http') ? path : API + path);
      if (endpoint.origin !== 'https://api.spotify.com' || !endpoint.pathname.startsWith('/v1/')) throw Error('Некорректная ссылка Spotify');
      const r = await fetch(endpoint, { headers: { Authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(30000) });
      if (r.status === 401 && i < tries) { this.s.exp = 0; continue; }
      if ((r.status === 429 || r.status >= 500) && i < tries) { await sleep(Math.min(30, +(r.headers.get('retry-after') || 2)) * 1000); continue; }
      if (r.status === 403) {
        const d = await r.json().catch(() => ({}));
        const msg = (d.error && d.error.message) || '';
        throw Object.assign(new Error(/premium/i.test(msg) ? 'Spotify: у владельца приложения на developer.spotify.com должен быть Premium'
          : /user.*(not|isn).*registered|developer dashboard/i.test(msg) ? 'Spotify: добавьте свой аккаунт в User Management приложения на developer.spotify.com'
            : `Spotify запретил доступ${msg ? ': ' + msg : ''}`), { status: 403 });
      }
      if (!r.ok) throw Object.assign(new Error(`Spotify ответил ${r.status}`), { status: r.status });
      return r.json();
    }
  }
  // Все страницы списка (по 50)
  async all(path, onPage) {
    const out = [];
    const base = new URL(API + path);
    const seen = new Set();
    let total;
    for (let url = path; url;) {
      const current = new URL(url.startsWith('http') ? url : API + url);
      if (current.origin!==base.origin || current.pathname!==base.pathname ||
          Number(current.searchParams.get('offset')||0)!==out.length || seen.has(current.href))
        throw Error('Нарушена последовательность страниц Spotify');
      seen.add(current.href);
      const d = await this.api(url);
      if (!Array.isArray(d?.items) || (d.offset!=null && d.offset!==out.length))
        throw Error('Неполная страница Spotify');
      if (Number.isInteger(d.total)) {
        if (total!=null && total!==d.total) throw Error('Список изменился. Повторите импорт');
        total=d.total;
      }
      out.push(...d.items);
      onPage?.(out.length, total ?? out.length);
      url=d.next;
      if (!d.items.length && (url || out.length<total)) throw Error('Пустая страница Spotify. Импорт остановлен');
      if (!url && out.length<total) {
        const next=new URL(base);
        next.searchParams.set('offset',String(out.length));
        url=next.href;
      }
    }
    if (total!=null && total!==out.length) throw Error('Размер плейлиста изменился. Повторите импорт');
    return out;
  }

  async liked(onProgress) {
    const items = await this.all('/me/tracks?limit=50', onProgress);
    return items.map(x => x && toTrack(x.track || x.item, x.added_at)).filter(Boolean);
  }
  async playlists() {
    const me = this.s.userId;
    const items = await this.all('/me/playlists?limit=50');
    return items.filter(Boolean).map(p => ({
      id: p.id, name: p.name, owner: (p.owner && (p.owner.display_name || p.owner.id)) || '',
      own: (p.owner && p.owner.id === me) || !!p.collaborative,
      total: (p.items && p.items.total) ?? (p.tracks && p.tracks.total) ?? 0,
      image: (p.images && p.images[0] && p.images[0].url) || '',
    }));
  }
  async resolvePlaylist(p, onProgress) {
    if (!/^[A-Za-z0-9]{22}$/.test(p.id)) throw Error('Неверный адрес плейлиста Spotify');
    const url='https://open.spotify.com/playlist/'+p.id;
    if (this.status().loggedIn) {
      try {
        const items=await this.all('/playlists/'+p.id+'/items?limit=50',onProgress);
        const tracks=items.map(x=>x && toTrack(x.item||x.track,x.added_at)).filter(Boolean);
        if (!tracks.length) throw Error('Нет доступных песен в плейлисте');
        const meta=p.name?p:await this.api('/playlists/'+p.id+'?fields=name,images').catch(()=>({}));
        return {url,kind:'playlist',name:meta.name||'Spotify '+p.id,cover:p.image||meta.images?.[0]?.url||'',
          tracks,warning:items.length===tracks.length?'':'Пропущено недоступных позиций, локальных файлов или выпусков: '+(items.length-tracks.length)};
      } catch(e) { if (![403,404].includes(e.status)) throw e; }
    }
    let embedded;
    try { embedded=await R.resolveSpotify(url); } catch { /* Страница может быть доступна, даже если виджет не загрузился. */ }
    const n=embedded?.tracks.length||0;
    if (n && (p.total ? n===p.total : n<100)) return {...embedded,url};
    try {
      const data=await require('./spotify-public').publicPlaylist(p.id,onProgress);
      if (data.tracks.length<n || (p.total && data.tracks.length<p.total)) throw Error('Не совпадает размер плейлиста');
      return {kind:'playlist',tracks:data.tracks,name:data.name||embedded?.name||p.name||'Spotify',cover:embedded?.cover||p.image||'',url};
    } catch(e) {
      throw Error('Spotify · F4 для входа или архива. Список не сохранён. '+e.message+'');
    }
  }
  async playlistTracks(p,onProgress) {
    return (await this.resolvePlaylist(p,onProgress)).tracks;
  }

}

module.exports = { Spotify, toTrack, REDIRECT };

// ── Импорт из архива данных Spotify (без Premium): spotify.com → Конфиденциальность → «Скачать данные» ──
// В архиве: YourLibrary.json { tracks: [{ artist, album, track, uri }] } и Playlist1.json { playlists: [{ name, items: [{ track: { trackName, artistName, albumName, trackUri } }] }] }
const zlib = require('zlib');

// Маленький читатель ZIP (только нужные .json): центральный каталог → локальные заголовки → deflate
function zipJsonFiles(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Это не ZIP-архив');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < count && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!/(YourLibrary|Playlist\d*)\.json$/i.test(name)) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + csize);
    out[name] = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
  }
  return out;
}

const exportTrack = (name, artist, album, uri) => uri && /^spotify:track:/.test(uri) && name ? {
  id: R.idOf(uri), title: name, artist: artist || '', album: album || '', duration: 0, thumb: '', url: '',
  spotify: uri, search: `${artist || ''} - ${name}`, source: 'Spotify', added: Date.now(),
} : null;

// files — пути к .zip или .json → { liked: [...], playlists: [{ name, tracks }] }
function parseExport(files) {
  const texts = {};
  for (const f of files) {
    const buf = fs.readFileSync(f);
    if (/\.zip$/i.test(f)) Object.assign(texts, zipJsonFiles(buf));
    else texts[f] = buf.toString('utf8');
  }
  const liked = [], playlists = [];
  for (const [name, text] of Object.entries(texts)) {
    let d; try { d = JSON.parse(text.replace(/^﻿/, '')); } catch { continue; }
    if (Array.isArray(d.tracks) && d.tracks.some(x => x && x.uri)) { // YourLibrary.json
      for (const x of d.tracks) { const t = exportTrack(x.track, x.artist, x.album, x.uri); if (t) liked.push(t); }
    }
    if (Array.isArray(d.playlists)) {
      for (const p of d.playlists) {
        const tracks = (p.items || []).map(it => it && it.track && exportTrack(it.track.trackName, it.track.artistName, it.track.albumName, it.track.trackUri)).filter(Boolean);
        if (p.name && tracks.length) playlists.push({ name: p.name, tracks });
      }
    }
  }
  if (!liked.length && !playlists.length) throw new Error('В выбранных файлах нет лайков и плейлистов Spotify. Нужен архив my_spotify_data.zip или файлы YourLibrary.json / Playlist1.json');
  return { liked, playlists };
}

module.exports.parseExport = parseExport;
