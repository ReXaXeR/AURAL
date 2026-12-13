'use strict';
// Поиск. Поле сверху: при наборе — подсказки (недавние запросы, свои треки, исполнители и песни из каталога),
// ↑↓ — выбрать, Enter — открыть, Esc — закрыть. Enter без выбора — экран поиска по разделам: исполнители и песни
// (каталог Deezer, версии одной песни — в «папке»), по словам из песни (Genius), в библиотеке (и по текстам песен),
// YouTube, SoundCloud. Ссылка в поле — как раньше, предпросмотр (lists.js submitLink).
const SR = { q: '', tab: 'all', seq: 0, data: {}, open: {} }; // data[раздел]: undefined — ищу, { err } — ошибка
const TABS = [['all', 'Всё'], ['songs', 'Песни'], ['artists', 'Исполнители'], ['lyr', 'По словам'], ['local', 'В библиотеке'], ['yt', 'YouTube'], ['sc', 'SoundCloud']];
const isUrlText = s => { s = String(s || '').trim(); return /^https?:\/\//i.test(s) || /^(www\.|m\.)?[\w-]+(\.[\w-]+)*\.(?:[a-zа-яё]{2,63}|xn--[a-z0-9-]{2,59})\/\S*$/i.test(s); };
const nrm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const wordsOf = s => nrm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const fansText = n => n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',').replace(/,0$/, '')} млн поклонников` : n >= 1e3 ? `${Math.round(n / 1e3)} тыс. поклонников` : plural(n, 'поклонник', 'поклонника', 'поклонников');

// ── Навигация «назад» (поиск → исполнитель → альбом) ──
const NAV = { stack: [] };
function navTo(v) {
  NAV.stack.push({ v: view, y: $('#main').scrollTop });
  if (NAV.stack.length > 40) NAV.stack.shift();
  view = v; filter = ''; SEL.ids.clear(); closeNow(); preview = null; renderPreview(); render(); $('#main').scrollTop = 0;
}
function navBack() {
  const p = NAV.stack.pop(); if (!p) return;
  view = p.v; filter = ''; closeNow(); render();
  requestAnimationFrame(() => { if (p.y) tlAll(); $('#main').scrollTop = p.y || 0; }); // длинный список дописывается порциями — сначала весь
}
const backBtn = () => NAV.stack.length ? `<button class="ib back" data-a="navback" title="Назад (кнопка мыши «назад»)">${icon('back')}</button>` : '';
ACT.navback = () => navBack();
window.addEventListener('mouseup', e => { if (e.button === 3) { e.preventDefault(); navBack(); } });

// ── Свои треки: название, исполнитель, альбом (все слова запроса) ──
function libMatches(q, n = 50) {
  const w = wordsOf(q); if (!w.length) return [];
  const out = [];
  for (const id of L.order) {
    const t = L.tracks[id]; if (!t || t.parent) continue;
    const s = nrm(`${t.title} ${t.artist} ${t.album || ''}`);
    if (w.every(x => s.includes(x))) { out.push(t); if (out.length >= n) break; }
  }
  return out;
}

// ── Поиск ──
// Поле поиска — в фокус, старый запрос выделен: первая же буква его заменит
function focusSearch() { const i = $('#linkInput'); i.focus(); i.select(); }
function openSearch(q, tab = 'all') {
  q = String(q || '').trim();
  if (!q) return navTo({ name: 'search', q: '' });
  if (isUrlText(q)) return submitLink(/^https?:\/\//i.test(q) ? q : 'https://' + q);
  closeSugg();
  $('#linkInput').value = q; $('#linkInput').blur();
  rememberQuery(q);
  if (view.name === 'search' && view.q === q) { SR.tab = tab; return render(); }
  runSearch(q, tab);
  if (view.name === 'search') { view = { name: 'search', q }; render(); $('#main').scrollTop = 0; } // новый запрос с экрана поиска — без «назад» на каждый
  else navTo({ name: 'search', q });
}
function runSearch(q, tab = 'all') {
  const seq = ++SR.seq;
  Object.assign(SR, { q, tab, data: {}, open: {} });
  const got = (k, p) => p.then(v => v, e => ({ err: errText(e) })).then(v => {
    if (seq !== SR.seq) return;
    if (Array.isArray(v)) v.forEach(remember1); else if (v && v.tracks) v.tracks.forEach(remember1);
    SR.data[k] = v; paintSearch();
  });
  const local = { tracks: libMatches(q), lyr: null };
  SR.data.local = local;
  lbx.searchLocal(q).then(l => { if (seq !== SR.seq) return; local.lyr = l; paintSearch(); }).catch(() => { local.lyr = []; });
  if (!netOnline) { for (const k of ['artists', 'songs', 'lyr', 'yt']) SR.data[k] = { err: 'Нет интернета' }; return; }
  got('artists', lbx.searchArtists(q, 8));
  got('songs', lbx.searchSongs(q, 40));
  got('yt', lbx.searchYouTube(q, 20));
  if (wordsOf(q).length >= 2) got('lyr', lbx.searchLyrics(q)); else SR.data.lyr = { via: 'none', tracks: [], hits: {}, short: true };
  if (tab === 'sc') loadSc();
}
const remember1 = t => { if (t && t.id && !L.tracks[t.id]) tmp.set(t.id, t); };
function loadSc() {
  if (SR.data.sc !== undefined && !SR.data.sc?.err) return;
  const seq = SR.seq;
  SR.data.sc = undefined;
  lbx.searchSoundCloud(SR.q).then(v => v, e => ({ err: errText(e) })).then(v => { if (seq !== SR.seq) return; if (Array.isArray(v)) v.forEach(remember1); SR.data.sc = v; paintSearch(); });
}
function rememberQuery(q) {
  const r = [q, ...(L.settings.recentSearches || []).filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 12);
  L.settings.recentSearches = r; lbx.setSettings({ recentSearches: r });
}

// ── Экран поиска ──
function renderSearch(v) {
  if (view.q && view.q !== SR.q) runSearch(view.q); // вернулись «назад» к прошлому запросу
  if (!view.q) { v.innerHTML = searchHome(); return; }
  v.innerHTML = `<div class="srch">
    <div class="v-head">${backBtn()}<div class="grow"><div class="pv-kind">Поиск</div><h1 class="sr-q">${esc(SR.q)}</h1></div></div>
    <div class="seg srch-tabs">${TABS.map(([k, n]) => `<button data-a="srtab" data-v="${k}" class="${SR.tab === k ? 'on' : ''}">${n}</button>`).join('')}</div>
    <div id="srBody">${srBody()}</div></div>`;
  highlightNow();
}
function paintSearch() {
  if (view.name !== 'search' || !$('#srBody')) return;
  const y = $('#main').scrollTop;
  $('#srBody').innerHTML = srBody();
  $('#main').scrollTop = y;
  highlightNow();
}
ACT.srtab = b => { SR.tab = b.dataset.v; if (SR.tab === 'sc') loadSc(); document.querySelectorAll('.srch-tabs button').forEach(x => x.classList.toggle('on', x.dataset.v === SR.tab)); paintSearch(); $('#main').scrollTop = 0; };
ACT.srsc = () => { SR.tab = 'sc'; loadSc(); render(); };

// Пустой экран поиска: подсказка, «что играет?», недавние запросы
function searchHome() {
  const rec = L.settings.recentSearches || [];
  return `<div class="srch">
    <div class="v-head">${backBtn()}<div class="grow"><h1>Поиск</h1><div class="sub">Название песни, исполнитель или строчка из песни — пишите в поле сверху</div></div></div>
    <div class="id-cards">${LISTEN_MODES.map(m => `<button class="id-card" data-a="listen" data-v="${m.k}">${icon(m.ic)}<b>${m.t}</b><small>${m.s}</small></button>`).join('')}</div>
    ${rec.length ? `<section class="hs"><div class="hs-head"><div class="grow"><h2>Недавние запросы</h2></div><button class="btn" data-a="srclear">Очистить</button></div>
      <div class="rec-chips">${rec.map(q => `<button class="chip" data-a="srgo" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div></section>` : ''}
  </div>`;
}
ACT.srgo = b => openSearch(b.dataset.q);
ACT.srclear = () => { L.settings.recentSearches = []; lbx.setSettings({ recentSearches: [] }); render(); };

