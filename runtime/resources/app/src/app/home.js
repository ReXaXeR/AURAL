'use strict';
// Главная: «Моя волна», «Микс дня» и подборки; «Похожие».
// ── Главная: «Моя волна» и подборки ──
let home = null, homeRows = {};
// Волны на карточке «Моя волна» — как на телефоне (web/app.js WAVE_ART); рисуются один раз, без анимации
const WAVE_ART = (() => {
  let p = '';
  for (let i = 0; i < 9; i++) p += `<path d="M-10 ${96 - i * 5} C 70 ${30 + i * 7}, 150 ${150 - i * 6}, 230 ${74 - i * 3} S 330 ${8 + i * 6}, 360 ${30 + i * 5}" stroke="url(#wvg)" stroke-width="${i === 4 ? 2.4 : 1}" fill="none" opacity="${(0.3 + i * 0.07).toFixed(2)}"/>`;
  return `<svg class="wv-art" viewBox="0 0 350 140" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="wvg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity=".15"/></linearGradient><filter id="wvb" x="-5%" y="-20%" width="110%" height="140%"><feGaussianBlur stdDeviation="3"/></filter></defs><g filter="url(#wvb)" opacity=".7">${p}</g>${p}</svg>`;
})();
function cardHtml(t, row, i) {
  return `<div class="card${!netOnline && !isAvail(t) ? ' na' : ''}" data-id="${esc(t.id)}" data-row="${row}" data-i="${i}" draggable="true">
    <div class="c-cover" style="background-image:url('${thumb(t.thumb)}')"><button class="c-play" data-a="cardplay" title="Слушать">${icon('play')}</button>
      ${L.tracks[t.id] ? '' : `<button class="c-add" data-a="cardadd" title="В библиотеку">${icon('plus')}</button>`}</div>
    <div class="c-title" title="${esc(t.title)}">${esc(t.title)}</div><div class="c-artist">${esc(t.artist || t.source || '')}</div></div>`;
}
function rowSection(key, title, sub, tracks, seed) {
  if (!tracks.length) return '';
  homeRows[key] = tracks.map(t => t.id);
  return `<section class="hs" data-row="${key}"${seed ? ` data-seed="${seed}"` : ''}><div class="hs-head"><div class="grow"><h2>${esc(title)}</h2>${sub ? `<small>${esc(sub)}</small>` : ''}</div>
    <button class="btn" data-a="rowplay">${icon('play')}Слушать</button>${seed ? `<button class="btn" data-a="rowmore">Ещё</button>` : ''}</div>
    <div class="cards">${tracks.map((t, i) => cardHtml(t, key, i)).join('')}</div></section>`;
}
function libRows() {
  const all = L.order.map(id => L.tracks[id]).filter(t => t && !t.parent);
  const old = Date.now() - 14 * 86400e3;
  const top = all.filter(t => t.plays > 0).sort((a, b) => b.plays - a.plays).slice(0, 14);
  const forgot = shuffled(all.filter(t => (t.liked || t.plays >= 2) && (t.lastPlayed || t.added || 0) < old)).slice(0, 14);
  return rowSection('top', 'Часто слушаешь', '', top) + rowSection('old', 'Давно не слушал', 'любимое, что давно не играло', forgot) + rowSection('new', 'Недавно добавленные', '', all.slice(0, 14));
}
const skeleton = () => `<section class="hs"><div class="hs-head"><div class="grow"><h2 class="sk-t">&nbsp;</h2></div></div><div class="cards">${'<div class="card sk"><div class="c-cover"></div><div class="c-title">&nbsp;</div><div class="c-artist">&nbsp;</div></div>'.repeat(8)}</div></section>`;
function homeSecsHtml() {
  if (!home.sections.length) return '<div class="hs-empty">Подборки не загрузились — проверьте интернет и нажмите «Обновить»</div>';
  return home.sections.map((x, i) => rowSection('sim' + i, x.title, x.sub, x.tracks.map(t => T(t.id) || t), x.seed)).join('');
}
async function renderHome(v, force = false) {
  homeRows = {};
  const n = L.order.length;
  v.innerHTML = `<div class="home">
    <div class="home-top"><div class="hero">${WAVE_ART}
      <div class="grow"><div class="hero-k">Бесконечный поток</div><h1>Моя волна</h1><div class="sub">${n ? 'Похожее на вашу музыку вперемешку с любимым' : 'Добавьте пару треков по ссылке — и волна подстроится под ваш вкус'}</div></div>
      ${n ? `<button class="hero-btn" data-a="homerefresh" title="Подобрать заново">${icon('repeat')}Другая</button>` : ''}
      <button class="hero-play" data-a="mywave" ${n ? '' : 'disabled'} title="Включить «Мою волну»">${icon('play')}</button>
    </div>${mixTileHtml()}</div>
    <div id="relSlot">${relHtml()}</div>
    <div id="homeSecs">${home && !force ? homeSecsHtml() : n ? skeleton() + skeleton() : ''}</div>
    ${libRows()}
    ${n ? '' : emptyHtml()}
  </div>`;
  if (n && mixStale()) loadMix();
  if (n && relStale()) loadRel(); else if (rel) markRelSeen();
  if (!netOnline) { if (!home) $('#homeSecs').innerHTML = `<div class="empty">${icon('cloud-off')}<br>Нет интернета — подборки появятся, когда он вернётся. Ниже — ваши треки; без сети играют скачанные.</div>`; return; }
  if (!n || (home && !force)) return;
  try {
    home = await lbx.home(force);
    home.sections.forEach(x => x.tracks.forEach(t => { if (!L.tracks[t.id]) tmp.set(t.id, t); }));
  } catch (e) { home = { sections: [] }; toast('Подборки: ' + errText(e), 'error'); }
  if (view.name === 'home' && $('#homeSecs')) $('#homeSecs').innerHTML = homeSecsHtml();
}

