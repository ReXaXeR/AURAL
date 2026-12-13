// Поиск на YouTube напрямую (тем же запросом, что делает сайт), без запуска yt-dlp: 0,3–1 с вместо ~2,2 с.
// Ответ — в том же виде, что у «yt-dlp -J --flat-playlist ytsearchN:…», поэтому разбор везде прежний (lib/resolve.js
// подставляет его в run()). Не вышло — сеть, YouTube поменял ответ — вызывающий спрашивает yt-dlp, как раньше.
'use strict';

const API = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const VIDEOS = 'EgIQAfABAQ=='; // «только видео» — тот же фильтр, что у yt-dlp
let ver = '2.20251101.00.00', verAt = 0; // версия сайта: устарела — узнаём свежую с главной страницы
// В Electron — сеть Chromium (main/stream.js → lib/resolve.js useFetch): её адреса сайтов в памяти и открытое
// соединение с YouTube. Через fetch Node (свой поиск адреса каждый раз) поиск падал, когда DNS у VPN на минуту
// переставал отвечать, — а с ним и включение песен из каталога (две красные ошибки), хотя звук YouTube шёл
let http = (u, o) => fetch(u, o);
const useFetch = fn => { http = fn; };

const txt = x => !x ? '' : x.simpleText != null ? String(x.simpleText) : Array.isArray(x.runs) ? x.runs.map(r => r.text || '').join('') : '';
// «2:19» → 139, «1:02:03» → 3723
function secs(s) {
  const p = String(s || '').trim().split(':');
  if (!p[0] || p.some(x => !/^\d+$/.test(x))) return null;
  return p.reduce((a, b) => a * 60 + +b, 0);
}
// «3,925,433 views» → 3925433, «No views» → 0; «12 watching» (трансляция) → null
function views(s) {
  s = String(s || '');
  if (/^no views/i.test(s)) return 0;
  const m = /^([\d,.\s ]+)\s*views?$/i.exec(s.trim());
  return m ? +m[1].replace(/\D/g, '') : null;
}

function entry(v) {
  const id = v && v.videoId;
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  const by = v.ownerText || v.longBylineText || v.shortBylineText;
  const run0 = (by && Array.isArray(by.runs) && by.runs[0]) || {};
  const cid = (run0.navigationEndpoint && run0.navigationEndpoint.browseEndpoint && run0.navigationEndpoint.browseEndpoint.browseId) || null;
  const vc = txt(v.viewCountText);
  const live = (v.badges || []).some(b => /LIVE/.test((b.metadataBadgeRenderer && b.metadataBadgeRenderer.style) || '')) || /watching|waiting/i.test(vc);
  const name = txt(by) || null;
  return {
    _type: 'url', ie_key: 'Youtube', id, url: `https://www.youtube.com/watch?v=${id}`, title: txt(v.title),
    description: txt(v.detailedMetadataSnippets && v.detailedMetadataSnippets[0] && v.detailedMetadataSnippets[0].snippetText) || null,
    duration: secs(v.lengthText && txt(v.lengthText)), channel_id: cid, channel: name, uploader: name,
    channel_url: cid ? `https://www.youtube.com/channel/${cid}` : null,
    thumbnails: (v.thumbnail && v.thumbnail.thumbnails) || [], view_count: live ? null : views(vc),
    live_status: live ? 'is_live' : null,
  };
}

// Разделы ответа → песни и токен продолжения. unknown — песни пришли в незнакомом виде (тогда пусть разбирает yt-dlp)
function scan(sections) {
  const out = { entries: [], token: null, unknown: false };
  for (const s of sections || []) {
    const c = s && s.continuationItemRenderer;
    if (c) { out.token = (c.continuationEndpoint && c.continuationEndpoint.continuationCommand && c.continuationEndpoint.continuationCommand.token) || null; continue; }
    for (const x of (s && s.itemSectionRenderer && s.itemSectionRenderer.contents) || []) {
      if (x.videoRenderer) { const e = entry(x.videoRenderer); if (e) out.entries.push(e); }
      else if (x.lockupViewModel || x.videoWithContextRenderer) out.unknown = true;
    }
  }
  return out;
}
const firstPage = j => j && j.contents && j.contents.twoColumnSearchResultsRenderer && j.contents.twoColumnSearchResultsRenderer.primaryContents
  && j.contents.twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer && j.contents.twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer.contents;
const nextPage = j => { const a = j && j.onResponseReceivedCommands && j.onResponseReceivedCommands[0]; return a && a.appendContinuationItemsAction && a.appendContinuationItemsAction.continuationItems; };

async function post(body) {
  const r = await http(API, {
    method: 'POST', credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, 'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': ver, Origin: 'https://www.youtube.com' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: ver, hl: 'en', timeZone: 'UTC', utcOffsetMinutes: 0 } }, ...body }),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw Object.assign(new Error(`YouTube ответил ${r.status}`), { status: r.status });
  return r.json();
}
// Свежая версия сайта (не чаще раза в час): старую YouTube может перестать принимать
async function freshVersion() {
  if (Date.now() - verAt < 3600e3) return false;
  verAt = Date.now();
  const o = { headers: { 'User-Agent': UA, 'Accept-Language': 'en', Cookie: 'SOCS=CAI' }, signal: AbortSignal.timeout(6000) };
  const r = await http('https://www.youtube.com/', { ...o, credentials: 'omit' }).catch(() => fetch('https://www.youtube.com/', o));
  const m = /"INNERTUBE_CLIENT_VERSION":"([\d.]+)"/.exec(await r.text());
  if (!m || m[1] === ver) return false;
  ver = m[1];
  return true;
}

// filter: false — без фильтра «только видео»: YouTube тогда ищет мягче (нужно, когда с фильтром пусто)
async function search(q, n = 20, { filter = true } = {}) {
  const body = { query: q, ...(filter ? { params: VIDEOS } : {}) };
  const page = async () => {
    let j;
    try { j = await post(body); }
    catch (e) { if (e.status >= 400 && e.status < 500 && await freshVersion().catch(() => false)) j = await post(body); else throw e; }
    let p = firstPage(j);
    if (!Array.isArray(p) && await freshVersion().catch(() => false)) p = firstPage(await post(body));
    if (!Array.isArray(p)) throw new Error('непонятный ответ YouTube');
    return scan(p);
  };
  const r = await page();
  if (!r.entries.length && r.unknown) throw new Error('песни в незнакомом виде');
  // нужно больше, чем на первой странице (около 20), — следующая
  if (r.entries.length < n && r.token) {
    try { const more = scan(nextPage(await post({ continuation: r.token }))); r.entries.push(...more.entries); } catch { }
  }
  const seen = new Set();
  const entries = r.entries.filter(e => !seen.has(e.id) && seen.add(e.id)).slice(0, n);
  return { _type: 'playlist', id: q, title: q, entries };
}

module.exports = { search, scan, entry, secs, views, useFetch };
