'use strict';
// Страница исполнителя (каталог Deezer): популярные песни, альбомы, синглы и EP, все песни исполнителя — каждая
// один раз, а её версии (speed up, slowed, remix, live, acoustic…) в «папке» под ней с подписью; похожие исполнители;
// «Добавить всё» — в библиотеку и плейлист с именем исполнителя (версии тоже в папках); «Похожие на …» — подборка.
// Открывается по имени из любой строки (ссылка на исполнителя), из поиска, из меню «…» и из плеера.
const lsGet = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { } };
const ART = { key: '', data: null, err: '', all: null, allErr: '', prog: null, topN: 5, mineN: 5, seq: 0,
  stats: null, plays: {}, pcall: 0, pwait: 0, pdone: 0,
  sort: lsGet('lbx.artSort', 'pop'), rev: false, filt: 'all', noVer: false, year: '' };
const ALB = { id: 0, data: null, err: '' };

// ref: { id, name } | { track }
function openArtist(ref) {
  const t = ref.track;
  const id = ref.id || (t && t.dzArtist) || 0;
  const name = ref.name || (t && t.artist) || '';
  if (!id && !name) return;
  navTo({ name: 'artist', id, q: name });
}
// Нажали на одно имя из нескольких («9mice» в «Kai Angel, 9mice») — его страница; whole и pair нужны,
// чтобы дуэт («Rauf & Faik») открылся дуэтом, а «MORGENSHTERN & Элджей» — тем, на кого нажали
function openArtistPart(t, i = 0) {
  const parts = VER.splitArtists(t && t.artist);
  if (parts.length < 2) return openArtist({ track: t });
  const p = parts[Math.max(0, Math.min(+i || 0, parts.length - 1))];
  navTo({ name: 'artist', id: 0, q: p.name, whole: t.artist, pair: p.pair || '' });
}
// Строка исполнителей, где каждое имя — ссылка на свою страницу
const artistLinks = (s, cls = 't-alink') => VER.splitArtists(s).map((p, i) => `<a class="${cls}" data-a="artist" data-ai="${i}" title="Страница исполнителя">${esc(libName(p.name))}</a>${esc(p.sep)}`).join('');
function artistKey(v) { return v.id ? 'id:' + v.id : 'n:' + nrm(v.q); }
async function loadArtist(v) {
  const key = artistKey(v), seq = ++ART.seq;
  Object.assign(ART, { key, data: null, err: '', all: null, allErr: '', prog: null, topN: 5, mineN: 5, stats: null, plays: {}, pwait: 0, pdone: 0, filt: 'all', noVer: false, year: '', rev: false });
  SR.open['art-all'] = new Set();
  try {
    const d = await lbx.artist(v.id ? { id: v.id } : { name: v.q, hint: artistHint(v.q), ...(v.whole ? { part: true, whole: v.whole, pair: v.pair || '' } : {}) });
    if (seq !== ART.seq) return;
    // в «Популярных» одно название — один раз (записи разной длины с разных альбомов); «Song (Live)» — отдельно
    const seenTop = new Set();
    d.top = d.top.filter(t => { const k = `${nrmA(t.artist)}|${String(t.title || '').toLowerCase().replace(/ё/g, 'е').trim()}`; return !seenTop.has(k) && seenTop.add(k); });
    d.top.forEach(remember1); (d.more || []).forEach(remember1);
    ART.data = d;
    // нашли по имени — дальше по номеру. Именно в этом экране (v): пока ждали ответ, могли уйти на плейлист, и раньше номер
    // исполнителя записывался в чужой экран (view.id) — тот переставал находиться и откатывался на «Библиотеку»
    if (!v.id) v.id = d.artist.id;
    ART.key = artistKey(v);
  } catch (e) { if (seq === ART.seq) ART.err = errText(e); }
  if (view.name === 'artist' && seq === ART.seq) render();
  if (!ART.data) return;
  loadStats(seq); loadPlays(seq);
  if (!ART.data.artist.web) loadAll(seq); // «Все песни» собираются только из каталога
}
// Песни из библиотеки этого исполнителя (имя без регистра, ударений и знаков; «A, B feat. C» — каждый)
const nrmA = s => String(s || '').toLowerCase().replace(/ё/g, 'е').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s*-\s*topic$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
const artistParts = s => String(s || '').split(/\s*(?:,|&|;|\/|\s[xх×]\s|\sfeat\.?\s|\sft\.?\s|\swith\s)\s*/i).map(x => x.trim()).filter(Boolean);
function libByArtist(...names) {
  const want = new Set(names.map(nrmA).filter(Boolean));
  return want.size ? L.order.filter(id => { const t = L.tracks[id]; return t && !t.parent && (want.has(nrmA(t.artist)) || artistParts(t.artist).some(p => want.has(nrmA(p)))); }) : [];
}
// Как он подписан в библиотеке человека («MORGENSHTERN», а каталог пишет «Morgenshtern») — так и показываем
// (и в строках песен: каталог пишет «villian», в библиотеке — «VILLIAN»). Карта «имя → самое частое написание»
// пересобирается, когда меняется число треков
let spellAt = -1, spell = new Map();
function libName(name) {
  if (spellAt !== L.order.length) {
    spellAt = L.order.length;
    const cnt = new Map();
    for (const id of L.order) {
      const t = L.tracks[id]; if (!t || !t.artist) continue;
      for (const p of artistParts(t.artist)) { const k = nrmA(p); if (!k) continue; const m = cnt.get(k) || cnt.set(k, new Map()).get(k); m.set(p, (m.get(p) || 0) + 1); }
    }
    spell = new Map([...cnt].map(([k, m]) => [k, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
  }
  return spell.get(nrmA(name)) || name;
}
// Подсказка для artist:get по имени: его песни в библиотеке (сверить, что в каталоге он, а не тёзка), страницы
// SoundCloud, откуда они (там его треки, если в каталоге нет), и как подписан целиком («Rauf & Faik»)
function artistHint(name) {
  const ts = libByArtist(name).map(id => L.tracks[id]);
  const cnt = {};
  for (const t of ts) { const m = String(t.url || '').match(/^https:\/\/soundcloud\.com\/([^/?#]+)\/[^/?#]/); if (m && !/^(discover|search|you|stations|charts|tags|sets)$/.test(m[1])) cnt[m[1]] = (cnt[m[1]] || 0) + 1; }
  return {
    titles: [...new Set(ts.map(t => t.title).filter(Boolean))].slice(0, 15),
    sc: Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([u]) => 'https://soundcloud.com/' + u),
    yt: [...new Set(ts.map(t => (String(t.url || '').match(/youtube\.com\/watch\?v=([\w-]{11})/) || [])[1]).filter(Boolean))].slice(0, 8),
    full: [...new Set(ts.map(t => t.artist).filter(a => a && nrmA(a) !== nrmA(name) && /\s(&|and|и)\s/i.test(a)))].slice(0, 2),
  };
}
// Откуда собран профиль не из каталога
const webSrc = a => a.youtube && a.soundcloud ? 'Профиль с YouTube и SoundCloud' : a.soundcloud ? 'Профиль с SoundCloud' : a.youtube ? 'Профиль с YouTube' : 'Песни с YouTube и SoundCloud';

async function loadAll(seq = ART.seq) {
  if (!ART.data || ART.all) return;
  ART.allErr = ''; ART.prog = { done: 0, total: 0 };
  try {
    const r = await lbx.artistAll(ART.data.artist.id);
    if (seq !== ART.seq) return;
    r.tracks.forEach(remember1);
    // дата выхода каждой песни: у главной в папке — самая ранняя из всех изданий
    ART.dates = new Map(r.tracks.map(t => [t.id, t.date || '']));
    r.groups.forEach(g => ART.dates.set(g.main, g.date || ''));
    ART.all = r;
  } catch (e) { if (seq === ART.seq) ART.allErr = errText(e); }
  ART.prog = null;
  if (view.name === 'artist' && seq === ART.seq) { paintArtAll(); if (ART.all) loadPlays(seq); }
}
lbx.on('artist:progress', p => {
  if (!ART.data || ART.data.artist.id !== p.id || !ART.prog) return;
  ART.prog = p;
  const el = $('#artProg'); if (el) { el.querySelector('i').style.width = (p.done / Math.max(1, p.total) * 100) + '%'; el.querySelector('span').textContent = `Собираю песни: ${p.done} из ${p.total} альбомов`; }
});

// ── Цифры: подписчики на площадках, слушатели за месяц (lib/artstats.js) ──
async function loadStats(seq) {
  const a = ART.data.artist, hint = artistHint(view.q || a.name);
  const titles = [...new Set([...ART.data.top.slice(0, 8).map(t => t.title), ...hint.titles])].slice(0, 12);
  try {
    const st = await lbx.artistStats({ name: a.name, dz: a.web ? null : { id: a.id, fans: a.fans }, titles, yt: a.youtube || '', sc: [a.soundcloud, ...hint.sc].filter(Boolean) });
    if (seq === ART.seq) ART.stats = st;
  } catch { if (seq === ART.seq) ART.stats = { sources: [], total: 0, monthly: 0, failed: true }; }
  if (seq !== ART.seq || view.name !== 'artist') return;
  const s = $('#artStats'); if (s) s.innerHTML = statsHtml();
  const pl = $('#artPlat'); if (pl) pl.innerHTML = platHtml();
  // своей картинки в каталоге нет — берём с Яндекса
  const h = $('#artHero');
  if (h && ART.stats.pic && (h.classList.contains('nopic') || yaPicFirst(a))) { h.classList.remove('nopic'); h.querySelector('.ah-img').style.backgroundImage = `url('${thumb(ART.stats.pic)}')`; }
}
// 1 234 → «1,2 тыс.», 246 702 228 → «247 млн»
const numShort = n => {
  const f = x => String(x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).replace('.', ',');
  return n >= 1e9 ? `${f(n / 1e9)} млрд` : n >= 1e6 ? `${f(n / 1e6)} млн` : n >= 1e3 ? `${f(n / 1e3)} тыс.` : String(Math.round(n || 0));
};
const numFull = n => Math.round(n || 0).toLocaleString('ru-RU');
const countWord = (n, one, two, five) => n >= 1000 ? `${numShort(n)} ${five}` : plural(n, one, two, five);
function statsHtml() {
  const d = ART.data, a = d.artist, st = ART.stats, mine = libByArtist(a.name, view.q).length;
  const rel = d.albums.length ? plural(d.albums.length, 'релиз', 'релиза', 'релизов') : '';
  const small = [rel, mine ? `в библиотеке ${mine}` : '', a.web ? webSrc(a) : ''].filter(Boolean).join(' · ');
  if (!st) {
    const fans = a.fans && (!a.web || a.fans >= 1000) ? (a.fansKind === 'youtube' ? `${countWord(a.fans, 'подписчик', 'подписчика', 'подписчиков')} на YouTube` : fansText(a.fans)) : '';
    return `<div class="ah-big">${fans ? `<span>${fans}</span>` : ''}<span class="ah-wait">собираю цифры с площадок…</span></div>${small ? `<div class="ah-small">${small}</div>` : ''}`;
  }
  const tip = st.sources.filter(x => x.n).map(x => `${x.label}: ${numFull(x.n)} ${x.what}`).join('\n');
  const big = [
    st.total ? `<span title="${esc(tip + '\nОдни и те же люди бывают подписаны на нескольких площадках')}"><b>${numShort(st.total)}</b> ${st.total >= 1000 ? 'подписчиков' : plural(st.total, 'подписчик', 'подписчика', 'подписчиков').replace(/^\d+\s/, '')} на всех площадках</span>` : '',
    st.monthly ? `<span title="Яндекс Музыка: ${numFull(st.monthly)} слушателей за последний месяц"><b>${numShort(st.monthly)}</b> слушателей за месяц${st.delta > 0 ? ` <i class="up">↑ ${numShort(st.delta)}</i>` : st.delta < 0 ? ` <i class="down">↓ ${numShort(-st.delta)}</i>` : ''}</span>` : '',
  ].filter(Boolean);
  if (!big.length && a.fans) big.push(`<span>${fansText(a.fans)}</span>`);
  return `${big.length ? `<div class="ah-big">${big.join('')}</div>` : ''}${small ? `<div class="ah-small">${small}</div>` : ''}`;
}
function platHtml() {
  const st = ART.stats;
  if (!st) return '<span class="pf sk"></span><span class="pf sk"></span><span class="pf sk"></span>';
  return st.sources.filter(x => x.url).map(x => `<a class="pf pf-${x.k}" href="${esc(x.url)}" target="_blank" title="${esc(x.label)}${x.n ? `: ${numFull(x.n)} ${x.what}` : ' — открыть'}"><i></i>${esc(x.label)}${x.n ? `<b>${numShort(x.n)}</b>` : ''}</a>`).join('');
}

// ── Прослушивания песен: всего на YouTube и примерно за месяц ──
function trackDate(t) {
  if (!ART.all) return '';
  const g = ART.all.groups.find(g => g.main === t.id || g.versions.some(v => v.id === t.id)) || ART.all.groups.find(g => VER.songKey(T(g.main) || {}) === VER.songKey(t));
  return g ? g.date : '';
}
function loadPlays(seq) {
  const a = ART.data.artist;
  const top = ART.data.top.slice(0, 50), all = ART.all ? ART.all.groups.map(g => T(g.main)).filter(Boolean) : [];
  const seen = new Set(), list = [];
  for (const t of [...top.slice(0, 10), ...all, ...top.slice(10)]) {
    if (!t || seen.has(t.id)) continue;
    const date = trackDate(t), had = ART.plays[t.id];
    if (had === null || (had && (had.monthly || !date))) continue; // уже есть (или узнали дату выхода — пересчитать «в месяц»)
    seen.add(t.id);
    list.push({ k: t.id, artist: t.artist || a.name, title: t.title, duration: t.duration || 0, date });
  }
  if (!list.length) return;
  const call = ++ART.pcall;
  ART.pwait = list.length; ART.pdone = 0;
  paintPlaysNote();
  lbx.artistPlays(list).then(r => {
    if (seq !== ART.seq || call !== ART.pcall) return;
    for (const [k, v] of Object.entries(r)) if (v || !(k in ART.plays)) ART.plays[k] = v;
    ART.pwait = 0; paintPlaysAll();
  }).catch(() => { if (call === ART.pcall) { ART.pwait = 0; paintPlaysAll(); } });
}
let resortT = 0;
lbx.on('artist:plays', p => {
  if (!ART.data) return;
  const { k, ...v } = p;
  ART.plays[k] = v; ART.pdone++;
  document.querySelectorAll(`.plays[data-pk="${CSS.escape(k)}"]`).forEach(el => { el.innerHTML = playsInner(v); el.title = playsTip(v); });
  paintPlaysNote();
  // список отсортирован по прослушиваниям — пересобираем по ходу, но не чаще раза в 1,5 с
  // (порядок не поменялся — не перерисовываем: цифры в строках уже обновлены выше)
  if (/^(plays|month)$/.test(ART.sort) && !resortT) resortT = setTimeout(() => { resortT = 0; if (ART.all && artOrder() !== ART.order) paintArtAll(); }, 1500);
});
function playsInner(v) {
  if (v === undefined) return ART.pwait ? '<i class="pl-wait"></i>' : '';
  if (!v) return '';
  return `<b>${numShort(v.views)}</b>${v.monthly ? `<small>${v.est ? '~' : '≈'}${numShort(v.monthly)}/мес</small>` : ''}`;
}
const playsTip = v => !v ? '' : `${numFull(v.views)} просмотров на YouTube${v.monthly ? `\n${v.est ? 'в среднем' : 'за последний месяц'} ≈ ${numFull(v.monthly)} в месяц${v.est ? ' (точнее — после следующего замера, через несколько дней)' : ''}` : ''}`;
const playsCell = t => `<span class="plays" data-pk="${esc(t.id)}" title="${esc(playsTip(ART.plays[t.id]))}">${playsInner(ART.plays[t.id])}</span>`;
function paintPlaysAll() { for (const [k, v] of Object.entries(ART.plays)) document.querySelectorAll(`.plays[data-pk="${CSS.escape(k)}"]`).forEach(el => { el.innerHTML = playsInner(v); el.title = playsTip(v); }); document.querySelectorAll('.plays .pl-wait').forEach(el => el.remove()); paintPlaysNote(); if (/^(plays|month)$/.test(ART.sort)) paintArtAll(); }
function paintPlaysNote() { const el = $('#artPlNote'); if (el) el.textContent = ART.pwait ? `прослушивания: ${Math.min(ART.pdone, ART.pwait)} из ${ART.pwait}…` : ''; }

// Подпись у строки: версия («Speed Up») и «совм.» — песня другого исполнителя, где он участвует
// «совм.» — он не главный (не первый): «villian, madk1d» на странице madk1d; дуэт «Rauf & Faik» на своей странице — нет
function isCollab(t, name) {
  const all = nrmA(t.artist), w = nrmA(name);
  if (!all || !w || all === w || all.startsWith(w)) return false;
  return nrmA(artistParts(t.artist)[0] || '') !== w;
}
const rowLabel = (t, name) => [VER.parse(t.title).label, t.artist && isCollab(t, name) ? 'совм.' : ''].filter(Boolean).join(' · ');
// у малоизвестных в Deezer вместо фото часто заглушка (серый человечек с обычным адресом) — фото с Яндекса лучше
const yaPicFirst = a => !!(ART.stats && ART.stats.pic) && (a.web || (a.fans || 0) < 2000 || !pfx(a));
const pfx = a => /\/images\/artist\/\//.test(a.picture || '') || a.noPicture ? '' : a.picture || ''; // у Deezer без фото — серый человечек

function renderArtist(v) {
  if (artistKey(view) !== ART.key && !(ART.data && view.id === ART.data.artist.id)) { v.innerHTML = artistSkeleton(); loadArtist(view); return; }
  if (ART.err) {
    // не открылось (нет связи, нигде не нашёлся) — но его песни из библиотеки показать можно
    const mine = libByArtist(view.q);
    LISTS['art-mine'] = mine;
    v.innerHTML = `<div class="srch"><div class="v-head">${backBtn()}<div class="grow"><h1>${esc(view.q || 'Исполнитель')}</h1>${mine.length ? `<div class="sub">в библиотеке ${mine.length} · ${esc(ART.err)}</div>` : ''}</div></div>
      ${mine.length ? `<div class="btns art-err-btns"><button class="btn primary" data-a="artplay">${icon('play')}Слушать</button><button class="btn" data-a="artretry">Ещё раз</button></div>
      <section class="hs"><div class="hs-head"><div class="grow"><h2>В вашей библиотеке<span class="cnt">${mine.length}</span></h2></div></div><div class="tl" data-list="art-mine">${mine.map((id, i) => rowHtml(L.tracks[id], i)).join('')}</div></section>`
      : `<div class="empty"><h2>Не получилось открыть</h2>${esc(ART.err)}<br><br><button class="btn" data-a="artretry">Ещё раз</button></div>`}</div>`;
    return;
  }
  if (!ART.data) { v.innerHTML = artistSkeleton(); return; }
  const { artist: a, top, albums, related } = ART.data, more = ART.data.more || [];
  const name = libName(a.name);
  const mine = libByArtist(a.name, view.q);
  LISTS['art-mine'] = mine.slice(0, ART.mineN); LISTS['art-more'] = more.map(t => t.id);
  const kinds = { album: albums.filter(x => x.type === 'album'), single: albums.filter(x => x.type === 'single' || x.type === 'ep'), compile: albums.filter(x => x.type === 'compile') };
  // своя картинка: каталог → Яндекс → обложка его песни в библиотеке → буква
  const pic = (yaPicFirst(a) && ART.stats.pic) || pfx(a) || (ART.stats && ART.stats.pic) || (mine[0] && L.tracks[mine[0]].thumb) || '';
  const yt43 = /i\.ytimg\.com\/vi\/[\w-]{11}\/(hq|sd)?default\.jpg/.test(pic);
  // у исполнителя не из каталога все его песни — в одном списке с сортировкой
  const topSec = a.web ? artSongsSec(name) : topSecHtml(top, name);
  v.innerHTML = `<div class="art">
    <div class="ah${pic ? '' : ' nopic'}" id="artHero">
      <div class="ah-img${yt43 ? ' yt43' : ''}" style="background-image:url('${thumb(pic)}')"></div>
      <div class="ah-letter">${esc((name || '?').trim().charAt(0).toUpperCase())}</div>
      <div class="ah-top">${backBtn()}</div>
      <div class="ah-in"><div class="ah-kind">Исполнитель</div><h1>${esc(name)}</h1><div class="ah-stats" id="artStats">${statsHtml()}</div></div>
    </div>
    <div class="ah-bar">
      <button class="hplay" data-a="artplay" title="Слушать">${icon('play')}</button>
      <button class="rbtn" data-a="artshuffle" title="Вперемешку">${icon('shuffle')}</button>
      ${a.web || !a.id ? '' : followBtnHtml(a.id)}
      ${a.web ? '' : `<button class="btn" data-a="artmix" title="Подборка из похожих исполнителей">${icon('wave')}Похожие</button>`}
      <button class="rbtn" data-a="artmenu" title="Ещё">${icon('more')}</button>
      <div class="grow"></div>
      <div class="plat" id="artPlat">${platHtml()}</div>
    </div>
    ${topSec}
    ${mine.length ? `<section class="hs"><div class="hs-head"><div class="grow"><h2>В вашей библиотеке<span class="cnt">${mine.length}</span></h2></div></div>
      <div class="tl" data-list="art-mine">${mine.slice(0, ART.mineN).map((id, i) => rowHtml(L.tracks[id], i)).join('')}</div>
      ${mine.length > 5 ? `<button class="showmore" data-a="artmine">${ART.mineN > 5 ? 'Свернуть' : `Все ${mine.length}`}</button>` : ''}</section>` : ''}
    ${albumSec('Альбомы', kinds.album)}${albumSec('Синглы и EP', kinds.single)}
    ${a.web ? '' : `<section class="hs" id="artAll">${artAllHtml()}</section>`}
    ${more.length ? `<section class="hs"><div class="hs-head"><div class="grow"><h2>Ещё с YouTube</h2><small>совместные, каверы</small></div></div>
      <div class="tl" data-list="art-more">${more.slice(0, 8).map((t, i) => rowHtml(t, i, { inLib: false })).join('')}</div></section>` : ''}
    ${albumSec('Сборники', kinds.compile)}
    ${related.length ? `<section class="hs"><div class="hs-head"><div class="grow"><h2>Похожие исполнители</h2></div></div>${artistCards(related)}</section>` : ''}
    ${a.web ? '<div class="sub" style="margin:8px 0 24px">Этого исполнителя нет в музыкальном каталоге — песни собраны с YouTube и SoundCloud.</div>' : ''}
  </div>`;
  highlightNow();
}
function topSecHtml(top, name) {
  const list = top.slice(0, ART.topN);
  LISTS['art-top'] = list.map(t => t.id);
  if (!list.length) return '';
  const btn = top.length > ART.topN ? `<button class="showmore" data-a="arttopmore">${ART.topN < 10 ? 'Ещё' : `Все ${Math.min(50, top.length)}`}</button>` : ART.topN > 5 ? '<button class="showmore" data-a="arttopless">Свернуть</button>' : '';
  return `<section class="hs"><div class="hs-head"><div class="grow"><h2>Популярные</h2></div><small class="pl-note" id="artPlNote"></small></div>
    <div class="tl art-tl" data-list="art-top">${list.map((t, i) => rowHtml(t, i, { inLib: false, ver: rowLabel(t, name), src: playsCell(t) })).join('')}</div>${btn}</section>`;
}
// Исполнитель не из каталога: все его песни одним списком, с сортировкой
function artSongsSec(name) {
  const ids = sortTracks(ART.data.top.slice()).map(t => t.id);
  LISTS['art-top'] = ids;
  if (!ids.length) return '';
  return `<section class="hs" id="artSongs"><div class="hs-head"><div class="grow"><h2>Песни<span class="cnt">${ids.length}</span></h2><small class="pl-note" id="artPlNote"></small></div>${sortHtml(WEB_SORTS)}</div>
    <div class="tl art-tl" data-list="art-top">${ids.map((id, i) => { const t = T(id); return rowHtml(t, i, { inLib: false, ver: rowLabel(t, name), src: playsCell(t) }); }).join('')}</div></section>`;
}
// Пока каталог отвечает — уже можно слушать: его песни из библиотеки показываются сразу (раньше — только заглушка)
function artistSkeleton() {
  const mine = view.q ? libByArtist(view.q) : [];
  LISTS['art-mine'] = mine.slice(0, 5);
  const local = mine.length ? `<div class="ah-bar"><button class="hplay" data-a="artplay" title="Слушать">${icon('play')}</button><div class="grow"></div></div>
    <section class="hs"><div class="hs-head"><div class="grow"><h2>В вашей библиотеке<span class="cnt">${mine.length}</span></h2></div></div><div class="tl" data-list="art-mine">${mine.slice(0, 5).map((id, i) => rowHtml(L.tracks[id], i)).join('')}</div></section>` : '';
  return `<div class="art"><div class="ah nopic sk-hero"><div class="ah-img"></div><div class="ah-letter">${esc((view.q || '?').trim().charAt(0).toUpperCase())}</div><div class="ah-top">${backBtn()}</div><div class="ah-in"><div class="ah-kind">Исполнитель</div><h1>${esc(libName(view.q || '…'))}</h1><div class="ah-stats"><div class="ah-small">Загружаю…</div></div></div></div>${local}${skeleton()}</div>`;
}
const emptyCover = u => !u || /\/images\/cover\/\//.test(u);
function albumSec(title, list) {
  if (!list.length) return '';
  return `<section class="hs"><div class="hs-head"><div class="grow"><h2>${title}<span class="cnt">${list.length}</span></h2></div></div>
    <div class="cards">${list.map(al => `<div class="card alcard" data-a="openalbum" data-alb="${esc(al.id)}" title="${esc(al.title)}">${emptyCover(al.cover) ? `<div class="c-cover c-none">${esc(String(al.title || '?').trim().charAt(0).toUpperCase())}</div>` : `<div class="c-cover" style="background-image:url('${thumb(al.cover)}')"></div>`}
      <div class="c-title">${esc(al.title)}</div><div class="c-artist">${esc(al.year)}${al.type === 'single' ? ' · сингл' : al.type === 'ep' ? ' · EP' : ''}</div></div>`).join('')}</div></section>`;
}

// ── «Все песни»: каждая песня — один раз, версии в папке; сортировки и фильтры ──
const ALL_SORTS = [['pop', 'Популярные'], ['plays', 'По прослушиваниям'], ['month', 'Слушают в этом месяце'], ['new', 'Сначала новые'], ['old', 'Сначала старые'], ['album', 'По альбомам'], ['az', 'По названию'], ['dur', 'По длительности']];
const WEB_SORTS = [['pop', 'Как на площадках'], ['plays', 'По прослушиваниям'], ['month', 'Слушают в этом месяце'], ['az', 'По названию'], ['dur', 'По длительности']];
const sortHtml = sorts => `<div class="art-sort"><select id="artSort" title="Порядок">${sorts.map(([k, n]) => `<option value="${k}"${ART.sort === k ? ' selected' : ''}>${n}</option>`).join('')}</select><button class="rbtn sm${ART.rev ? ' on' : ''}" data-a="artrev" title="Обратный порядок">${icon('sort')}</button></div>`;
const ARTF = [['all', 'Все'], ['album', 'Из альбомов'], ['single', 'Синглы и EP'], ['feat', 'Совместные'], ['lib', 'В библиотеке'], ['nolib', 'Нет в библиотеке']];
const pv = id => ART.plays[id] || null;
function cmpBy(k) {
  const num = f => (a, b) => (f(b) ?? -1) - (f(a) ?? -1);
  return {
    plays: num(x => pv(x.id)?.views), month: num(x => pv(x.id)?.monthly), dur: num(x => x.duration || 0),
    new: (a, b) => String(b.date || '').localeCompare(String(a.date || '')), old: (a, b) => (a.date ? 0 : 1) - (b.date ? 0 : 1) || String(a.date || '').localeCompare(String(b.date || '')),
    az: (a, b) => String(a.base || a.title || '').localeCompare(String(b.base || b.title || ''), 'ru'), pop: (a, b) => (b.rank || 0) - (a.rank || 0),
  }[k];
}
function sortTracks(list) {
  const c = ART.sort === 'pop' && ART.data.artist.web ? null : cmpBy(ART.sort);
  if (c) list.sort(c);
  return ART.rev ? list.reverse() : list;
}
function artAllHtml() {
  const head = (sub, tools = '') => `<div class="hs-head"><div class="grow"><h2>Все песни</h2><small>${sub}</small> <small class="pl-note" id="artPlNote"></small></div>${tools}</div>`;
  if (ART.allErr) return head('') + `<div class="sr-err">${esc(ART.allErr)} <button class="btn" data-a="artallretry">Ещё раз</button></div>`;
  if (!ART.all) { const p = ART.prog || { done: 0, total: 0 }; return head('собираю со всех альбомов и синглов…') + `<div class="art-prog" id="artProg"><span>${p.total ? `Собираю песни: ${p.done} из ${p.total} альбомов` : 'Собираю песни…'}</span><b><i style="width:${p.total ? p.done / p.total * 100 : 3}%"></i></b></div>`; }
  const all = ART.all.groups, g = sortedGroups();
  const nV = g.reduce((s, x) => s + x.versions.length, 0);
  const counts = Object.fromEntries(ARTF.map(([k]) => [k, all.filter(x => passF(x, k)).length]));
  const years = [...new Set(all.map(x => x.year).filter(Boolean))].sort().reverse();
  const tools = `<div class="art-tools">
    <div class="chips">${ARTF.filter(([k]) => k === 'all' || (counts[k] && counts[k] < all.length)).map(([k, n]) => `<button class="chip${ART.filt === k ? ' on' : ''}" data-a="artfilt" data-v="${k}">${n}${k === 'all' ? '' : `<small>${counts[k]}</small>`}</button>`).join('')}</div>
    <div class="grow"></div>
    ${years.length > 1 ? `<select id="artYear" title="Год выхода"><option value="">Все годы</option>${years.map(y => `<option${ART.year === y ? ' selected' : ''}>${y}</option>`).join('')}</select>` : ''}
    ${nV ? `<label class="chk" title="Speed up, slowed, remix и т. п. — не показывать"><input type="checkbox" id="artNoVer"${ART.noVer ? ' checked' : ''}>Без версий</label>` : ''}
    ${sortHtml(ALL_SORTS)}</div>`;
  const groups = g.map(x => ({ key: x.main, main: T(x.main), mainLabel: [x.label, x.collab ? 'совм.' : ''].filter(Boolean).join(' · '), versions: ART.noVer ? [] : x.versions.map(v => ({ t: T(v.id), label: v.label })).filter(v => v.t) })).filter(x => x.main);
  const sub = `${plural(g.length, 'песня', 'песни', 'песен')}${g.length < all.length ? ` из ${all.length}` : ''}${nV && !ART.noVer ? ` · ${plural(nV, 'версия', 'версии', 'версий')} в папках под песнями` : ''}`;
  return head(sub, '') + tools + (groups.length ? groupsHtml(groups, { host: 'art-all', src: t => playsCell(t), sub: /^(new|old)$/.test(ART.sort) ? t => dateRu(ART.dates && ART.dates.get(t.id)) : null }) : '<div class="sr-err">Таких песен нет — выберите другой фильтр</div>');
}
// «2026-07-24» → «24 июл. 2026»
const DATE_RU = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }), dateRuCache = new Map();
function dateRu(d) {
  if (dateRuCache.has(d)) return dateRuCache.get(d);
  const s = dateRu0(d);
  if (dateRuCache.size > 5000) dateRuCache.clear();
  dateRuCache.set(d, s);
  return s;
}
function dateRu0(d) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || '');
  if (!m || m[1] === '0000') return '';
  return DATE_RU.format(new Date(+m[1], +m[2] - 1, +m[3])).replace(/\s*г\.?$/, '');
}
let libIdxCache = null;
function passF(x, k) {
  const t = T(x.main); if (!t) return false;
  if (k === 'album') return x.kind === 'album' || x.kind === 'compile';
  if (k === 'single') return x.kind === 'single' || x.kind === 'ep';
  if (k === 'feat') return x.collab || /\s(feat|ft)\.?\s|при уч|\(with\s|\s[xх×]\s/i.test(t.title || '') || artistParts(t.artist).length > 1;
  if (k === 'lib' || k === 'nolib') {
    // указатель библиотеки — один на всю перерисовку (сбрасывается после неё; раньше — таймер на каждую песню)
    if (!libIdxCache) { libIdxCache = libIndex(); setTimeout(() => { libIdxCache = null; }); }
    const idx = libIdxCache;
    const has = [x.main, ...x.versions.map(v => v.id)].some(id => { const tt = T(id); return tt && (L.tracks[id] || idx.ver.has(VER.versionKey(tt))); });
    return k === 'lib' ? has : !has;
  }
  return true;
}
function sortedGroups() {
  let g = ART.all.groups.filter(x => passF(x, ART.filt) && (!ART.year || x.year === ART.year));
  const c = ART.sort === 'album' ? null : cmpBy(ART.sort);
  if (c) {
    // сравниваем по главной песне папки (прослушивания, длина — её), остальное — по папке
    const wrap = x => ({ ...x, id: x.main, title: x.base, duration: (T(x.main) || {}).duration || 0 });
    g = g.map(wrap).sort(c);
  } // «По альбомам» — как пришло: альбомы от старых к новым, потом синглы
  return ART.rev ? g.reverse() : g;
}
const artOrder = () => sortedGroups().map(x => x.main).join(',');
function paintArtAll() {
  if (ART.all) ART.order = artOrder();
  const el = $('#artAll');
  if (el) { el.innerHTML = artAllHtml(); }
  const s = $('#artSongs');
  if (s && ART.data && ART.data.artist.web) s.outerHTML = artSongsSec(libName(ART.data.artist.name));
  highlightNow(); paintPlaysNote();
}
VFOLD['art-all'] = g => { const o = SR.open['art-all'] || (SR.open['art-all'] = new Set()); if (o.has(g)) o.delete(g); else o.add(g); paintArtAll(); };
document.addEventListener('change', e => {
  if (view.name !== 'artist') return;
  if (e.target.id === 'artSort') { ART.sort = e.target.value; ART.rev = false; lsSet('lbx.artSort', ART.sort); paintArtAll(); }
  else if (e.target.id === 'artYear') { ART.year = e.target.value; paintArtAll(); }
  else if (e.target.id === 'artNoVer') { ART.noVer = e.target.checked; paintArtAll(); }
});

ACT.openartist = b => openArtist({ id: +b.dataset.aid || 0, name: b.dataset.an || '' });
ACT.artretry = () => { ART.key = ''; render(); };
ACT.artallretry = () => { ART.all = null; loadAll(); paintArtAll(); };
ACT.arttopmore = () => { ART.topN = ART.topN < 10 ? 10 : 50; render(); loadPlays(ART.seq); };
ACT.arttopless = () => { ART.topN = 5; render(); };
ACT.artmine = () => { ART.mineN = ART.mineN > 5 ? 5 : 1e9; render(); };
ACT.artfilt = b => { ART.filt = b.dataset.v; paintArtAll(); };
ACT.artrev = () => { ART.rev = !ART.rev; paintArtAll(); };
ACT.artmenu = (b, e) => {
  const a = ART.data && ART.data.artist; if (!a) return;
  const m = $('#menu'), links = ((ART.stats && ART.stats.sources) || []).filter(x => x.url);
  m.innerHTML = `${a.web ? '' : `<div class="mi" data-m="addall">${icon('plus')}Добавить всё в библиотеку</div><div class="mi" data-m="mix">${icon('wave')}Похожие на ${esc(a.name)}</div>`}
    <div class="mi" data-m="search">${icon('search')}Найти в поиске</div>
    ${links.length ? '<div class="sep"></div>' + links.map((x, i) => `<div class="mi" data-m="open" data-i="${i}">${icon('link')}<span class="mi-t">${esc(x.label)}</span>${x.n ? `<small>${numShort(x.n)}</small>` : ''}</div>`).join('') : ''}`;
  m.hidden = false; m.style.transform = ''; menuStamp = performance.now();
  const r = b.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.min(r.left, innerWidth - w - 8) + 'px';
  m.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + 'px';
  m.classList.remove('flip');
  m.onclick = ev => {
    const it = ev.target.closest('[data-m]'); if (!it) return;
    closeMenuSilently();
    const k = it.dataset.m;
    if (k === 'addall') ACT.artaddall();
    else if (k === 'mix') ACT.artmix();
    else if (k === 'search') { $('#linkInput').value = a.name; $('#linkForm').requestSubmit(); }
    else if (k === 'open') window.open(links[+it.dataset.i].url);
  };
};
const artIds = () => ART.data && ART.data.top.length ? ART.data.top.map(t => t.id) : libByArtist(ART.data ? ART.data.artist.name : '', view.q);
ACT.artplay = () => { const ids = artIds(); if (ids.length) playList(ids, 0); };
ACT.artshuffle = () => {
  const ids = ART.all ? ART.all.groups.map(g => g.main) : artIds();
  if (!ids.length) return;
  setShuffle(true); playList(ids, Math.random() * ids.length | 0);
};
// «Слушать» прямо из поиска — без открытия страницы
ACT.artplayref = async (b, e) => {
  e.stopPropagation();
  try { const d = await lbx.artist({ id: +b.dataset.aid }); d.top.forEach(remember1); if (d.top.length) playList(d.top.map(t => t.id), 0); }
  catch (er) { toast(errText(er), 'error'); }
};
ACT.artmix = async () => {
  const a = ART.data.artist;
  toast(`Собираю «Похожие на ${a.name}»…`);
  try {
    const res = await lbx.artistMix(a.id);
    res.tracks.forEach(remember1);
    preview = { res: { ...res, kind: 'similar' } }; renderPreview(); $('#main').scrollTop = 0;
  } catch (e) { toast(errText(e), 'error'); }
};

// Песни библиотеки по «исполнитель + название (+ версия)» — чтобы не добавлять второй раз то, что уже есть
function libIndex() {
  const song = new Map(), ver = new Map();
  for (const id of L.order) {
    const t = L.tracks[id]; if (!t || t.parent) continue;
    const k = VER.versionKey(t);
    if (!ver.has(k)) ver.set(k, id);
    if (!VER.parse(t.title).label && !song.has(VER.songKey(t))) song.set(VER.songKey(t), id);
  }
  return { song, ver };
}
ACT.artaddall = async () => {
  const a = ART.data.artist;
  if (!ART.all) {
    toast('Собираю все песни исполнителя…');
    await loadAll(); if (!ART.all) return toast(ART.allErr || 'Не получилось собрать песни', 'error');
  }
  const groups = sortedGroups();
  const nV = groups.reduce((s, g) => s + g.versions.length, 0);
  const note = L.settings.autoDownload ? ' Они скачаются на диск (Настройки → Офлайн).' : '';
  const how = await choose(`Добавить песни ${a.name} в библиотеку и плейлист «${a.name}»?${note}`, [
    ['all', `Все: ${plural(groups.length, 'песня', 'песни', 'песен')}${nV ? ` и ${plural(nV, 'версия', 'версии', 'версий')} в папках` : ''}`],
    ...(nV ? [['main', `Только песни, без версий (${groups.length})`]] : []), ['', 'Отмена']]);
  if (!how) return;
  const idx = libIndex(), out = [], fix = [];
  const pick = t => { const ex = idx.ver.get(VER.versionKey(t)); return ex ? L.tracks[ex] : null; };
  for (const g of groups) {
    const m = T(g.main); if (!m) continue;
    const mEx = pick(m), mainId = (mEx || m).id;
    out.push(mEx || m);
    if (how !== 'all') continue;
    for (const v of g.versions) {
      const t = T(v.id); if (!t) continue;
      const ex = pick(t);
      if (ex) { out.push(ex); if (!ex.verOf && ex.id !== mainId) fix.push([ex.id, { verOf: mainId, verLabel: v.label }]); }
      else out.push({ ...t, verOf: mainId, verLabel: v.label });
    }
  }
  const before = new Set(L.order);
  const r = await lbx.add({ resolved: { name: a.name, tracks: out, cover: a.picture, url: `https://www.deezer.com/artist/${a.id}` }, asPlaylist: true });
  r.tracks.forEach(t => { L.tracks[t.id] = t; tmp.delete(t.id); });
  L.order = r.order;
  if (r.playlist) { const i = L.playlists.findIndex(x => x.id === r.playlist.id); if (i >= 0) L.playlists[i] = r.playlist; else L.playlists.push(r.playlist); }
  for (const [id, p] of fix) { Object.assign(L.tracks[id], p); await lbx.updateTrack(id, p); }
  const added = r.tracks.filter(t => !before.has(t.id)).length;
  renderSide(); paintArtAll();
  toast(`Плейлист «${a.name}»: ${tracksWord(out.length)}, новых в библиотеке — ${added}`);
};

// ── Альбом ──
ACT.openalbum = b => navTo({ name: 'album', id: +b.dataset.alb });
async function loadAlbum(id) {
  Object.assign(ALB, { id, data: null, err: '' });
  try { const d = await lbx.album(id); d.tracks.forEach(remember1); if (ALB.id === id) ALB.data = d; }
  catch (e) { if (ALB.id === id) ALB.err = errText(e); }
  if (view.name === 'album' && view.id === id) render();
}
function renderAlbum(v) {
  if (ALB.id !== view.id) { v.innerHTML = `<div class="art"><div class="art-head">${backBtn()}<div class="alb-pic sk"></div><div class="grow"><div class="pv-kind">Альбом</div><h1>…</h1></div></div>${skeleton()}</div>`; loadAlbum(view.id); return; }
  if (ALB.err) { v.innerHTML = `<div class="srch"><div class="v-head">${backBtn()}<div class="grow"><h1>Альбом</h1></div></div><div class="empty">${esc(ALB.err)}</div></div>`; return; }
  if (!ALB.data) return;
  const { album: al, tracks } = ALB.data;
  LISTS['alb'] = tracks.map(t => t.id);
  const kind = { single: 'Сингл', ep: 'EP', compile: 'Сборник' }[al.type] || 'Альбом';
  v.innerHTML = `<div class="art">
    <div class="art-head">${backBtn()}<div class="alb-pic" style="background-image:url('${thumb(al.cover)}')"></div>
      <div class="grow"><div class="pv-kind">${kind}</div><h1>${esc(al.title)}</h1>
        <div class="sub">${al.artist ? `<a class="t-alink" data-a="openartist" data-aid="${esc(al.artist.id)}" data-an="${esc(al.artist.name)}">${esc(al.artist.name)}</a> · ` : ''}${esc(al.year)} · ${tracksWord(tracks.length)}${al.duration ? ' · ' + fmtLong(al.duration) : ''}</div>
        <div class="art-act"><button class="btn primary" data-a="albplay">${icon('play')}Слушать</button>
          <button class="btn" data-a="albadd" title="В библиотеку и плейлист с названием альбома">${icon('list')}Добавить как плейлист</button>
          <button class="btn" data-a="albaddlib">${icon('plus')}В библиотеку</button></div></div></div>
    <div class="tl" data-list="alb">${tracks.map((t, i) => rowHtml(t, i, { inLib: false, ver: VER.parse(t.title).label })).join('')}</div></div>`;
  highlightNow();
}
ACT.albplay = () => { const ids = ALB.data.tracks.map(t => t.id); if (ids.length) playList(ids, 0); };
ACT.albadd = ACT.albaddlib = async b => {
  const { album: al, tracks } = ALB.data;
  const idx = libIndex();
  const list = tracks.map(t => { const ex = idx.ver.get(VER.versionKey(t)); return ex ? L.tracks[ex] : t; });
  const asPl = b.dataset.a === 'albadd';
  const r = await lbx.add({ resolved: { name: `${al.title}${al.artist ? ' — ' + al.artist.name : ''}`, tracks: list, cover: al.cover, url: `https://www.deezer.com/album/${al.id}` }, asPlaylist: asPl });
  r.tracks.forEach(t => { L.tracks[t.id] = t; tmp.delete(t.id); });
  L.order = r.order;
  if (r.playlist) { const i = L.playlists.findIndex(x => x.id === r.playlist.id); if (i >= 0) L.playlists[i] = r.playlist; else L.playlists.push(r.playlist); }
  renderSide(); render();
  toast(r.playlist ? `Плейлист «${r.playlist.name}» добавлен` : `В библиотеке: ${tracksWord(r.tracks.length)}`);
};

// Исполнитель в плеере и на экране «Сейчас играет» — тоже ссылка на его страницу
for (const sel of ['#npArtist', '#nvArtist']) $(sel).addEventListener('click', e => { const t = T(Q.ids[Q.idx]); if (t && t.artist) openArtistPart(t, e.target.closest('[data-ai]')?.dataset.ai || 0); });