// ── «Микс дня» (lib/mix.js, main/discover.js): плитка рядом с «Моей волной» ──
let mixd = null, mixAt = 0, mixBusy = false;
const mixDay = () => new Date().toDateString();
// Перезапросить: наступил новый день или микс собирался без интернета (тогда главный процесс попробует снова)
const mixStale = () => !mixBusy && (!mixd || mixd.loaded !== mixDay() || (!mixd.full && Date.now() - mixAt > 20 * 60e3));
const mixName = () => `Микс дня · ${new Date().toLocaleDateString('ru', { day: 'numeric', month: 'long' })}`;
function mixTileHtml() {
  if (!L.order.length) return '';
  const tr = mixd ? mixd.tracks : [], th = [...new Set(tr.map(t => t.thumb).filter(Boolean))];
  const cov = th.length >= 4 ? `<div class="mx-cov mos">${th.slice(0, 4).map(u => `<i style="background-image:url('${thumb(u)}')"></i>`).join('')}</div>`
    : th.length ? `<div class="mx-cov" style="background-image:url('${thumb(th[0])}')"></div>` : `<div class="mx-cov">${icon('smart')}</div>`;
  const sub = !mixd ? 'Собираю…' : tr.length ? `${tracksWord(tr.length)} · ${mixd.full ? 'любимое и новое' : 'любимое, что давно не звучало'}` : 'Пока нечего собрать';
  return `<div class="mixd" id="mixTile" data-a="mixopen" title="Любимое, что давно не звучало, и новое, похожее на вашу музыку. Каждый день — новый">${cov}
    <div class="grow"><div class="hero-k">На сегодня</div><b>Микс дня</b><small>${sub}</small></div>
    <button class="mx-play" data-a="mixplay" title="Слушать «Микс дня»"${tr.length ? '' : ' disabled'}>${icon('play')}</button></div>`;
}
async function loadMix() {
  mixBusy = true;
  try { mixd = await lbx.mix(); mixd.tracks.forEach(t => { if (!L.tracks[t.id]) tmp.set(t.id, t); }); mixd.loaded = mixDay(); }
  catch { if (!mixd) mixd = { tracks: [], loaded: mixDay() }; }
  finally { mixBusy = false; mixAt = Date.now(); }
  const el = $('#mixTile'); if (el) el.outerHTML = mixTileHtml();
}
const mixIds = () => (mixd ? mixd.tracks.map(t => t.id).filter(id => T(id)) : []);
ACT.mixplay = () => { const ids = mixIds(); if (ids.length) playList(ids, 0, 'mix'); };
ACT.mixopen = () => {
  const ids = mixIds(); if (!ids.length) return;
  preview = { res: { kind: 'mix', name: mixName(), tracks: ids.map(T), cover: T(ids[0]).thumb } };
  renderPreview(); $('#main').scrollTop = 0;
};