const loadingHtml = (text = 'Ищу…') => `<div class="sr-load"><i></i>${esc(text)}</div>`;
const errHtml = e => `<div class="sr-err">${esc(e)}</div>`;
// Раздел: заголовок, «Все →», тело. hideEmpty — на вкладке «Всё» пустые разделы не показываем
function sec(k, title, body, { more = false, sub = '' } = {}) {
  if (body == null) return '';
  return `<section class="hs sr-sec" data-sec="${k}"><div class="hs-head"><div class="grow"><h2>${title}</h2>${sub ? `<small>${sub}</small>` : ''}</div>${more ? `<button class="btn" data-a="srtab" data-v="${k}">Все</button>` : ''}</div>${body}</section>`;
}

function srBody() {
  const all = SR.tab === 'all', d = SR.data, parts = [];
  const want = k => all || SR.tab === k;
  if (all) parts.push(bestHtml());
  if (want('artists')) parts.push(artistsSec(all ? 6 : 50, all));
  if (want('songs')) parts.push(songsSec('songs', 'Песни', d.songs, all ? 8 : 200, all, 'sr-songs'));
  // Запрос — это имя исполнителя или название песни: совпадения «по словам» тогда вторичны, их — ниже YouTube
  const named = all && (bestHtml() || (Array.isArray(d.songs) && d.songs.slice(0, 5).some(t => DZ_norm(t.title) === DZ_norm(SR.q))));
  if (want('lyr') && !named) parts.push(lyrSec(all ? 4 : 50, all));
  if (want('local')) parts.push(localSec(all ? 5 : 200, all));
  if (want('yt')) parts.push(songsSec('yt', 'YouTube', d.yt, all ? 6 : 200, all, 'sr-yt', 'Видео без часовых подборок и стримов'));
  if (want('lyr') && named) parts.push(lyrSec(3, all));
  if (SR.tab === 'sc') parts.push(songsSec('sc', 'SoundCloud', d.sc, 200, false, 'sr-sc'));
  if (all) parts.push(`<div class="sr-more"><button class="btn" data-a="srsc">${icon('search')}Искать на SoundCloud</button></div>`);
  const html = parts.filter(Boolean).join('');
  const done = ['artists', 'songs', 'lyr', 'yt'].every(k => d[k] !== undefined) && d.local?.lyr != null;
  if (!html.replace(/<div class="sr-more">.*<\/div>$/s, '').trim() && done) return `<div class="empty"><h2>Ничего не нашлось</h2>Попробуйте написать иначе — или строчку из песни${!netOnline ? '<br>Нет интернета: искал только в библиотеке' : ''}</div>` + html;
  return html;
}

