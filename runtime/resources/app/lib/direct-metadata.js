'use strict';

// Fields which describe a recording or its shared playback state. Keep this explicit:
// local file/cache/download state and future/private fields must never cross devices.
const KEYS = new Set([
  'id', 'title', 'artist', 'album', 'albumId', 'duration', 'url', 'alt', 'altLongFix', 'altReason', 'altTried', 'dzAlbum', 'parent',
  'thumb', 'cover', 'search', 'source', 'kind', 'from', 'spotify', 'ytId', 'dz', 'dzArtist', 'shazam',
  'genre', 'genreAt', 'genreRaw', 'genreSrc', 'year', 'explicit', 'rank', 'lyrics', 'lyricsLang',
  'myLyrics', 'myLyricsDel', 'exactSource', 'needsSource', 'giftSlotId', 'giftRemixOf', 'giftRemixSlotKey', 'lyricsSource', 'lyricsAt', 'liked', 'lt', 'mt', 'plays', 'pd', 'p0', 'lastPlayed', 'added', 'libAt', 'was',
  'edited' // когда трек правили руками (main/edit.js): сведение не возвращает стёртое намеренно (lib/sync.js mergeTrack)
]);
const WEB_KEYS = new Set(['url', 'alt', 'thumb', 'cover']);
const TEXT_KEYS = new Set([
  'title', 'artist', 'album', 'search', 'source', 'kind', 'from', 'spotify', 'dz', 'dzArtist', 'shazam',
  'genre', 'genreRaw', 'genreSrc', 'lyrics', 'lyricsLang', 'lyricsSource', 'altReason'
]);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE_RE = /^[a-z0-9]{4,20}$/;
const BAD_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);
const finiteNonnegative = v => Number.isFinite(v) && v >= 0;

// Адрес внутри домашней сети или этого компьютера (роутер, NAS, 127.0.0.1): ссылке от другого устройства туда
// нельзя — иначе связанное устройство могло бы заставить компьютер ходить по домашней сети (yt-dlp, обложки).
// Те же диапазоны, что у lib/util.js isPrivateIp; без модуля net — этот файл работает и внутри приложения для Android
function privateHost(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  let v4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h) ? h : null;
  const hex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/); // URL пишет ::ffff:192.168.1.1 как ::ffff:c0a8:101
  if (hex) { const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16); v4 = [a >> 8, a & 255, b >> 8, b & 255].join('.'); }
  else if (/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) v4 = h.slice(7);
  if (v4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(':')) return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  return !h.includes('.') || /\.(?:local|lan|home|internal|arpa|localhost)$/.test(h);
}

function webLink(value) {
  if (typeof value !== 'string' || !value || value.length > 2000 || /[\u0000-\u0020\\]/.test(value)) return false;
  // URL normalizes backslashes and accepts odd inputs; require an explicit web scheme first.
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const u = new URL(value);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) return false;
    // Reject likely local filesystem paths even when disguised as an HTTP URL, and anything inside the home network.
    if (privateHost(u.hostname)) return false;
    return true;
  } catch { return false; }
}

function trackSharedKey(key) {
  return typeof key === 'string' && !BAD_KEYS.has(key) && KEYS.has(key);
}

function cleanText(v, max = 4000) {
  return v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max);
}

function sharedTrack(track) {
  if (!isRecord(track) || typeof track.id !== 'string' || !ID_RE.test(track.id) || track.id in Object.prototype) return null;
  const out = {};
  for (const key of Object.keys(track)) {
    if (!trackSharedKey(key)) continue;
    const value = track[key];
    if (value == null) continue;
    if (key === 'myLyrics') {
      if (isRecord(value) && typeof value.text === 'string' && finiteNonnegative(value.at))
        out.myLyrics = { text: cleanText(value.text, 30000), at: value.at };
      continue;
    }
    if (key === 'exactSource' || key === 'needsSource') { if (typeof value === 'boolean') out[key] = value; continue; }
    if (['giftSlotId', 'giftRemixOf', 'giftRemixSlotKey'].includes(key)) { if (typeof value === 'string' && ID_RE.test(value) && !(value in Object.prototype)) out[key] = value; continue; }
    if (WEB_KEYS.has(key)) {
      if (webLink(value)) out[key] = value;
      else if(key==='url') out.url=''; // legacy wire format: invalid/local URL becomes empty
      continue;
    }
    if (key === 'id' || key === 'was') {
      if (key === 'id') out.id = track.id;
      else if (Array.isArray(value)) out.was = [...new Set(value.filter(x => typeof x === 'string' && ID_RE.test(x) && !(x in Object.prototype)))].slice(0, 100);
      continue;
    }
    if (key === 'altTried') { if(Array.isArray(value)) out.altTried=value.filter(webLink).slice(-5); continue; }
    if (key === 'parent' || key === 'ytId') { if(typeof value==='string' && ID_RE.test(value) && !(value in Object.prototype)) out[key]=value; continue; }
    if (['dz','dzArtist','dzAlbum','albumId'].includes(key)) { if(Number.isSafeInteger(value) && value>=0 || (typeof value==='string' && /^\d{1,20}$/.test(value))) out[key]=value; continue; }
    if (key==='explicit' && typeof value==='boolean') {out[key]=value;continue;}
    if(key==='spotify'){if(typeof value==='string' && (/^spotify:track:[a-z0-9]{1,40}$/i.test(value) || webLink(value)))out[key]=value;continue;}
    if (key === 'pd') {
      if (!isRecord(value)) continue;
      const pd = Object.create(null);
      for (const [device, count] of Object.entries(value)) {
        if (!BAD_KEYS.has(device) && DEVICE_RE.test(device) && Number.isSafeInteger(count) && count >= 0) pd[device] = count;
      }
      out.pd = { ...pd };
      continue;
    }
    if (TEXT_KEYS.has(key)) {
      if (typeof value === 'string' && !(/^(?:\s*[a-z]:[\\/]|\s*[\\/]|\s*~\/|\s*(?:file|content):)/i.test(value) && ['search','from','altReason'].includes(key))) out[key] = cleanText(value, key === 'lyrics' ? 65536 : 4000);
      continue;
    }
    if (key === 'liked') {
      if (typeof value === 'boolean') out.liked = value;
      continue;
    }
    // All other allowlisted fields are scalar numeric metadata/stamps; do not clone objects.
    if (typeof value === 'number' && Number.isFinite(value) && finiteNonnegative(value)) out[key] = value;
  }
  return out;
}

module.exports = { sharedTrack, trackSharedKey, webLink };