// ── «Вышло новое» (lib/releases.js, main/releases.js): свежие релизы любимых исполнителей, под «Моей волной» ──
// Найденное с прошлого раза — с точкой; отметка держится до перезапуска, а главный процесс запоминает, что ленту видели
let rel = null, relAt = 0, relBusy = false, relMark = null;
const REL_TYPE = { single: 'сингл', ep: 'EP', album: 'альбом' };
const relStale = () => !relBusy && (!rel || Date.now() - relAt > 30 * 60e3);
const relFresh = x => !x.quiet && x.found > (relMark === null ? rel.seen : relMark);
const relDate = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('ru', { day: 'numeric', month: 'long' }) : ''; };
function relHtml() {
  const list = rel ? rel.items.slice(0, 24) : [];
  if (!list.length) return '';
  return `<section class="hs" id="relSec"><div class="hs-head"><div class="grow"><h2>Вышло новое</h2><small>свежие альбомы, синглы и EP ${followList().length ? 'ваших подписок и тех, кого вы слушаете' : 'тех, кого вы слушаете'}</small></div></div>
    <div class="cards">${list.map(x => `<div class="card alcard rel${relFresh(x) ? ' fresh' : ''}" data-a="openalbum" data-alb="${+x.id}" title="${esc(x.artist)} — ${esc(x.title)}">${emptyCover(x.cover) ? `<div class="c-cover c-none">${esc(String(x.title || '?').trim().charAt(0).toUpperCase())}</div>` : `<div class="c-cover" style="background-image:url('${thumb(x.cover)}')"></div>`}
      <div class="c-title">${esc(x.title)}</div><div class="c-artist">${esc(x.artist)}</div><div class="c-artist">${REL_TYPE[x.type] || 'альбом'} · ${relDate(x.date)}</div></div>`).join('')}</div></section>`;
}
function markRelSeen() {
  if (!rel || view.name !== 'home') return;
  if (relMark === null) relMark = rel.seen;
  if (rel.items.some(x => !x.quiet && x.found > rel.seen)) { rel.seen = Date.now(); lbx.releasesSeen().catch(() => { }); }
}
function paintRel() { const el = $('#relSlot'); if (el) { el.innerHTML = relHtml(); markRelSeen(); } }
async function loadRel() {
  relBusy = true;
  try { rel = await lbx.releases(); } catch { if (!rel) rel = { at: 0, seen: 0, items: [] }; }
  finally { relBusy = false; relAt = Date.now(); }
  if (view.name === 'home') paintRel();
}
lbx.on('releases:new', r => { rel = r; relAt = Date.now(); if (view.name === 'home') paintRel(); });
// Клик по уведомлению: главная, лента на виду
lbx.on('releases:open', () => {
  if (view.name !== 'home') goView('home');
  requestAnimationFrame(() => { const el = $('#relSlot'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
});

// ── Похожие ──
async function showSimilar(id) {
  const t = T(id); if (!t) return;
  closeNow();
  const request = preview = { res: { kind: 'similar', name: `Похоже на «${t.title}»`, tracks: [] }, loading: true };
  renderPreview(); $('#main').scrollTop = 0;
  try {
    const res = await lbx.similar(id);
    if (preview !== request) return;
    res.tracks.forEach(x => { if (!L.tracks[x.id]) tmp.set(x.id, x); });
    preview = { res }; renderPreview();
  } catch (e) { if (preview !== request) return; preview = null; renderPreview(); toast(errText(e), 'error'); }
}