// Лучшее совпадение: исполнитель, чьё имя и есть запрос
function bestHtml() {
  const a = Array.isArray(SR.data.artists) && SR.data.artists[0];
  if (!a || DZ_norm(a.name) !== DZ_norm(SR.q)) return '';
  return `<div class="sr-best" data-a="openartist" data-aid="${esc(a.id)}" data-an="${esc(a.name)}">
    <div class="sr-best-pic" style="background-image:url('${thumb(a.picture)}')"></div>
    <div class="grow"><div class="pv-kind">Исполнитель</div><div class="sr-best-name">${esc(a.name)}</div><div class="pv-sub">${fansText(a.fans)}${a.albums ? ' · ' + plural(a.albums, 'альбом', 'альбома', 'альбомов') : ''}</div></div>
    <button class="btn primary" data-a="artplayref" data-aid="${esc(a.id)}">${icon('play')}Слушать</button><button class="btn">Открыть</button></div>`;
}
const DZ_norm = s => nrm(s).replace(/[^\p{L}\p{N}]+/gu, '');

function artistCards(list) {
  return `<div class="cards art-cards">${list.map(a => `<div class="card acard" data-a="openartist" data-aid="${esc(a.id)}" data-an="${esc(a.name)}" title="${esc(a.name)}">
    <div class="c-cover round" style="background-image:url('${thumb(a.picture)}')"></div><div class="c-title">${esc(a.name)}</div><div class="c-artist">${a.fans ? fansText(a.fans) : 'исполнитель'}</div></div>`).join('')}</div>`;
}
function artistsSec(limit, all) {
  const d = SR.data.artists;
  if (d === undefined) return sec('artists', 'Исполнители', loadingHtml());
  if (d.err) return all ? '' : sec('artists', 'Исполнители', errHtml(d.err));
  const list = d.filter(a => !(all && bestHtml() && a === d[0])).slice(0, limit);
  if (!list.length) return all ? '' : sec('artists', 'Исполнители', errHtml('Исполнителей не нашлось'));
  return sec('artists', 'Исполнители', artistCards(list), { more: all && d.length > limit });
}

