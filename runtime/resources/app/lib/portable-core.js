'use strict';
// Conservative, serverless metadata packet. Review/approval is intentionally owned by the caller.
// Platform wrappers compute SHA-256 over checksumText; this module never touches I/O or crypto.
const SCHEMA = 'linkbox-portable-exchange';
const VERSION = 1;
const MAX_AGE = 180 * 864e5;
const MAX_TRACKS = 5000;
const MAX_PLAYLISTS = 500;
const MAX_IDS = 10000;
const ID_RE = /^(?!__proto__$|prototype$|constructor$)[a-zA-Z0-9_-]{1,128}$/;
const SOURCES = new Set(['YouTube', 'SoundCloud']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const obj = x => x && typeof x === 'object' && !Array.isArray(x);
const str = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\\]/.test(value)) return '';
  let u;
  try { u = new URL(value); } catch { return ''; }
  if (!['https:', 'http:'].includes(u.protocol) || u.port || u.username || u.password || u.hash) return '';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  // Only canonical public media URLs. Do not carry arbitrary website URLs.
  if (host === 'youtu.be') {
    if (u.search || !/^\/[A-Za-z0-9_-]{11}\/?$/.test(u.pathname)) return '';
    return `https://youtu.be${u.pathname.replace(/\/$/, '')}`;
  }
  if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
    if (u.pathname !== '/watch' || !/^v=[A-Za-z0-9_-]{11}$/.test(u.searchParams.toString())) return '';
    return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`;
  }
  if (host === 'soundcloud.com' || host === 'www.soundcloud.com') {
    if (u.search || !/^\/[a-z0-9_-]{1,40}\/[a-z0-9_-]{1,120}\/?$/i.test(u.pathname)) return '';
    return `https://soundcloud.com${u.pathname.replace(/\/$/, '')}`;
  }
  return '';
}
function effectiveSource(track) { const alt=typeof track?.alt==='string'?track.alt.trim():'';return alt?safeUrl(alt):safeUrl(track?.url); }
function isoNow(now) { const n = now === undefined ? Date.now() : +now; if (!Number.isFinite(n)) throw new TypeError('invalid now'); return new Date(n).toISOString(); }
function checksumText(packet) {
  const copy = { ...packet }; delete copy.checksum;
  return JSON.stringify(copy);
}
function safeId(id) { return typeof id === 'string' && ID_RE.test(id); }
function checkLibrary(l) {
  if (!obj(l) || !obj(l.tracks) || !Array.isArray(l.order) || !Array.isArray(l.playlists)) throw Error('Нужна полная копия библиотеки');
}
function over(a,b) {return a.length>MAX_TRACKS || b.length>MAX_PLAYLISTS || b.some(p=>Array.isArray(p?.tracks)&&p.tracks.length>MAX_IDS);}
function buildBody(library, now) {
  checkLibrary(library);
  if(over(library.order,library.playlists)) throw Error('Библиотека превышает лимиты переносимого пакета');
  const stamp = isoNow(now), tracks = [], playlists = [];
  for (const id of new Set(library.order)) {
    if (!safeId(id) || !own(library.tracks,id) || own(library.removed || {},id)) continue;
    const t=library.tracks[id];
    if(!obj(t) || (t.id && t.id!==id)) continue;
    const url = safeUrl(t.url);
    if (!safeId(id) || !url || !t.title || typeof t.title !== 'string') continue;
    const entry = { id, title: str(t.title, 300), artist: str(t.artist, 300), album: str(t.album, 300), duration: Number.isFinite(+t.duration) ? Math.max(0, Math.min(86400, Math.round(+t.duration))) : 0, liked: t.liked === true, url };
    const source = str(t.source, 40); if (SOURCES.has(source)) entry.source = source;
    tracks.push(entry);
  }
  const accepted = new Set(tracks.map(t => t.id));
  const srcPlaylists = Array.isArray(library && library.playlists) ? library.playlists : [];
  for (const p of srcPlaylists.slice(0, MAX_PLAYLISTS)) {
    if (!obj(p)) continue;
    const id = p.pcId || p.gid || p.id;
    if(!safeId(id) || own(library.removedPl || {},id)) continue;
    const name = str(p.name, 120);
    if (!id || !name || !Array.isArray(p.tracks)) continue;
    const ids = p.tracks.filter(x => typeof x === 'string' && accepted.has(x)).slice(0, MAX_IDS);
    playlists.push({ id, name, tracks: ids });
  }
  const packet = { schema: SCHEMA, version: VERSION, createdAt: stamp, tracks, playlists };
  return packet;
}
function project(localLibrary, packet, digest, now) {
  const current = +(now === undefined ? Date.now() : now);
  checkLibrary(localLibrary);
  const result = JSON.parse(JSON.stringify(localLibrary));
  const summary = { status: 'invalid', addedTracks: [], addedPlaylists: [], conflicts: [], skippedTracks: [], skippedPlaylists: [], errors: [] };
  if (!obj(packet) || packet.schema !== SCHEMA || packet.version !== VERSION || !Array.isArray(packet.tracks) || !Array.isArray(packet.playlists)) {
    summary.errors.push('unsupported-packet'); return { summary, result };
  }
  if (over(packet.tracks,packet.playlists)) {summary.errors.push('packet-too-large'); return {summary,result};}
  if (typeof packet.checksum !== 'string' || digest !== packet.checksum) {
    summary.errors.push('checksum-mismatch'); return { summary, result };
  }
  const created = Date.parse(packet.createdAt);
  if (!Number.isFinite(created) || created > current + 60000 || current - created > MAX_AGE) {
    summary.errors.push('invalid-or-expired-date'); return { summary, result };
  }
  const localOrder=new Set(result.order);
  const soloGift=packet.playlists.length===1&&Array.isArray(packet.playlists[0]?.tracks)&&packet.tracks.every(t=>packet.playlists[0].tracks.includes(t?.id));
  const accepted = new Set();
  for (const t of packet.tracks.slice(0, MAX_TRACKS)) {
    if (!obj(t) || !safeId(t.id) || !str(t.title, 300) || !safeUrl(t.url) || !Number.isFinite(+t.duration) || +t.duration < 0 || +t.duration > 86400 || (t.liked !== true && t.liked !== false)) {
      summary.skippedTracks.push(obj(t) ? str(t.id, 128) : ''); continue;
    }
    const clean = { id: t.id, title: str(t.title, 300), artist: str(t.artist, 300), album: str(t.album, 300), duration: Math.round(+t.duration), liked: t.liked, url: safeUrl(t.url) };
    if (soloGift) clean.exactSource = true;
    if (['YouTube', 'SoundCloud'].includes(t.source)) clean.source = t.source;
    if (own(result.removed || {},t.id)) {summary.conflicts.push({kind:'track',id:t.id,reason:'local-deletion'}); continue;}
    if (own(result.tracks,t.id)) {
      const x=result.tracks[t.id];
      if (localOrder.has(t.id) && obj(x) && safeUrl(x.url)===clean.url) accepted.add(t.id);
      if (!accepted.has(t.id) || !Object.keys(clean).every(k=>k==='url'?safeUrl(x.url)===clean.url:(x[k] ?? (k==='liked'?false:k==='duration'?0:''))===clean[k])) summary.conflicts.push({kind:'track',id:t.id,reason:'exists'});
      continue;
    }
    result.tracks[t.id] = clean; result.order.push(t.id); accepted.add(t.id); summary.addedTracks.push(t.id);
  }
  const existing = new Map();
  for(const p of result.playlists) for(const id of [p?.id,p?.gid,p?.pcId]) if(id) existing.set(id,p);
  for(const p of result.smart || []) if(p?.id) existing.set(p.id,null);
  for (const p of packet.playlists.slice(0, MAX_PLAYLISTS)) {
    if (!obj(p) || !safeId(p.id) || !str(p.name, 120) || !Array.isArray(p.tracks)) { summary.skippedPlaylists.push(obj(p) ? str(p.id, 128) : ''); continue; }
    const ids = [...new Set(p.tracks.filter(id => accepted.has(id)))];
    const prev=existing.get(p.id);
    if(prev && prev.name===str(p.name,120) && JSON.stringify(prev.tracks)===JSON.stringify(ids)) continue;
    if (existing.has(p.id) || (obj(result.removedPl) && own(result.removedPl, p.id))) {
      summary.conflicts.push({ kind: 'playlist', id: p.id, reason: existing.has(p.id) ? 'exists' : 'local-deletion' }); continue;
    }
    result.playlists.push({ id: p.id, name: str(p.name, 120), tracks: ids }); existing.set(p.id,result.playlists.at(-1)); summary.addedPlaylists.push(p.id);
  }
  summary.status = summary.errors.length ? 'invalid' : 'ready';
  return { summary, result };
}
module.exports = { buildBody, checksumText, project, safeUrl, effectiveSource };