// Список песен «папками»: главная версия, остальные (speed up, remix, live…) — под ней по кнопке
function groupsHtml(groups, { host, limit = 1e9, src = null, sub = null }) {
  const open = SR.open[host] || (SR.open[host] = new Set());
  const ids = [];
  let i = 0;
  const html = groups.slice(0, limit).map((g, n) => {
    const isOpen = open.has(g.key);
    ids.push(g.main.id);
    let h = rowHtml(g.main, i++, { inLib: false, ver: g.mainLabel, num: n + 1, src: src ? src(g.main) : null, sub: sub ? sub(g.main) : '', fold: g.versions.length ? { n: g.versions.length, g: g.key, open: isOpen } : null });
    if (isOpen) h += `<div class="vsub">${g.versions.map(v => { ids.push(v.t.id); return rowHtml(v.t, i++, { inLib: false, ver: v.label, num: '', src: src ? src(v.t) : null, sub: sub ? sub(v.t) : '' }); }).join('')}</div>`;
    return g.versions.length ? `<div class="vgrp${isOpen ? ' open' : ''}">${h}</div>` : h;
  }).join('');
  LISTS[host] = ids;
  return `<div class="tl" data-list="${esc(host)}" data-vhost="${esc(host)}">${html}</div>`;
}
const foldIn = host => g => { const o = SR.open[host] || (SR.open[host] = new Set()); if (o.has(g)) o.delete(g); else o.add(g); paintSearch(); };
['sr-songs', 'sr-yt', 'sr-sc'].forEach(h => { VFOLD[h] = foldIn(h); });

function songsSec(k, title, d, limit, all, host, sub = '') {
  if (d === undefined) return sec(k, title, loadingHtml());
  if (d.err) return sec(k, title, errHtml(d.err));
  if (!d.length) return all ? '' : sec(k, title, errHtml('Ничего не нашлось'));
  const groups = VER.group(d);
  return sec(k, title, groupsHtml(groups, { host, limit }), { more: all && groups.length > limit, sub: all ? '' : sub });
}

// По словам: песня + кусочек текста, где нашлись слова
function snipHtml(h) {
  const text = String(h.snippet || ''), rs = [...(h.ranges || [])].sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  for (const [a, b] of rs) { if (a < pos) continue; out += esc(text.slice(pos, a)) + '<b>' + esc(text.slice(a, b)) + '</b>'; pos = b; }
  out += esc(text.slice(pos));
  return out.replace(/\n+/g, ' <i class="sep">/</i> ');
}
function markWords(line, q) {
  const w = wordsOf(q).filter(x => x.length >= 2); let h = esc(line);
  for (const x of w) h = h.replace(new RegExp(`(${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<b>$1</b>');
  return h;
}
function lyrSec(limit, all) {
  const d = SR.data.lyr, title = 'По словам из песни';
  if (d === undefined) return sec('lyr', title, loadingHtml('Ищу песню по словам…'));
  if (d.short) return all ? '' : sec('lyr', title, errHtml('Напишите строчку из песни — хотя бы 2–3 слова'));
  if (d.err && !d.tracks?.length) return all ? '' : sec('lyr', title, errHtml(d.err));
  if (!d.tracks.length) return all ? '' : sec('lyr', title, errHtml('По этим словам песен не нашлось'));
  const list = d.tracks.slice(0, limit), ids = list.map(t => t.id);
  LISTS['sr-lyr'] = ids;
  const body = `<div class="tl lyr-list" data-list="sr-lyr">${list.map((t, i) => { const h = d.hits[t.id]; return `<div class="lyr-hit">${rowHtml(t, i, { inLib: false })}${h && h.snippet ? `<div class="lyr-snip">${snipHtml(h)}</div>` : ''}</div>`; }).join('')}</div>`;
  return sec('lyr', title, body, { more: all && d.tracks.length > limit, sub: d.via === 'youtube' ? 'Точной песни не нашлось — видео с этой фразой на YouTube' : 'Нашлось по тексту песни (Genius)' });
}

function localSec(limit, all) {
  const d = SR.data.local; if (!d) return '';
  const lyr = (d.lyr || []).filter(x => L.tracks[x.id] && !d.tracks.some(t => t.id === x.id));
  const total = d.tracks.length + lyr.length;
  if (!total) return all ? '' : sec('local', 'В библиотеке', d.lyr == null ? loadingHtml() : errHtml('В библиотеке ничего не нашлось'));
  const rows = [...d.tracks.map(t => ({ t })), ...lyr.map(x => ({ t: L.tracks[x.id], line: x.line }))].slice(0, limit);
  LISTS['sr-local'] = rows.map(r => r.t.id);
  const body = `<div class="tl lyr-list" data-list="sr-local">${rows.map((r, i) => r.line ? `<div class="lyr-hit">${rowHtml(r.t, i, { inLib: false })}<div class="lyr-snip">${icon('lyrics')}${markWords(r.line, SR.q)}</div></div>` : rowHtml(r.t, i, { inLib: false })).join('')}</div>`;
  return sec('local', 'В библиотеке', body, { more: all && total > limit, sub: lyr.length ? 'и по сохранённым текстам песен' : '' });
}

// ── Подсказки под полем ──
// Своё — сразу, на первую букву и без сети: недавние запросы, исполнители и треки библиотеки (и с ошибками набора:
// не та раскладка, транслит — src/typo.js). Каталог и подсказки YouTube — через 90 мс после последней буквы
// (main/search.js → lib/suggest.js: ответы помнятся, устаревший запрос отменяется) и дорисовываются, когда придут.
// Серый «хвост» в поле — продолжение запроса: Tab или → принимают. Enter — открыть/играть, Shift+Enter — песню
// следующей в очередь, ▶ в строке — играть. Без интернета — только своё
const SG = { items: [], idx: -1, seq: 0, timer: 0, q: null, base: [], net: null, ghost: '' };
const SG_NET_MS = 90;
const sgEl = () => $('#sugg');
function closeSugg() { SG.idx = -1; SG.items = []; SG.q = null; SG.net = null; const el = sgEl(); if (el) el.hidden = true; paintGhost(''); }
// Совпадение с запросом — жирным (регистр и ё/е не важны)
function markQ(text, q) {
  text = String(text || ''); const ws = wordsOf(q); if (!ws.length) return esc(text);
  const low = nrm(text); if (low.length !== text.length) return esc(text);
  const on = new Uint8Array(text.length);
  for (const w of ws) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) on.fill(1, i, i + w.length);
  let out = '', b = 0;
  for (let i = 0; i < text.length; i++) { if (on[i] !== b) { out += on[i] ? '<b>' : '</b>'; b = on[i]; } out += esc(text[i]); }
  return out + (b ? '</b>' : '');
}
// Исполнители библиотеки: имя → сколько треков и обложка одного из них (пересчёт — когда изменилась библиотека)
const LA = { n: -1, list: [] };
function libArtists() {
  if (LA.n === L.order.length) return LA.list;
  const m = new Map();
  for (const id of L.order) {
    const t = L.tracks[id]; if (!t || !t.artist || t.parent) continue;
    for (const p of VER.splitArtists(t.artist)) {
      const name = String(p.name || '').trim(), k = nrm(name); if (!k) continue;
      const o = m.get(k) || m.set(k, { name, n: 0, thumb: t.thumb || '', fk: TYPO.fuzzyKey(name) }).get(k); o.n++;
    }
  }
  LA.n = L.order.length; LA.list = [...m.values()].sort((a, b) => b.n - a.n);
  return LA.list;
}
// Нечёткий ключ трека («madk1d — …» ≈ «мадкид»): считаем один раз на объект трека
const FK = new WeakMap();
const trackKey = t => { let k = FK.get(t); if (k == null) { k = TYPO.fuzzyKey(`${t.title} ${t.artist}`); FK.set(t, k); } return k; };
// Своё: сразу, без сети
function localSugg(q) {
  const rec = (L.settings.recentSearches || []).filter(x => !q || (nrm(x).includes(nrm(q)) && nrm(x) !== nrm(q))).slice(0, q ? 3 : 8);
  const out = [...(q ? [{ kind: 'search', q }] : []), ...rec.map(r => ({ kind: 'recent', q: r }))];
  if (!q) return out;
  // не та раскладка (sq) и нечёткие ключи исходного и переведённого (fq, fs): «ылкшзещтше» → skriptonit ≈ «Скриптонит»
  const nq = nrm(q), sq = TYPO.swapLayout(q), fq = TYPO.fuzzyKey(q), fs = sq !== q ? TYPO.fuzzyKey(sq) : '';
  const fuzzy = k => (fq.length >= 3 && k.includes(fq)) || (fs.length >= 3 && k.includes(fs));
  const artHit = a => { const n = nrm(a.name); return n.startsWith(nq) || n.includes(' ' + nq) || (sq !== q && n.startsWith(nrm(sq))) || (fq.length >= 3 && a.fk.startsWith(fq)) || (fs.length >= 3 && a.fk.startsWith(fs)); };
  out.push(...libArtists().filter(artHit).slice(0, 2).map(a => ({ kind: 'libartist', a })));
  let tracks = libMatches(q, 4);
  if (!tracks.length && sq !== q) tracks = libMatches(sq, 4);           // «ьфвл1в» → «madk1d»
  if (!tracks.length) {                                                  // «мадкид» ≈ «madk1d»
    for (const id of L.order) { const t = L.tracks[id]; if (t && !t.parent && fuzzy(trackKey(t))) { tracks.push(t); if (tracks.length >= 4) break; } }
  }
  out.push(...tracks.map(t => ({ kind: 'lib', t })));
  return out;
}
// Своё + из сети: запрос, исправленный запрос, недавние, продолжения (YouTube), свои исполнители и треки, каталог
function mergeSugg(base, net, q) {
  if (!net) return base;
  const head = base.filter(x => x.kind === 'search' || x.kind === 'recent'), rest = base.filter(x => !head.includes(x));
  const known = new Set(head.map(x => nrm(x.q)));
  const alt = net.alt && !known.has(nrm(net.alt)) ? [{ kind: 'search', q: net.alt, fix: true }] : [];
  const comp = (net.complete || []).filter(c => !known.has(nrm(c)) && nrm(c) !== nrm(net.alt)).slice(0, 3).map(c => ({ kind: 'complete', q: c }));
  // Одна и та же песня из разных изданий альбома — один раз; то, что уже есть в библиотеке, — не повторяем
  const seen = new Set(base.filter(x => x.t).map(x => VER.versionKey(x.t)));
  const tracks = (net.tracks || []).filter(t => { const k = VER.versionKey(t); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5).map(t => ({ kind: 'track', t }));
  // Известный исполнитель с таким именем — выше песен, остальные (тёзки, малоизвестные) — ниже; свои — не повторяем
  const mine = new Set(rest.filter(x => x.kind === 'libartist').map(x => nrm(x.a.name)));
  const strong = a => a.fans >= 50000 || (a.fans >= 1000 && DZ_norm(a.name) === DZ_norm(net.alt || q));
  const arts = (net.artists || []).filter(a => !mine.has(nrm(a.name))).map(a => ({ kind: 'artist', a }));
  return [head[0], ...alt, ...head.slice(1), ...comp, ...rest, ...arts.filter(x => strong(x.a)), ...tracks, ...arts.filter(x => !strong(x.a)).slice(0, tracks.length ? 2 : 3)].filter(Boolean);
}
const sgKey = x => x && (x.t ? 't:' + x.t.id : x.a ? 'a:' + (x.a.id || nrm(x.a.name)) : x.kind + ':' + nrm(x.q));
function setSugg(items) {
  const keep = sgKey(SG.items[SG.idx]); // выбранная стрелками строка остаётся выбранной, когда дорисовалось из сети
  SG.items = items; SG.idx = keep ? items.findIndex(x => sgKey(x) === keep) : -1;
  drawSugg(); paintGhost(ghostFor(SG.q));
}
function suggest() {
  const inp = $('#linkInput'), q = inp.value.trim();
  if (document.activeElement !== inp || isUrlText(q)) return closeSugg();
  // Набрали дальше — прошлые ответы из сети (по началу этого запроса) остаются, пока не придут новые: без мигания
  if (SG.net && !nrm(q).startsWith(nrm(SG.net.q))) SG.net = null;
  SG.q = q; SG.base = localSugg(q); SG.idx = -1;
  setSugg(mergeSugg(SG.base, SG.net, q));
  clearTimeout(SG.timer);
  if (q.length >= 2 && netOnline) SG.timer = setTimeout(() => suggestNet(q), SG_NET_MS);
}
async function suggestNet(q) {
  const seq = ++SG.seq;
  let r; try { r = await lbx.searchSuggest(q); } catch { return; }
  if (seq !== SG.seq || SG.q !== q || !r || r.aborted) return;
  (r.tracks || []).forEach(remember1);
  SG.net = { q, ...r };
  setSugg(mergeSugg(SG.base, SG.net, q));
}
// «Хвост» в поле: недавний запрос, продолжение из YouTube или имя исполнителя, которые начинаются с набранного
function ghostFor(q) {
  if (!q) return '';
  const nq = nrm(q), starts = s => s && s.length > q.length && nrm(s).startsWith(nq);
  const pool = [...(L.settings.recentSearches || []), ...(SG.net && SG.net.q === q ? SG.net.complete || [] : []), ...libArtists().slice(0, 300).map(a => a.name)];
  return pool.find(starts) || '';
}
function paintGhost(full) {
  const inp = $('#linkInput'), g = $('#lbGhost'); if (!g) return;
  const q = inp.value;
  // хвост — только когда курсор в конце и текст помещается в поле (иначе он съехал бы)
  const ok = full && document.activeElement === inp && inp.selectionStart === q.length && inp.selectionEnd === q.length && inp.scrollWidth <= inp.clientWidth + 1;
  SG.ghost = ok ? q + full.slice(q.length) : '';
  g.hidden = !ok;
  if (ok) { g.firstChild.textContent = q; g.lastChild.textContent = full.slice(q.length); }
}
function drawSugg() {
  const el = sgEl(); if (!el) return;
  if (!SG.items.length) { el.hidden = true; return; }
  const q = SG.q || '';
  const go = i => `<button class="ib sg-go" data-go="${i}" title="Слушать" tabindex="-1">${icon('play')}</button>`;
  const row = (x, i) => {
    const on = i === SG.idx ? ' on' : '';
    if (x.kind === 'search') return `<div class="sg-i${on}" data-i="${i}">${icon('search')}<span class="sg-t">Искать «<b>${esc(x.q)}</b>»</span><small>${x.fix ? 'исправлено' : 'Enter'}</small></div>`;
    if (x.kind === 'recent') return `<div class="sg-i${on}" data-i="${i}">${icon('clock')}<span class="sg-t">${markQ(x.q, q)}</span></div>`;
    if (x.kind === 'complete') return `<div class="sg-i${on}" data-i="${i}">${icon('search')}<span class="sg-t">${markQ(x.q, q)}</span><small>часто ищут</small></div>`;
    if (x.kind === 'libartist') return `<div class="sg-i${on}" data-i="${i}"><i class="sg-pic round" style="background-image:url('${thumb(x.a.thumb)}')"></i><span class="sg-t">${markQ(x.a.name, q)}</span><small>исполнитель · в библиотеке</small></div>`;
    if (x.kind === 'artist') return `<div class="sg-i${on}" data-i="${i}"><i class="sg-pic round" style="background-image:url('${thumb(x.a.picture)}')"></i><span class="sg-t">${markQ(x.a.name, q)}</span><small>исполнитель</small></div>`;
    const t = x.t;
    return `<div class="sg-i${on}" data-i="${i}"><i class="sg-pic" style="background-image:url('${thumb(t.thumb)}')"></i><span class="sg-t">${markQ(t.title, q)}<small>${markQ(t.artist || '', q)}</small></span><small>${x.kind === 'lib' ? 'в библиотеке' : t.duration ? fmt(t.duration) : ''}</small>${go(i)}</div>`;
  };
  el.innerHTML = SG.items.map(row).join('');
  // ровно под полем и его ширины (на «Главной» поле справа от заголовка и уже)
  const f = $('#linkForm'); el.style.left = f.offsetLeft + 'px'; el.style.width = f.offsetWidth + 'px';
  el.hidden = false;
}
// next — Shift+Enter: песню — следующей в очередь (остальное — как Enter)
function pickSugg(i, { next = false } = {}) {
  const x = SG.items[i]; if (!x) return;
  closeSugg();
  if (x.kind === 'search' || x.kind === 'recent' || x.kind === 'complete') return openSearch(x.q);
  if (x.kind === 'artist') { $('#linkInput').blur(); return openArtist({ id: x.a.id, name: x.a.name }); }
  if (x.kind === 'libartist') { $('#linkInput').blur(); return openArtist({ name: x.a.name }); }
  $('#linkInput').blur();
  if (next) return playNext(x.t.id);
  playList([x.t.id], 0);
  toast(`Играет: ${x.t.title}`);
}
function acceptGhost() {
  const inp = $('#linkInput'); if (!SG.ghost) return false;
  inp.value = SG.ghost; inp.setSelectionRange(inp.value.length, inp.value.length); suggest();
  return true;
}
{
  const inp = $('#linkInput');
  inp.setAttribute('placeholder', 'Песня, исполнитель, строчка из песни или ссылка (YouTube, SoundCloud, TikTok, Spotify…)');
  inp.addEventListener('input', suggest);
  inp.addEventListener('focus', () => { SG.q = null; suggest(); });
  inp.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== inp) closeSugg(); }, 120));
  inp.addEventListener('scroll', () => paintGhost(SG.ghost ? SG.ghost : ''));
  // курсор ушёл из конца строки (стрелки, мышь) — хвост прячем
  for (const ev of ['keyup', 'click', 'select']) inp.addEventListener(ev, () => { if (SG.q != null) paintGhost(ghostFor(SG.q)); });
  inp.addEventListener('keydown', e => {
    const n = SG.items.length, open = !sgEl().hidden;
    if ((e.key === 'Tab' && !e.shiftKey || e.key === 'ArrowRight') && SG.ghost && inp.selectionStart === inp.value.length) { e.preventDefault(); acceptGhost(); }
    else if (e.key === 'ArrowDown' && n) { e.preventDefault(); SG.idx = open ? (SG.idx + 1) % n : 0; drawSugg(); }
    else if (e.key === 'ArrowUp' && n && open) { e.preventDefault(); SG.idx = SG.idx <= 0 ? n - 1 : SG.idx - 1; drawSugg(); }
    else if (e.key === 'Enter' && open && SG.idx >= 0) { e.preventDefault(); pickSugg(SG.idx, { next: e.shiftKey }); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); closeSugg(); }
  });
  sgEl().addEventListener('mousedown', e => { const r = e.target.closest('.sg-i'); if (r) { e.preventDefault(); pickSugg(+r.dataset.i, { next: e.shiftKey }); } });
}
