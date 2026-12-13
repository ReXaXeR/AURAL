// Linkbox на телефоне. Всё тяжёлое (поиск по ссылкам, скачивание, перекодирование) делает компьютер,
// телефон — интерфейс и плеер. Данные и действия — те же, что у программы на компьютере (/api/call/<действие>).
// В приложении для Android (android/) эта же страница работает сама по себе: window.LBX_NATIVE (android/js/native.js)
// выполняет действия прямо на телефоне, играет системный плеер (фон, экран блокировки), треки скачиваются в «Музыку».
'use strict';
// На экране «Домой» (https или localhost): офлайн-оболочка — открывается сразу и без сети (web/sw.js).
// По http в локальной сети браузеры сервис-воркеры не разрешают — там просто работаем по сети
if ('serviceWorker' in navigator && !window.LBX_NATIVE && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) {
  addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { }); installHint(); });
}
const NATIVE = window.LBX_NATIVE || null;
const GIFT = { generation: 0, candidateGeneration: 0, active: false, ids: [], text: '', reviewText: '', page: 0, paint: null };
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = n => `<svg><use href="#i-${n}"/></svg>`;
const fmt = s => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const urlPart = u => encodeURIComponent(u).replace(/['()*!]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); // и для url('…') в стиле
const thumb = u => (u && /^https?:/.test(u) ? `/m/thumb?u=${urlPart(u)}` : '');
const bg = u => (thumb(u) ? `style="background-image:url('${thumb(u)}')"` : '');
const word = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
const tracksWord = n => `${n} ${word(n, 'трек', 'трека', 'треков')}`;
// Длина списка: «3 ч 18 мин», «42 мин»
const fmtLong = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600); return h ? `${h} ч ${Math.floor(s % 3600 / 60)} мин` : `${Math.max(1, Math.round(s / 60))} мин`; };
const cmpRu = (a, b) => String(a || '').localeCompare(String(b || ''), 'ru', { sensitivity: 'base', numeric: true });
// Имя исполнителя для сравнения: без регистра, ё/е, ударений и знаков; «A, B feat. C» → [A, B, C]
const nrmA = s => String(s || '').toLowerCase().replace(/ё/g, 'е').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s*-\s*topic$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
const artistParts = s => String(s || '').split(/\s*(?:,|&|;|\/|\s[xх×]\s|\sfeat\.?\s|\sft\.?\s|\swith\s)\s*/i).map(x => x.trim()).filter(Boolean);
// ── Оформление: светлая / тёмная / чёрная тема и цвет. Для светлой — свои, более глубокие оттенки (на белом читаются) ──
const THEMES = [
  { id: 'neon', name: 'Неон', dark: ['#9b5cff', '#5b21b6'], light: ['#7c3aed', '#5b21b6'] },
  { id: 'ocean', name: 'Океан', dark: ['#4d8dff', '#1d4ed8'], light: ['#2563eb', '#1e3a8a'] },
  { id: 'mint', name: 'Мята', dark: ['#3ddc84', '#15803d'], light: ['#16a34a', '#14532d'] },
  { id: 'sun', name: 'Закат', dark: ['#ff8a3d', '#c2410c'], light: ['#ea580c', '#9a3412'] },
  { id: 'rose', name: 'Роза', dark: ['#ff5fa8', '#be185d'], light: ['#db2777', '#831843'] },
  { id: 'ruby', name: 'Рубин', dark: ['#ff4d5e', '#b91c1c'], light: ['#dc2626', '#7f1d1d'] },
  { id: 'mono', name: 'Графит', dark: ['#ececf1', '#55555f'], light: ['#1c1c22', '#3f3f46'] },
];
const MODES = { light: 'Светлая', dark: 'Тёмная', black: 'Чёрная' };
const LOOK = { mode: 'dark', theme: 'neon', hue: 265, cover: false };
try { const v = JSON.parse(localStorage.getItem('lbx.look') || '{}'); if (v && typeof v === 'object') Object.assign(LOOK, v); } catch { }
if (!MODES[LOOK.mode]) LOOK.mode = 'dark';
const hexRgb = h => { h = String(h || '').replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); const n = parseInt(h, 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgbHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => { const x = hexRgb(a), y = hexRgb(b); return rgbHex(x.map((v, i) => v + (y[i] - v) * t)); };
const rgba = (h, a) => `rgba(${hexRgb(h).join(', ')}, ${a})`;
const lumOf = h => { const [r, g, b] = hexRgb(h).map(v => v / 255); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const hslHex = (h, s, l) => { const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return rgbHex([f(0), f(8), f(4)].map(v => v * 255)); };
function lookColors(o = LOOK) {
  const light = o.mode === 'light', th = THEMES.find(t => t.id === o.theme);
  const [a, d] = th ? th[light ? 'light' : 'dark'] : light ? [hslHex(o.hue, .72, .45), hslHex(o.hue, .7, .28)] : [hslHex(o.hue, .88, .65), hslHex(o.hue, .7, .32)];
  const v = { '--accent': a, '--accent2': d, '--acc': hexRgb(a).join(', '), '--on-accent': lumOf(a) > .55 ? '#121216' : '#ffffff' };
  if (light) {
    const bg = mixHex('#f6f6f9', a, .035);
    Object.assign(v, { '--bg': bg, '--panel': '#ffffff', '--card': '#ffffff', '--sheet': '#ffffff', '--pbg': mixHex('#0d0c12', a, .06),
      '--text': '#16151c', '--muted': mixHex('#6b6977', a, .1), '--faint': '#a5a3af',
      '--fill': 'rgba(22, 18, 40, .05)', '--fill2': 'rgba(22, 18, 40, .08)', '--hover': 'rgba(22, 18, 40, .06)', '--line': 'rgba(22, 18, 40, .08)', '--stroke': 'rgba(22, 18, 40, .07)',
      '--island': 'rgba(255, 255, 255, .94)', '--topbg': rgba(bg, .88), '--shadow': '0 10px 30px rgba(30, 20, 60, .14)',
      '--ph1': mixHex('#ecebf1', a, .06), '--ph2': mixHex('#dfdee7', a, .06), '--theme-tint': mixHex(bg, a, .11) });
  } else {
    const black = o.mode === 'black', bg = black ? '#000000' : mixHex('#09090d', a, .035), panel = mixHex(black ? '#0e0e12' : '#121219', a, .055);
    Object.assign(v, { '--bg': bg, '--panel': panel, '--card': mixHex(black ? '#141419' : '#191922', a, .07), '--sheet': mixHex(black ? '#111115' : '#16161e', a, .06), '--pbg': bg,
      '--text': '#f2f1f6', '--muted': mixHex('#94929f', a, .1), '--faint': '#5f5d6a',
      '--fill': 'rgba(255, 255, 255, .06)', '--fill2': 'rgba(255, 255, 255, .1)', '--hover': 'rgba(255, 255, 255, .08)', '--line': 'rgba(255, 255, 255, .07)', '--stroke': 'rgba(255, 255, 255, .06)',
      '--island': rgba(panel, .92), '--topbg': rgba(bg, .86), '--shadow': '0 14px 34px rgba(0, 0, 0, .55)',
      '--ph1': mixHex('#25242d', a, .05), '--ph2': black ? '#121216' : '#17161d', '--theme-tint': mixHex(bg, a, black ? .16 : .22) });
  }
  return v;
}
let LC = lookColors();
function applyLook() {
  LC = lookColors();
  const r = document.documentElement;
  for (const [k, x] of Object.entries(LC)) r.style.setProperty(k, x);
  r.classList.toggle('light', LOOK.mode === 'light');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', LC['--bg']);
  if (NATIVE && NATIVE.bars) NATIVE.bars(LOOK.mode === 'light', LC['--bg']);
  try { localStorage.setItem('lbx.look', JSON.stringify(LOOK)); localStorage.setItem('lbx.lookv', JSON.stringify({ ...LC, light: LOOK.mode === 'light' })); } catch { }
  tintPaint();
}
const lookName = () => `${MODES[LOOK.mode]} · ${(THEMES.find(t => t.id === LOOK.theme) || { name: 'свой цвет' }).name}`;

const standalone = !!NATIVE || navigator.standalone || matchMedia('(display-mode: standalone)').matches;

let L = { tracks: {}, order: [], playlists: [] };
const tmp = new Map(); // треки не из библиотеки: результаты ссылок, подборки, похожие
let qTimer = 0;
const T = id => L.tracks[id] || tmp.get(id);
// Не больше ~4000: долгие поиски и автоволна иначе копили бы их без конца. Старые выбрасываем, кроме тех, что в очереди,
// в списках и на экране
const TMP_MAX = 4000;
const remember = list => {
  const ids = list.map(t => { if (!L.tracks[t.id]) { tmp.delete(t.id); tmp.set(t.id, t); } return t.id; });
  if (tmp.size > TMP_MAX) {
    const keep = new Set([...Q.ids, ...ids]); // и только что пришедшие: их ещё нет ни в списках, ни на экране
    for (const v of Object.values(lists)) if (Array.isArray(v)) for (const id of v) keep.add(id);
    document.querySelectorAll('[data-id]').forEach(el => keep.add(el.dataset.id)); // карточки на экране
    for (const id of tmp.keys()) { if (tmp.size <= TMP_MAX * 0.75) break; if (!keep.has(id)) tmp.delete(id); }
  }
  return ids;
};
// Скачанное на телефон (только в приложении для Android): done — id → файл, busy — в очереди или качается сейчас
const DL = { done: {}, queue: [], cur: null, p: 0, failed: {}, folder: 'Музыка/Linkbox', busy: new Set() };
const isBad = t => !!(t && (t.needsSource || (t.unavail && !t.alt && !NATIVE))); // на телефоне такие не пропускаем: приложение само ищет замену
const dlCls = id => (!NATIVE ? '' : DL.done[id] ? ' dl' : DL.busy.has(id) ? ' dlq' : '');
const dlBtn = () => (NATIVE ? `<button class="btn" data-a="dlall">${icon('down')}Скачать</button>` : '');

// Подсказка, как поставить на экран «Домой»: только Safari на iPhone, только пока открыто как сайт и только один раз
function installHint() {
  try {
    if (NATIVE || localStorage.getItem('lbxHint') || !/iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.standalone) return;
    localStorage.setItem('lbxHint', '1');
    setTimeout(() => toast('Чтобы Linkbox был как приложение: Поделиться → «На экран Домой»', 'hint'), 4000);
  } catch { }
}
function toast(text, kind = '') {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.textContent = text;
  $('#toasts').append(el); setTimeout(() => el.remove(), kind === 'error' ? 5000 : 2600);
}
// YouTube и SoundCloud не открываются из этой сети (без VPN) — сказать понятными словами, а не крутить колёсико
const NET = { down: [] };
function netHtml() {
  if (!NATIVE || !NET.down.length) return '';
  const yt = NET.down.includes('YouTube'), sc = NET.down.includes('SoundCloud');
  return `<div class="netwarn">${icon('wifi')}<div><b>${yt && sc ? 'YouTube и SoundCloud не открываются' : `${esc(NET.down.join(' и '))} не открывается`} из этой сети.</b> Включите VPN или добавьте Linkbox в приложения VPN. ${yt && sc ? 'Пока играет только скачанное.' : `Пока музыка — с ${yt ? 'SoundCloud' : 'YouTube'}.`}</div></div>`;
}
function paintNet() { const el = $('#netSlot'); if (el) el.innerHTML = netHtml(); }
async function api(ch, ...args) {
  if (NATIVE) return NATIVE.api(ch, args);
  const r = await fetch('/api/call/' + ch, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  if (r.status === 401) { showPair(); throw new Error('Телефон не подключён'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Ошибка ${r.status}`);
  return d.result;
}

// ── Подключение к компьютеру ──
let pairTimer = null;
function showPair(msg = '') {
  $('#pair').hidden = false;
  const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : 'Телефон';
  $('#pairBody').innerHTML = `${msg ? `<p>${esc(msg)}</p>` : ''}
    ${standalone ? '' : `<p>Совет: сначала добавьте Linkbox на экран «Домой» (кнопка «Поделиться» → «На экран „Домой“») и подключайтесь уже оттуда — так он откроется как приложение.</p>`}
    <p>Linkbox на компьютере должен быть запущен. Нажмите «Подключить» и подтвердите на компьютере.</p>
    <input id="pairName" value="${esc(name)}" maxlength="40" placeholder="Название телефона">
    <button class="btn primary" id="pairGo">Подключить</button>`;
  $('#pairGo').onclick = () => pair($('#pairName').value.trim());
}
async function pair(name) {
  clearInterval(pairTimer);
  let d;
  try {
    const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    d = await r.json(); if (!r.ok) throw new Error(d.error || 'Не получилось');
  } catch (e) { return showPair(e.message === 'Failed to fetch' ? 'Компьютер не отвечает — Linkbox запущен?' : e.message); }
  $('#pairBody').innerHTML = `<p>На компьютере появилось окно «Пустить ${esc(name)}?». Проверьте, что там этот же код, и нажмите «Пустить».</p><div class="code">${d.code}</div><div class="spin"></div>`;
  pairTimer = setInterval(async () => {
    const s = await fetch('/api/pair/' + d.id).then(r => r.json()).catch(() => null);
    if (!s || s.status === 'wait') return;
    clearInterval(pairTimer);
    if (s.status === 'ok') { $('#pair').hidden = true; start(); }
    else showPair(s.status === 'no' ? 'На компьютере нажали «Нет».' : 'Время вышло — попробуйте ещё раз.');
  }, 1500);
}

// ── Экраны ──
const S = { tab: 'home', stack: [], libChip: 'all', q: '' };
let home = null, homeErr = '';
const cur = () => S.stack[S.stack.length - 1] || { kind: S.tab };
function go(screen) { S.stack.push(screen); render(true); if (NATIVE && screen.kind === 'playlist') refreshNativeDownloads(); }
function back() { S.stack.pop(); render(true); if (NATIVE && cur().kind === 'playlist') refreshNativeDownloads(); }
let lists = {}; // id списка → id треков (для «играть с этого места»)

const TAB_TITLES = { home: 'Главная', lib: 'Библиотека', search: 'Поиск', me: 'Я' };
const PAGE_TITLES = { downloads: 'Скачанное', bg: 'Работа в фоне', about: 'О приложении', sync: 'Компьютер', look: 'Оформление' };
function topActHtml(sc) {
  if (S.stack.length) return '';
  if (sc.kind === 'home') return `<button class="hbtn av" data-tabgo="me" aria-label="Я">${esc([...(myName || 'Я')][0].toUpperCase())}</button>`;
  if (sc.kind === 'lib') return `<button class="hbtn" data-a="newpl" aria-label="Новый плейлист">${icon('plus')}</button>`;
  if (sc.kind === 'me') return `<button class="hbtn" data-a="go:look" aria-label="Оформление">${icon('gear')}</button>`;
  return '';
}
function render(top = false) {
  const sc = cur();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  $('#back').hidden = !S.stack.length;
  const v = $('#view'); lists = {};
  $('#title').textContent = TAB_TITLES[sc.kind] || sc.title || '';
  $('#topAct').innerHTML = topActHtml(sc);
  // У исполнителя картинка во всю ширину под прозрачной шапкой; у плейлиста и альбома название в шапке — когда пролистали
  document.body.classList.toggle('hero-page', sc.kind === 'artist');
  document.body.classList.toggle('title-on-scroll', ['playlist', 'list', 'smart'].includes(sc.kind) && !sc.loading && !sc.err);
  if (top) document.body.classList.remove('scrolled', 'sc');
  const html = { home: homeHtml, lib: libHtml, search: searchHtml, me: meHtml, downloads: dlPageHtml, bg: bgPageHtml, about: aboutHtml, sync: syncHtml, look: lookHtml }[sc.kind];
  v.oninput = v.onchange = null; // их ставит только редактор умного плейлиста
  if (sc.kind === 'artist') { v.innerHTML = artistHtml(sc); heroCheck(sc); }
  else if (sc.kind === 'smart') v.innerHTML = smartScreenHtml(sc);
  else if (sc.kind === 'smed') { v.innerHTML = smEditHtml(sc); smBind(sc); }
  else if (sc.kind === 'libv') { v.innerHTML = libListHtml(sc); libMore(); }
  else if (sc.kind === 'playlist') v.innerHTML = playlistHtml(sc);
  else if (sc.kind === 'list') v.innerHTML = listScreenHtml(sc);
  else v.innerHTML = html ? html() : '';
  const q = $('#q');
  // Фильтр — когда пауза в наборе (160 мс), а не на каждую букву: на телефоне с тысячами треков каждая перерисовка заметна
  if (q) q.oninput = () => { clearTimeout(qTimer); qTimer = setTimeout(() => { if ($('#q') !== q) return; S.q = q.value; const t = $('#libList'); if (t) { t.innerHTML = libRows(); libMore(); } }, 160); };
  if (sc.kind === 'search') clipCheck();
  const hu = $('#lookHue');
  if (hu) { hu.oninput = () => { LOOK.hue = +hu.value; applyLook(); }; hu.onchange = () => render(); }
  if (top) scrollTo(0, 0);
}

function rowHtml(t, i, list, note = '', o = {}) {
  const now = Q.ids[Q.idx] === t.id;
  if (t.needsSource) note = 'Нет ссылки · Найти версию';
  return `<div class="tr${now ? ' now' : ''}${isBad(t) ? ' bad' : ''}${dlCls(t.id)}" data-id="${esc(t.id)}" data-i="${i}" data-list="${list}">
    ${o.num ? `<span class="num">${i + 1}</span>` : ''}${o.noCover ? '' : `<div class="t-cover" ${bg(t.thumb)}></div>`}
    <div class="t-text"><div class="t-title">${esc(t.title)}</div><div class="t-sub">${t.liked ? '<span class="lk">♥</span> ' : ''}${esc(t.artist || t.source || '')}${t.duration ? ' · ' + fmt(t.duration) : ''}</div>${note ? `<div class="t-sub sn">${esc(note)}</div>` : ''}</div>
    <button class="ib" data-a="more">${icon('more')}</button></div>`;
}
function rowsHtml(ids, list, note, o) {
  lists[list] = ids;
  return ids.map((id, i) => T(id) ? rowHtml(T(id), i, list, note ? note(id) : '', o) : '').join('');
}
// Раздел с заголовком; more — действие кнопки «Все»
const sec = (title, body, more, sub = '') => body ? `<div class="sec"><div class="sec-head"><div class="grow"><h2>${title}</h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>${more ? `<button class="more" data-a="${more}">Все${icon('chevr')}</button>` : ''}</div>${body}</div>` : '';
// Панель действий: слева — свои кнопки, «скачать» и «…», справа — «вперемешку» и большая ▶
function actBar(ids, o = {}) {
  const dl = NATIVE && ids.length && o.dl !== false ? (ids.every(id => DL.done[id]) ? `<button class="ib dlon" data-a="dlok" aria-label="Скачано">${icon('dl-ok')}</button>` : `<button class="ib" data-a="dlall" aria-label="Скачать на телефон">${icon('down')}</button>`) : '';
  return `<div class="act">${o.left || ''}${dl}${o.menu ? `<button class="ib" data-a="${o.menu}" aria-label="Ещё">${icon('more')}</button>` : ''}<span class="grow"></span>${ids.length > 1 ? `<button class="ib" data-a="shuffleall" aria-label="Вперемешку">${icon('shuffle')}</button>` : ''}${ids.length ? `<button class="ib bigplay" data-a="playall" aria-label="Слушать">${icon('play')}</button>` : ''}</div>`;
}
// Обложка списка: своя или четыре обложки треков
function collage(ids, cover) {
  if (cover && thumb(cover)) return `<div class="hero-art" ${bg(cover)}></div>`;
  const th = [...new Set(ids.map(id => T(id)?.thumb).filter(u => thumb(u)))].slice(0, 4);
  if (th.length === 4) return `<div class="hero-art grid">${th.map(u => `<i ${bg(u)}></i>`).join('')}</div>`;
  return th[0] ? `<div class="hero-art" ${bg(th[0])}></div>` : '<div class="hero-art ph"></div>';
}
const skRows = (n = 6) => '<div class="sk-row"></div>'.repeat(n);

// «Моя волна»: светящиеся волны поверх цвета темы
const WAVE_ART = (() => {
  let p = '';
  for (let i = 0; i < 9; i++) p += `<path d="M-10 ${96 - i * 5} C 70 ${30 + i * 7}, 150 ${150 - i * 6}, 230 ${74 - i * 3} S 330 ${8 + i * 6}, 360 ${30 + i * 5}" stroke="url(#wvg)" stroke-width="${i === 4 ? 2.4 : 1}" fill="none" opacity="${(0.3 + i * 0.07).toFixed(2)}"/>`;
  return `<svg class="wv-art" viewBox="0 0 350 140" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="wvg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity=".15"/></linearGradient><filter id="wvb" x="-5%" y="-20%" width="110%" height="140%"><feGaussianBlur stdDeviation="3"/></filter></defs><g filter="url(#wvb)" opacity=".7">${p}</g>${p}</svg>`;
})();
const plCover = p => p.cover || p.tracks.map(id => L.tracks[id]?.thumb).find(u => thumb(u));
function cardsHtml(key, ids) {
  lists[key] = ids;
  return `<div class="cards">${ids.map((id, i) => { const t = T(id); return t ? `<div class="card" data-id="${esc(id)}" data-i="${i}" data-list="${key}"><div class="c-cover" ${bg(t.thumb)}></div><div class="c-title">${esc(t.title)}</div><div class="c-sub">${esc(t.artist || '')}</div></div>` : ''; }).join('')}</div>`;
}
// Ваши плейлисты: широкие обложки, ▶ включает сразу
function plCardsHtml() {
  const nl = L.order.filter(id => L.tracks[id]?.liked).length, tiles = [];
  if (nl) tiles.push(`<div class="pcard liked" data-a="lib:liked"><i>${icon('heart-f')}</i><b>Любимые треки</b><span class="pp" data-plplay="liked" aria-label="Слушать">${icon('play')}</span></div>`);
  for (const p of L.playlists.slice(0, 10)) tiles.push(`<div class="pcard" data-pl="${esc(p.id)}"><i ${bg(plCover(p))}></i><b>${esc(p.name)}</b><span class="pp" data-plplay="${esc(p.id)}" aria-label="Слушать">${icon('play')}</span></div>`);
  return tiles.length ? sec('Ваши плейлисты', `<div class="pcards">${tiles.join('')}</div>`, L.playlists.length ? 'lib:pls' : '') : '';
}
function homeHtml() {
  const tip = standalone ? '' : `<div class="sub" style="margin:-8px 4px 18px">Чтобы Linkbox открывался как приложение: «Поделиться» → «На экран „Домой“».</div>`;
  const net = `<div id="netSlot">${netHtml()}</div>`;
  const fs = `<button class="fsearch" data-a="hello:search">${icon('search')}<span>Песни, исполнители, ссылки…</span></button>`;
  // Новый человек: библиотека пустая — сначала «с чего начать», волна без своих треков ни к чему
  const fresh = !L.order.length;
  const hello = `<div class="hello"><b>Ваша музыка — здесь</b><p>Найдите песню или вставьте ссылку с YouTube, SoundCloud, Spotify, TikTok — она останется в библиотеке и будет играть в фоне${NATIVE ? ', а скачанная — и без интернета' : ''}.</p>
    <div class="hello-b"><button class="btn primary" data-a="hello:search">${icon('search')}Найти песню</button><button class="btn" data-a="hello:paste">${icon('clip')}Вставить ссылку</button>${NATIVE ? `<button class="btn" data-a="go:sync">${icon('sync')}С компьютера</button>` : ''}</div></div>`;
  const wave = `<div class="wave" data-a="wave">${WAVE_ART}<div class="wv-t"><b>Моя волна</b><small>Похожее на вашу музыку<br>вперемешку с любимым</small></div><button class="play" data-a="wave" aria-label="Слушать «Мою волну»">${icon('play')}</button></div>`;
  const played = L.order.filter(id => L.tracks[id]?.lastPlayed).sort((a, b) => L.tracks[b].lastPlayed - L.tracks[a].lastPlayed).slice(0, 15);
  const mine = fresh ? hello : wave + mixTileHtml() + sec('Недавно слушали', played.length ? cardsHtml('played', played) : '', 'lib:played') + plCardsHtml() + relSecHtml();
  let more;
  if (!home) more = homeErr ? `<div class="empty">${esc(homeErr)}</div>` : '<div class="spin"></div>';
  else more = (home.sections || []).map((s, k) => { const ids = remember(s.tracks).slice(0, 14); return ids.length ? sec(esc(s.title), cardsHtml('h' + k, ids), 'homesec:' + k, s.sub) : ''; }).join('')
    + (fresh ? '' : sec('Недавно добавленные', cardsHtml('recent', L.order.slice(0, 20)), 'lib:all'));
  return net + updBanner() + fs + tip + mine + more;
}
// «Микс дня» (lib/mix.js; собирает компьютер, в приложении для Android — сам телефон): плитка под «Моей волной»
let mixd = null, mixAt = 0, mixBusy = false;
const mixDay = () => new Date().toDateString();
const mixStale = () => !mixBusy && (!mixd || mixd.loaded !== mixDay() || (!mixd.full && Date.now() - mixAt > 20 * 60e3));
const mixIds = () => (mixd ? mixd.tracks.map(t => t.id).filter(id => T(id)) : []);
function mixTileHtml() {
  if (mixd && !mixIds().length) return '';
  const ids = mixIds(), th = [...new Set(ids.map(id => T(id).thumb).filter(u => thumb(u)))];
  const cov = th.length >= 4 ? `<div class="mx-cov mos">${th.slice(0, 4).map(u => `<i ${bg(u)}></i>`).join('')}</div>` : th.length ? `<div class="mx-cov" ${bg(th[0])}></div>` : `<div class="mx-cov">${icon('smart')}</div>`;
  return `<div class="mixd" id="mixTile"${mixd ? ' data-a="mixopen"' : ''}>${cov}<div class="mx-t"><span>На сегодня</span><b>Микс дня</b><small>${mixd ? `${tracksWord(ids.length)} · ${mixd.full ? 'любимое и новое' : 'любимое, что давно не звучало'}` : 'Собираю…'}</small></div>${mixd ? `<button class="play" data-a="mixplay" aria-label="Слушать «Микс дня»">${icon('play')}</button>` : ''}</div>`;
}
async function loadMix() {
  mixBusy = true;
  try { mixd = await api('mix:get'); remember(mixd.tracks); mixd.loaded = mixDay(); }
  catch { if (!mixd) mixd = { tracks: [], loaded: mixDay() }; }
  finally { mixBusy = false; mixAt = Date.now(); }
  const el = $('#mixTile');
  if (el && cur().kind === 'home') { const h = mixTileHtml(); if (h) el.outerHTML = h; else el.remove(); }
}
// «Вышло новое» (lib/releases.js; проверяет компьютер, в приложении для Android — сам телефон): свежие релизы
// любимых исполнителей — карточки альбомов под плейлистами; новое с прошлого раза — с точкой
let rel = null, relAt = 0, relBusy = false;
const REL_TYPE = { single: 'сингл', ep: 'EP', album: 'альбом' };
const relStale = () => !relBusy && (!rel || Date.now() - relAt > 30 * 60e3);
const REL_SEEN = (() => { try { return +localStorage.getItem('lbx.relSeen') || 0; } catch { return 0; } })(); // с прошлого запуска
function relSecHtml() {
  const list = rel ? rel.items.slice(0, 20) : [];
  if (!list.length) return '';
  return sec('Вышло новое', `<div class="cards">${list.map(x => `<div class="card rel${!x.quiet && x.found > REL_SEEN ? ' fresh' : ''}" data-al="${+x.id}"><div class="c-cover" ${bg(x.cover)}></div><div class="c-title">${esc(x.title)}</div><div class="c-sub">${esc(x.artist)} · ${REL_TYPE[x.type] || 'альбом'}</div></div>`).join('')}</div>`, '', 'свежие релизы тех, кого вы слушаете');
}
async function loadRel() {
  relBusy = true;
  try { rel = await api('releases:get'); } catch { }
  finally { relBusy = false; relAt = Date.now(); }
  if (rel && rel.items.length && cur().kind === 'home') {
    render();
    try { localStorage.setItem('lbx.relSeen', String(Date.now())); } catch { } // отметки видны до следующего раза
  }
}
async function loadHome(force) {
  if (L.order.length && mixStale()) loadMix();
  if (L.order.length && relStale()) loadRel();
  try { home = await api('home:get', !!force); homeErr = ''; } catch (e) { homeErr = 'Подборки не загрузились: ' + e.message; }
  if (cur().kind === 'home') render();
  else if (cur().kind === 'search' && !SR.q && !LK) paintSearch(); // «Рекомендации» — из подборок главной
}

const LIB_SORTS = { added: 'Недавно добавленные', played: 'Недавно слушали', plays: 'Часто слушаете', title: 'По названию', artist: 'По исполнителю' };
const LIB_SORT_SHORT = { added: 'Недавние', played: 'Слушали', plays: 'Частые', title: 'А–Я', artist: 'Исполнители' };
try { const v = localStorage.getItem('lbx.libSort'); if (LIB_SORTS[v]) S.libSort = v; } catch { }
function libIds() {
  let ids = L.order.filter(id => L.tracks[id]);
  const k = S.libSort || 'added', t = id => L.tracks[id];
  if (k === 'title') ids.sort((a, b) => cmpRu(t(a).title, t(b).title));
  else if (k === 'artist') ids.sort((a, b) => cmpRu(t(a).artist, t(b).artist) || cmpRu(t(a).title, t(b).title));
  else if (k === 'plays') ids.sort((a, b) => (t(b).plays || 0) - (t(a).plays || 0) || (t(b).lastPlayed || 0) - (t(a).lastPlayed || 0));
  else if (k === 'played') ids.sort((a, b) => (t(b).lastPlayed || 0) - (t(a).lastPlayed || 0));
  if (S.libChip === 'liked') ids = ids.filter(id => L.tracks[id].liked);
  if (S.libChip === 'bad') ids = ids.filter(id => isBad(L.tracks[id]));
  if (S.libChip === 'dl') ids = ids.filter(id => DL.done[id]);
  if (S.libChip === 'played') ids = ids.filter(id => t(id).lastPlayed).sort((a, b) => t(b).lastPlayed - t(a).lastPlayed);
  if (S.q) { const f = S.q.toLowerCase(); ids = ids.filter(id => { const t = L.tracks[id]; return `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(f); }); }
  return ids;
}
// Длинная библиотека (тысячи треков): сразу — первый экран с запасом (от 120 строк), остальные дописываются следующими кадрами по 250
// (libMore после вставки в страницу). Раньше все строки строились разом — на телефоне экран замирал
const LR = { ids: null, from: 0, gen: 0 };
function libRows() {
  const ids = libIds();
  // сколько сразу: первый экран с запасом, а при перерисовке на месте — и всё до текущей прокрутки (её потом вернут)
  LR.gen++; LR.ids = ids; LR.from = Math.min(ids.length, Math.max(120, Math.ceil((scrollY + innerHeight * 2) / 56) + 40));
  lists.lib = ids;
  return ids.slice(0, LR.from).map((id, i) => T(id) ? rowHtml(T(id), i, 'lib') : '').join('') || `<div class="empty">${S.q ? 'Ничего не нашлось' : S.libChip === 'liked' ? '<b>Лайков пока нет</b>Нажмите ♥ в плеере' : S.libChip === 'played' ? '<b>Пока ничего не слушали</b>Включите что-нибудь — оно появится здесь' : S.libChip === 'dl' ? '<b>Скачанного пока нет</b>«…» у трека → «Скачать на телефон» или кнопка «Скачать» у плейлиста — и музыка играет без интернета' : (NATIVE ? '<b>Пусто</b>Найдите музыку в «Поиске» — по названию, строчке из песни или по ссылке. Или перенесите библиотеку с компьютера: «Я» → «Компьютер»' : '<b>Пусто</b>Найдите музыку в «Поиске» — по названию или по ссылке')}</div>`;
}
const LIB_TITLES = { all: 'Все треки', liked: 'Любимые треки', played: 'История прослушивания', dl: 'Скачанные треки', bad: 'Недоступные', pls: 'Плейлисты' };
const pTile = p => `<div class="ptile" data-pl="${esc(p.id)}"><i ${bg(plCover(p))}></i><div class="pt-t"><b>${esc(p.name)}</b><small>${tracksWord(p.tracks.filter(id => L.tracks[id]).length)}</small></div></div>`;
const newPlTile = () => `<button class="ptile new" data-a="newpl">${icon('plus')}<span>Новый плейлист</span></button>`;
function libHtml() {
  const cnt = f => L.order.filter(id => L.tracks[id] && f(L.tracks[id], id)).length;
  const n = L.order.length, nl = cnt(t => t.liked), np = cnt(t => t.lastPlayed), nd = NATIVE ? cnt((t, id) => DL.done[id]) : 0, nb = cnt(t => isBad(t));
  const rows = [['all', 'list', 'Все треки', tracksWord(n)], ['liked', 'heart', 'Любимые треки', tracksWord(nl)], ['played', 'clock', 'История прослушивания', np ? tracksWord(np) : 'пока пусто'],
    ...(NATIVE ? [['dl', 'down', 'Скачанные треки', nd ? tracksWord(nd) : 'играют без интернета']] : []), ...(nb ? [['bad', 'warn', 'Недоступные', tracksWord(nb)]] : [])];
  const pls = L.playlists, show = pls.length > 5 ? pls.slice(0, 5) : pls;
  return `<div class="navs">${rows.map(([k, ic, name, sub]) => `<button class="navr" data-a="lib:${k}"><i>${icon(ic)}</i><span class="grow"><b>${name}</b><small>${sub}</small></span>${icon('chevr')}</button>`).join('')}</div>`
    + smartSecHtml()
    + `<div class="sec"><div class="sec-head"><div class="grow"><h2>Плейлисты</h2></div>${pls.length > 5 ? `<button class="more" data-a="lib:pls">Все${icon('chevr')}</button>` : ''}</div><div class="pgrid">${show.map(pTile).join('')}${newPlTile()}</div></div>`;
}
function libMore() {
  const el = $('#libList'), gen = LR.gen;
  if (!el || !LR.ids || LR.from >= LR.ids.length) return;
  const tick = () => {
    if (gen !== LR.gen || !el.isConnected) return;
    const ids = LR.ids, to = Math.min(ids.length, LR.from + 250);
    let s = ''; for (let i = LR.from; i < to; i++) { const t = T(ids[i]); if (t) s += rowHtml(t, i, 'lib'); }
    el.insertAdjacentHTML('beforeend', s); LR.from = to;
    if (to < ids.length) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function libListHtml(sc) {
  S.libChip = sc.chip;
  if (sc.chip === 'pls') return `<div class="pgrid">${L.playlists.map(pTile).join('')}${newPlTile()}</div>`;
  const ids = libIds();
  const sort = sc.chip === 'played' ? '' : `<button class="sortbtn" data-a="libsort">${icon('sort')}${LIB_SORT_SHORT[S.libSort || 'added']}</button>`;
  return `<label class="search">${icon('search')}<input id="q" type="search" placeholder="Найти в списке" value="${esc(S.q)}" autocomplete="off"></label>
    ${actBar(ids, { left: sort, dl: sc.chip !== 'dl' })}
    <div class="tl" id="libList">${libRows()}</div>`;
}
function openLib(chip) {
  S.q = ''; S.libChip = chip;
  S.tab = 'lib'; S.stack = [];
  go({ kind: 'libv', chip, title: LIB_TITLES[chip] || 'Библиотека' });
}
// Device-local readiness only: DL.done is populated by native status after Downloads verifies files.
const needsManualSource = t => !!(t && t.needsSource && !t.url && !t.alt);
const canRetrieve = t => !!t && !needsManualSource(t);
function offlineSummary(ids, tracks, done, busyIds = []) {
  const slots = ids.filter(id => tracks[id]);
  const manual = slots.filter(id => needsManualSource(tracks[id])).length;
  const ready = slots.filter(id => canRetrieve(tracks[id]) && !!done[id]).length;
  const busy = new Set(busyIds);
  const missingIds = [...new Set(slots.filter(id => canRetrieve(tracks[id]) && !done[id] && !busy.has(id)))];
  return { ready, total: slots.length, remaining: missingIds.length, manual, missingIds };
}
function playlistHtml(sc) {
  const p = L.playlists.find(x => x.id === sc.id);
  if (!p) return '<div class="empty">Плейлист удалён</div>';
  sc.title = p.name; $('#title').textContent = p.name;
  const ids = p.tracks.filter(id => L.tracks[id]);
  const dur = ids.reduce((s, id) => s + (L.tracks[id].duration || 0), 0);
  const state = NATIVE ? offlineSummary(ids, L.tracks, DL.done, DL.busy) : null;
  const offline = state ? `<div class="sub">На телефоне ${state.ready} из ${state.total}${state.manual ? ` · ${state.manual} ${word(state.manual, 'трек', 'трека', 'треков')} нужно найти вручную` : ''}</div>${state.remaining ? `<button class="btn" data-a="dlremain">${icon('down')}Скачать оставшиеся ${state.remaining}</button>` : ''}` : '';
  return `<div class="hero">${collage(ids, p.cover)}<h1>${esc(p.name)}</h1><div class="sub">Плейлист · ${tracksWord(ids.length)}${dur ? ' · ' + fmtLong(dur) : ''}</div>${offline}</div>
    ${actBar(ids, { menu: 'plmenu', dl: false })}
    <div class="tl">${rowsHtml(ids, 'pl') || '<div class="empty">Плейлист пуст — добавьте треки через «…» → «В плейлист»</div>'}</div>`;
}
// ── Умные плейлисты: собираются сами по условиям (src/smart.js — общий с компьютером) ──
// Скачанный: в приложении для Android — на телефоне, на айфоне — на компьютере (айфон играет через него)
const smCtx = () => ({ tracks: L.tracks, order: L.order, isDl: (t, id) => (NATIVE ? !!DL.done[id] : !!t.file) });
const smAll = () => SMART.all(L.smart);
const smDef = id => SMART.find(L.smart, id);
const smIds = s => (s ? SMART.list(s, smCtx()) : []);
function smartSecHtml() {
  const tiles = smAll().map(s => {
    const ids = smIds(s), th = ids.map(id => L.tracks[id].thumb).find(u => thumb(u));
    return `<div class="pcard smart" data-sm="${esc(s.id)}"><i ${th ? bg(th) : ''}>${th ? '' : icon(s.ic || 'smart')}</i>${th ? `<span class="sm-badge">${icon(s.ic || 'smart')}</span>` : ''}<b>${esc(s.name)}</b><small class="pc-n">${tracksWord(ids.length)}</small><span class="pp" data-smplay="${esc(s.id)}" aria-label="Слушать">${icon('play')}</span></div>`;
  });
  tiles.push(`<button class="pcard smnew" data-a="smnew">${icon('plus')}<b>Свой умный плейлист</b></button>`);
  return sec('Умные плейлисты', `<div class="pcards">${tiles.join('')}</div>`, '', 'Собираются сами и обновляются на ходу');
}
function smartScreenHtml(sc) {
  const s = smDef(sc.id);
  if (!s) return '<div class="empty">Умный плейлист удалён</div>';
  sc.title = s.name; $('#title').textContent = s.name;
  const ids = smIds(s), dur = ids.reduce((x, id) => x + (L.tracks[id].duration || 0), 0);
  return `<div class="hero">${collage(ids)}<h1>${esc(s.name)}</h1><div class="sub">Умный плейлист · ${tracksWord(ids.length)}${dur ? ' · ' + fmtLong(dur) : ''}</div><div class="sub sm-desc">${esc(SMART.describe(s))}</div></div>
    ${actBar(ids, { menu: 'smmenu' })}
    <div class="tl">${rowsHtml(ids, 'sm') || `<div class="empty">${esc(s.empty || 'Пока пусто — сюда сами попадут треки, которые подходят под условия')}</div>`}</div>`;
}
function smMenu(id) {
  const s = smDef(id); if (!s) return;
  const ids = smIds(s), nDl = NATIVE ? ids.filter(x => DL.done[x]).length : 0;
  const box = sheet(`<div class="sh-title">${esc(s.name)}</div>` + shIt('edit', 'edit', 'Изменить условия')
    + (NATIVE && nDl < ids.length ? shIt('dl', 'down', `Скачать на телефон · ${tracksWord(ids.length - nDl)}`) : '')
    + (ids.length ? shIt('queue', 'queue', 'Добавить в очередь') + shIt('save', 'list', 'Сохранить как обычный плейлист') : '')
    + (s.builtin ? (s.changed ? shIt('reset', 'sync', 'Вернуть как было') : '') : shIt('del', 'x', 'Удалить умный плейлист', 'danger')));
  box.onclick = async e => {
    const k = e.target.closest('[data-s]')?.dataset.s; if (!k) return;
    closeSheet();
    try {
      if (k === 'edit') smEdit(s);
      else if (k === 'dl') await download(ids);
      else if (k === 'queue') { Q.ids.push(...ids); baseSync(); if (Q.idx < 0) { Q.idx = 0; load(true); } else { syncQ(); saveQ(); } toast(`В очереди: +${tracksWord(ids.length)}`); }
      else if (k === 'save') { const name = prompt('Название плейлиста', s.name); if (!name || !name.trim()) return; replacePl(await api('playlist:create', name.trim(), ids)); toast('Плейлист сохранён — он больше не меняется сам'); }
      else if (k === 'reset') { await api('smart:delete', s.id); L.smart = (L.smart || []).filter(x => x.id !== s.id); render(); toast('Условия — как у готового плейлиста'); }
      else if (k === 'del') {
        if (!confirm(`Удалить умный плейлист «${s.name}»? Треки останутся в библиотеке.`)) return;
        await api('smart:delete', s.id); L.smart = (L.smart || []).filter(x => x.id !== s.id);
        if (cur().kind === 'smart' && cur().id === s.id) back(); else render();
        toast('Умный плейлист удалён');
      }
    } catch (err) { toast(err.message, 'error'); }
  };
}
// Редактор условий — отдельный экран; sc.st — что правим (сохраняется кнопкой, «назад» — без изменений)
function smEdit(s) {
  const st = s ? { ...SMART.clean(s), id: s.id } : { ...SMART.clean({ name: 'Мой умный плейлист', rules: [SMART.newRule('artist')] }), id: '' };
  go({ kind: 'smed', title: !s ? 'Новый умный плейлист' : s.builtin ? 'Условия' : 'Изменить плейлист', st, builtin: !!(s && s.builtin) });
}
const smOpt = (v, n, on) => `<option value="${esc(String(v))}"${on ? ' selected' : ''}>${esc(n)}</option>`;
function smRuleHtml(r, i, srcs) {
  const F = SMART.FIELDS[r.f];
  let val = '';
  if (F.val === 'text') val = `<input data-rv value="${esc(r.v || '')}" maxlength="100" autocomplete="off" placeholder="${r.f === 'artist' ? 'Имя исполнителя' : 'Слово из названия'}"${r.f === 'artist' ? ' list="smArts"' : ''}>`;
  else if (F.val === 'year') val = `<input data-rv type="number" inputmode="numeric" min="1900" max="2100" value="${esc(r.v || '')}" placeholder="${new Date().getFullYear()}"><span class="smu">год</span>`;
  else if (F.val === 'num') val = `<input data-rv type="number" inputmode="numeric" min="0" value="${esc(r.v || 0)}"><span class="smu">раз</span>`;
  else if (F.val === 'min') val = `<input data-rv type="number" inputmode="numeric" min="0" max="600" value="${esc(r.v || '')}" placeholder="3"><span class="smu">мин</span>`;
  else if (F.val === 'days' && r.op !== 'never') {
    const ns = SMART.PERIODS.map(p => p[0]); if (r.v && !ns.includes(r.v)) ns.push(r.v);
    val = `<select data-rv>${ns.sort((a, b) => a - b).map(n => smOpt(n, SMART.periodLabel(n, r.op), n === r.v)).join('')}</select>`;
  } else if (F.val === 'source') val = `<select data-rv>${[...new Set([...(r.v ? [r.v] : []), ...srcs])].map(x => smOpt(x, x, x === r.v)).join('')}</select>`;
  return `<div class="smr" data-ri="${i}"><div class="smr-l"><select data-rf>${SMART.FIELD_KEYS.map(k => smOpt(k, SMART.FIELDS[k].name, k === r.f)).join('')}</select>
    <select data-rop>${F.ops.map(([k, n]) => smOpt(k, n, k === r.op)).join('')}</select></div>${val ? `<div class="smr-v">${val}</div>` : ''}<button class="ib" data-a="smrm" aria-label="Убрать условие">${icon('x')}</button></div>`;
}
const smRulesHtml = (st, srcs) => (st.rules.length ? st.rules.map((r, i) => smRuleHtml(r, i, srcs)).join('') : '<div class="sub">Без условий — подходят все треки библиотеки</div>');
function smEditHtml(sc) {
  const st = sc.st, srcs = SMART.sources(L.tracks), by = new Map();
  for (const id of L.order) { const t = L.tracks[id]; if (t && t.artist) for (const p of splitArtists(t.artist)) { const k = p.name.toLowerCase(), o = by.get(k) || { n: 0, name: p.name }; o.n++; by.set(k, o); } }
  const arts = [...by.values()].sort((a, b) => b.n - a.n).slice(0, 300);
  return `<div class="smed">
    <div class="sub">Треки подбираются сами — список обновляется, когда вы слушаете, лайкаете или добавляете музыку${sc.builtin ? '. Готовые условия вернёт «…» → «Вернуть как было»' : ''}</div>
    <label class="fl"><span>Название</span><input id="smName" value="${esc(st.name)}" maxlength="80" autocomplete="off"></label>
    <label class="fl"><span>Подходят треки, где</span><select id="smMatch">${smOpt('all', 'все условия', st.match === 'all')}${smOpt('any', 'хотя бы одно из условий', st.match === 'any')}</select></label>
    <div id="smRules">${smRulesHtml(st, srcs)}</div>
    <button class="btn" data-a="smadd"${st.rules.length >= SMART.MAX_RULES ? ' disabled' : ''}>${icon('plus')}Добавить условие</button>
    <label class="fl"><span>Порядок</span><select id="smSort">${SMART.SORTS.map(([k, n]) => smOpt(k, n, k === st.sort)).join('')}</select></label>
    <label class="fl"><span>Сколько треков</span><select id="smLimit">${SMART.LIMITS.map(n => smOpt(n, n ? `не больше ${n}` : 'все подходящие', n === st.limit)).join('')}</select></label>
    <div class="smc" id="smCount"></div>
    <button class="btn primary smsave" data-a="smsave">Сохранить</button>
    <datalist id="smArts">${arts.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist></div>`;
}
function smCount(sc) {
  const el = $('#smCount'); if (!el) return;
  const d = SMART.clean(sc.st);
  let t = `Подходит сейчас: ${tracksWord(smIds(d).length)}`;
  if (d.rules.some(r => r.f === 'year')) {
    const all = L.order.filter(id => L.tracks[id]), ny = all.filter(id => SMART.yearOf(L.tracks[id])).length;
    t += ` · год выхода известен у ${ny} из ${all.length}${ny < all.length ? ' — остальные узнаются в фоне' : ''}`;
  }
  el.textContent = t;
}
function smBind(sc) {
  const v = $('#view'), st = sc.st, srcs = SMART.sources(L.tracks);
  sc.repaint = () => { $('#smRules').innerHTML = smRulesHtml(st, srcs); const b = v.querySelector('[data-a="smadd"]'); if (b) b.disabled = st.rules.length >= SMART.MAX_RULES; smCount(sc); };
  sc.srcs = srcs;
  v.oninput = e => {
    const el = e.target, row = el.closest('.smr');
    if (row && el.hasAttribute('data-rv')) { const r = st.rules[+row.dataset.ri], F = SMART.FIELDS[r.f]; r.v = F.val === 'text' || F.val === 'source' ? el.value : +el.value || 0; }
    else if (el.id === 'smName') st.name = el.value;
    else return;
    smCount(sc);
  };
  v.onchange = e => {
    const el = e.target, row = el.closest('.smr');
    if (row && el.hasAttribute('data-rf')) { const r = SMART.newRule(el.value); if (r.f === 'source') r.v = srcs[0] || ''; st.rules[+row.dataset.ri] = r; return sc.repaint(); }
    if (row && el.hasAttribute('data-rop')) { const r = st.rules[+row.dataset.ri]; r.op = el.value; if (SMART.FIELDS[r.f].val === 'days' && !(r.v > 0)) r.v = 30; return sc.repaint(); }
    if (row && el.hasAttribute('data-rv')) return v.oninput(e);
    if (el.id === 'smMatch') st.match = el.value;
    else if (el.id === 'smSort') st.sort = el.value;
    else if (el.id === 'smLimit') st.limit = +el.value;
    else return;
    smCount(sc);
  };
  smCount(sc);
}
async function smSave(sc) {
  const saved = await api('smart:save', { ...SMART.clean(sc.st), ...(sc.st.id ? { id: sc.st.id } : {}) });
  if (!saved) throw new Error('Не получилось сохранить');
  const i = (L.smart = L.smart || []).findIndex(x => x.id === saved.id);
  if (i >= 0) L.smart[i] = saved; else L.smart.push(saved);
  S.stack.pop();
  if (cur().kind === 'smart' && cur().id === saved.id) render(true); else go({ kind: 'smart', id: saved.id });
  toast(sc.st.id ? 'Условия сохранены' : `Умный плейлист «${saved.name}» готов`);
}

function listScreenHtml(sc) {
  if (sc.loading) return `<div class="hero"><div class="hero-art ph"></div><h1>${esc(sc.title)}</h1><div class="sub">Загружаю…</div></div>${skRows()}`;
  if (sc.err) return `<div class="empty">${esc(sc.err)}</div>`;
  const dur = sc.ids.reduce((s, id) => s + (T(id)?.duration || 0), 0);
  const who = sc.artist ? `<div class="who" data-ar="${esc(sc.artist.id || '')}" data-name="${esc(sc.artist.name)}">${esc(sc.artist.name)}</div>` : '';
  const sub = [sc.sub, sc.ids.length > 1 ? tracksWord(sc.ids.length) : '', dur > 60 && sc.ids.length > 1 ? fmtLong(dur) : ''].filter(Boolean).join(' · ');
  const save = sc.mine ? '' : `<button class="ib" data-a="saveall" aria-label="Сохранить плейлистом">${icon('plus')}</button>`;
  return `<div class="hero">${collage(sc.ids, sc.cover)}<h1>${esc(sc.title)}</h1>${who}${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>
    ${actBar(sc.ids, { left: save })}
    <div class="tl">${rowsHtml(sc.ids, 'scr', null, { num: !!sc.album, noCover: !!sc.album && new Set(sc.ids.map(id => T(id)?.thumb)).size === 1 })}</div>`;
}

// ── Ссылка — в том же поле поиска: YouTube, SoundCloud, Spotify, TikTok… → одна большая карточка ──
let LK = null; // { input, loading, res, err }
const SRC_NAMES = [[/youtu\.?be/i, 'YouTube'], [/soundcloud|snd\.sc/i, 'SoundCloud'], [/spotify/i, 'Spotify'], [/tiktok/i, 'TikTok'], [/yandex/i, 'Яндекс Музыка'], [/(^|\.|\/)vk\.(com|ru)/i, 'VK'], [/deezer/i, 'Deezer'], [/apple\.com/i, 'Apple Music'], [/instagram/i, 'Instagram']];
const srcName = u => (SRC_NAMES.find(([re]) => re.test(u || '')) || [0, ''])[1];
async function openLink(input) {
  input = String(input || '').trim();
  const m = input.match(/https?:\/\/[^\s<>"']+/); if (m) input = m[0];
  if (!input) return;
  closeSheet(); if (!$('#player').hidden) closePlayer();
  S.tab = 'search'; S.stack = []; SR.q = ''; SR.seq++;
  srRecent(input);
  LK = { input, loading: true }; render(true);
  let next;
  try { next = { input, res: await api('link:resolve', input) }; } catch (e) { next = { input, err: e.message }; }
  if (!LK || LK.input !== input) return; // уже ищут другое
  LK = next;
  if (cur().kind === 'search') render();
}
function linkHtml() {
  if (LK.loading) return `<div class="lres"><div class="art ph"><span class="src">${esc(srcName(LK.input) || 'Ссылка')}</span></div><div class="body"><b>Открываю ссылку…</b><small>${NATIVE ? 'Смотрю, что по ней' : 'Компьютер разбирает ссылку'}</small><div class="spin" style="margin:16px auto 4px"></div></div></div>`;
  if (LK.err) return `<div class="empty"><b>Ссылка не открылась</b>${esc(LK.err)}</div>`;
  const r = LK.res, ids = remember(r.tracks || []);
  if (!ids.length) return '<div class="empty"><b>Пусто</b>По этой ссылке нет музыки</div>';
  const t0 = r.tracks[0], many = ids.length > 1 || r.kind === 'playlist' || r.kind === 'playlists';
  const cover = r.cover || t0.thumb, inLib = ids.every(id => L.tracks[id]);
  const album = many && t0.album && r.tracks.every(t => t.album === t0.album) && (!r.name || r.name === t0.album);
  const kind = r.kind === 'playlists' ? 'плейлисты' : album ? 'альбом' : many ? 'плейлист' : 'трек';
  const src = srcName(r.url || LK.input) || t0.source || '';
  const dur = r.tracks.reduce((x, t) => x + (t.duration || 0), 0);
  const sub = many ? [tracksWord(ids.length), dur > 60 ? fmtLong(dur) : ''].filter(Boolean).join(' · ') : [t0.artist, t0.duration ? fmt(t0.duration) : ''].filter(Boolean).join(' · ');
  lists.lk = ids;
  const pl = many && r.kind !== 'search';
  return `<div class="lres"><div class="art${thumb(cover) ? '' : ' ph'}" ${bg(cover)}><span class="src">${esc([src, kind].filter(Boolean).join(' · '))}</span></div>
    <div class="body"><b>${esc(many ? r.name || t0.album || 'Плейлист' : t0.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}
      <div class="acts${pl ? ' three' : ''}"><button class="pri" data-a="lkplay">${icon('play')}Слушать</button>
      ${inLib ? `<button class="done" data-a="lkin">${icon('check')}В библиотеке</button>` : `<button data-a="lkadd">${icon('plus')}${many ? 'Всё в библиотеку' : 'В библиотеку'}</button>`}
      ${pl ? `<button data-a="lkpl">${icon('list')}Плейлистом</button>` : ''}</div></div></div>
    ${many ? `<div class="tl">${rowsHtml(ids, 'lk')}</div>` : ''}`;
}
async function addToLib(tracks, asPlaylist, name) {
  if (tracks.some(t => t && String(t.id).startsWith('lbxgift-'))) throw new Error('Чтобы добавить песни из вложения, откройте его и нажмите «Сохранить плейлист».');
  const res = LK && LK.res;
  const r = await api('link:add', { resolved: { name, tracks, ...(asPlaylist && res ? { cover: res.cover, url: res.url, playlists: res.playlists } : {}) }, asPlaylist });
  r.tracks.forEach(t => { L.tracks[t.id] = t; tmp.delete(t.id); });
  if (r.order) L.order = r.order;
  for (const p of [r.playlist, ...(r.playlists || [])].filter(Boolean)) { const i = L.playlists.findIndex(x => x.id === p.id); if (i >= 0) L.playlists[i] = p; else L.playlists.push(p); }
  return r;
}
async function ensureInLib(id) {
  if (L.tracks[id]) return L.tracks[id];
  if (String(id).startsWith('lbxgift-')) { toast('Чтобы добавить эту песню, откройте вложение и нажмите «Сохранить плейлист».'); return null; }
  const t = tmp.get(id); if (!t) return null;
  await addToLib([t], false); return L.tracks[id];
}

// ── Поиск: песни и исполнители (каталог Deezer на компьютере), по строчке из песни, YouTube; свои треки — сразу ──
const SR = { q: '', chip: 'all', seq: 0, d: {}, recent: [] }; // d[раздел]: undefined — ищу, { err } — ошибка
try { SR.recent = JSON.parse(localStorage.getItem('lbx.sq') || '[]').slice(0, 8); } catch { }
const SR_CHIPS = [['all', 'Всё'], ['songs', 'Песни'], ['artists', 'Исполнители'], ['lyr', 'По словам'], ['yt', 'YouTube']];
const AL_TYPE = { album: 'Альбом', single: 'Сингл', ep: 'EP', compile: 'Сборник' };
const srRecent = q => { SR.recent = [q, ...SR.recent.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8); try { localStorage.setItem('lbx.sq', JSON.stringify(SR.recent)); } catch { } };
const isLink = s => /^https?:\/\//i.test(s) || /^(www\.|m\.)?[\w-]+(\.[\w-]+)*\.(com|ru|be|me|tv|ly|fm|net|org|io|app|co|to|cc|su)\/\S*$/i.test(s);
const nrm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const fansText = n => n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',').replace(/,0$/, '')} млн поклонников` : n >= 1e3 ? `${Math.round(n / 1e3)} тыс. поклонников` : `${n} ${word(n, 'поклонник', 'поклонника', 'поклонников')}`;
function libFind(q, n = 50) {
  const w = nrm(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean); if (!w.length) return [];
  return L.order.filter(id => { const t = L.tracks[id]; return t && w.every(x => nrm(`${t.title} ${t.artist} ${t.album || ''}`).includes(x)); }).slice(0, n);
}
// Одна и та же запись с разных альбомов (альбом, сборник) — один раз: то же название и исполнитель, длина ±3 с
// Повторы: та же песня того же исполнителя (anyLen — у исполнителя в «Популярном» одно название — один раз,
// даже если записи разной длины; «Song» и «Song (Live)» остаются обе)
function dedupe(ids, anyLen) {
  const seen = [];
  return ids.filter(id => {
    const t = T(id); if (!t) return false;
    const k = nrm(`${t.artist}|${t.title}`), d = t.duration || 0;
    if (seen.some(x => x.k === k && (anyLen || Math.abs(x.d - d) <= 3))) return false;
    seen.push({ k, d }); return true;
  });
}
function runSearch(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim(); if (!q) return;
  if (isLink(q) || /https?:\/\/\S/i.test(q)) return openLink(q); // ссылка (или текст со ссылкой из «Поделиться»)
  LK = null; srRecent(q);
  const seq = ++SR.seq; Object.assign(SR, { q, chip: 'all', d: {} });
  const got = (k, p) => p.then(v => v, e => ({ err: e.message })).then(v => { if (seq !== SR.seq) return; SR.d[k] = v; paintSearch(); });
  got('artists', api('search:artists', q, 8));
  got('songs', api('search:songs', q, 40).then(l => dedupe(remember(l))));
  got('yt', api('search:youtube', q, 15).then(remember));
  if (q.split(' ').length >= 3) got('lyr', api('search:lyrics', q).then(r => ({ via: r.via, ids: remember(r.tracks || []), hits: r.hits || {} })));
  else SR.d.lyr = { short: true, ids: [] };
  // Строчка из песни своей библиотеки (по уже загруженным текстам)
  if (q.length >= 5 && q.includes(' ')) got('loc', api('search:local', q).catch(() => []));
  else SR.d.loc = [];
  if (cur().kind === 'search') render(true);
}
function paintSearch() { const el = $('#srRes'); if (el && cur().kind === 'search') el.innerHTML = searchRes(); }
const artistCard = a => `<div class="card" data-ar="${esc(a.id)}" data-name="${esc(a.name)}"><div class="c-cover round" ${bg(a.picture)}></div><div class="c-title">${esc(a.name)}</div><div class="c-sub">${a.fans ? fansText(a.fans) : ''}</div></div>`;
function searchHtml() {
  const val = LK ? LK.input : SR.q;
  const chips = !LK && SR.q ? `<div class="chips">${SR_CHIPS.map(([k, n]) => `<button class="chip${SR.chip === k ? ' on' : ''}" data-sc="${k}">${n}</button>`).join('')}</div>` : '';
  return `<div id="netSlot">${netHtml()}</div>
    <form id="srForm" class="search${LK ? ' lnk' : ''}" action="#">${icon(LK ? 'link' : 'search')}<input id="sq" type="search" enterkeyhint="search" placeholder="Песня, исполнитель или ссылка" value="${esc(val)}" autocomplete="off" autocapitalize="off" spellcheck="false">${val ? `<button type="button" class="ib x" data-a="srx" aria-label="Очистить">${icon('x')}</button>` : ''}</form>
    ${chips}<div id="srRes">${LK ? linkHtml() : searchRes()}</div>`;
}
// Лучшее совпадение: исполнитель, если запрос — его имя
function bestArtist() {
  const ar = Array.isArray(SR.d.artists) ? SR.d.artists[0] : null, q = nrmA(SR.q);
  return ar && q && (nrmA(ar.name) === q || (q.length >= 4 && nrmA(ar.name).startsWith(q))) ? ar : null;
}
// ── Ссылка в буфере обмена: большая плашка «Открыть» (на Android — не читая буфер, пока не нажали) ──
const CLIP = { info: null, seen: '' };
try { CLIP.seen = localStorage.getItem('lbx.clipSeen') || ''; } catch { }
const clipKey = i => String((i && (i.at || i.text)) || '');
function clipHtml() {
  const i = CLIP.info;
  if (!NATIVE) return `<button class="pastebtn" data-a="clipgo">${icon('clip')}Вставить из буфера</button>`;
  if (i && i.has && i.url && clipKey(i) !== CLIP.seen) {
    return `<div class="clip">${icon('link')}<div class="grow"><b>Ссылка из буфера</b><small>${esc(i.text ? i.text.replace(/^https?:\/\/(www\.|m\.)?/, '') : 'Откройте — покажу, что по ней')}</small></div><button class="go" data-a="clipgo">Открыть</button><button class="ib no" data-a="clipno" aria-label="Скрыть">${icon('x')}</button></div>`;
  }
  return i && i.has ? `<button class="pastebtn" data-a="clipgo">${icon('clip')}Вставить из буфера</button>` : '';
}
let clipBusy = false;
async function clipCheck() {
  if (!NATIVE || !NATIVE.clipInfo || cur().kind !== 'search' || LK || SR.q || clipBusy) return;
  clipBusy = true;
  try { CLIP.info = await NATIVE.clipInfo(); } catch { CLIP.info = null; }
  clipBusy = false;
  const el = $('#clipSlot'); if (el) el.innerHTML = clipHtml();
}
async function clipGo() {
  CLIP.seen = clipKey(CLIP.info); try { localStorage.setItem('lbx.clipSeen', CLIP.seen); } catch { }
  let tx = '';
  if (NATIVE) tx = String(await NATIVE.clipboard() || '').trim();
  else {
    try { tx = String(await navigator.clipboard.readText() || '').trim(); }
    catch { toast('Не получилось прочитать буфер — вставьте вручную (долгое нажатие → «Вставить»)'); $('#sq')?.focus(); return; }
  }
  if (!tx) return toast('Буфер обмена пуст');
  const m = tx.match(/https?:\/\/[^\s<>"']+/);
  if (m) return openLink(m[0]);
  const q = tx.replace(/\s+/g, ' ').slice(0, 200); $('#sq').value = q; runSearch(q);
}
// Раздел: n — сколько показать (во «Всё» — немного, с кнопкой «Все»)
function srBody(k, n = 100) {
  const d = SR.d[k];
  if (d === undefined) return '<div class="spin"></div>';
  if (d.err) return `<div class="sub">${esc(d.err)}</div>`;
  if (k === 'artists') return d.length ? `<div class="cards">${d.slice(0, n).map(artistCard).join('')}</div>` : '';
  if (k === 'lyr') {
    if (d.short) return '<div class="sub">Напишите строчку из песни — хотя бы три слова</div>';
    if (!d.ids.length) return '';
    return (d.via === 'youtube' ? '<div class="sub">Текст не нашёлся — вот видео с этой фразой</div>' : '')
      + `<div class="tl">${rowsHtml(d.ids.slice(0, n), 'sr-lyr', id => d.hits[id] && d.hits[id].snippet ? `«${d.hits[id].snippet.replace(/\s+/g, ' ').trim()}»` : '')}</div>`;
  }
  return d.length ? `<div class="tl">${rowsHtml(d.slice(0, n), 'sr-' + k)}</div>` : '';
}
const srHas = k => { const d = SR.d[k]; return !!d && !d.err && (k === 'lyr' ? d.ids.length > 0 : d.length > 0); };
function srSec(title, body, more) {
  return body ? `<div class="sec"><div class="sec-head"><div class="grow"><h2>${title}</h2></div>${more ? `<button class="more" data-sc="${more}">Все${icon('chevr')}</button>` : ''}</div>${body}</div>` : '';
}
const qWords = s => nrm(s).split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 1);
function nameLike() {
  const qw = qWords(SR.q); if (!qw.length || !Array.isArray(SR.d.songs)) return false;
  return SR.d.songs.slice(0, 6).some(id => { const t = T(id); if (!t) return false; const tw = new Set(qWords(`${t.artist} ${t.title}`)); return qw.filter(w => tw.has(w)).length >= Math.ceil(qw.length * 0.75); });
}
function lyrPhrase() {
  const d = SR.d.lyr, f = qWords(SR.q).join(' ');
  return d.ids.slice(0, 3).some(id => qWords(d.hits[id] && d.hits[id].snippet).join(' ').includes(f));
}
// Рекомендации на пустом поиске: понемногу из каждой подборки главной, чего ещё нет в библиотеке
function recIds() {
  const secs = (home && home.sections || []).map(x => remember(x.tracks).filter(id => !L.tracks[id])), out = [];
  for (let i = 0; out.length < 8 && secs.some(x => x.length > i); i++) for (const x of secs) { if (x[i] && !out.includes(x[i])) out.push(x[i]); if (out.length >= 8) break; }
  return out;
}
function searchRes() {
  if (!SR.q) {
    const clip = `<div id="clipSlot">${clipHtml()}</div>`;
    const recent = SR.recent.length ? `<div class="sec"><div class="sec-head"><div class="grow"><h2>Недавние запросы</h2></div><button class="more" data-a="srclear">Очистить</button></div>
      <div class="qchips">${SR.recent.slice(0, 14).map(q => `<button class="qchip" data-sq="${esc(q)}">${isLink(q) || /^https?:/i.test(q) ? icon('link') : ''}<b>${esc(q.replace(/^https?:\/\/(www\.|m\.)?/, ''))}</b></button>`).join('')}</div></div>` : '';
    const rec = recIds(), recSec = rec.length ? sec('Рекомендации', `<div class="tl">${rowsHtml(rec, 'rec')}</div>`) : '';
    return clip + (recent || recSec ? recent + recSec : '<div class="empty"><b>Что послушаем?</b>Песня, исполнитель, строчка из песни — или ссылка на YouTube, SoundCloud, Spotify, TikTok</div>');
  }
  const loading = ['artists', 'songs', 'yt', 'lyr'].some(k => SR.d[k] === undefined);
  const mine = libFind(SR.q);
  if (SR.chip !== 'all') {
    const k = SR.chip;
    return srBody(k) || (SR.d[k] === undefined ? '' : `<div class="empty">${k === 'lyr' && SR.d.lyr.short ? '' : 'Ничего не нашлось'}</div>`);
  }
  // Строчка из песни — тогда это главное. Но «исполнитель + название» тоже часто встречается в чужих текстах:
  // наверх — только если фраза нашлась в тексте, а среди песен нет такой, чьё имя и есть запрос
  const lyrTop = srHas('lyr') && SR.d.lyr.via === 'genius' && lyrPhrase() && !nameLike();
  const best = bestArtist();
  const loc = (Array.isArray(SR.d.loc) ? SR.d.loc : []).filter(x => L.tracks[x.id] && !mine.includes(x.id));
  const locLine = Object.fromEntries(loc.map(x => [x.id, x.line]));
  mine.push(...loc.map(x => x.id));
  const out = (best ? `<div class="best" data-ar="${esc(best.id)}" data-name="${esc(best.name)}"><i class="round" ${bg(best.picture)}></i><div class="grow"><b>${esc(best.name)}</b><small>Исполнитель${best.fans ? ' · ' + fansText(best.fans) : ''}</small></div></div>` : '')
    + (mine.length ? srSec('В библиотеке', `<div class="tl">${rowsHtml(mine.slice(0, 4), 'sr-lib', id => locLine[id] ? `«${locLine[id]}»` : '')}</div>`) : '')
    + (lyrTop ? srSec('По словам', srBody('lyr', 3), SR.d.lyr.ids.length > 3 && 'lyr') : '')
    + srSec('Исполнители', best ? (SR.d.artists.length > 1 ? `<div class="cards">${SR.d.artists.slice(1, 9).map(artistCard).join('')}</div>` : '') : srBody('artists', 8))
    + srSec('Песни', srBody('songs', 6), srHas('songs') && SR.d.songs.length > 6 && 'songs')
    + (!lyrTop && srHas('lyr') && (SR.d.lyr.via !== 'genius' || lyrPhrase()) ? srSec('По словам', srBody('lyr', 3), SR.d.lyr.ids.length > 3 && 'lyr') : '')
    + srSec('YouTube', srBody('yt', 4), srHas('yt') && SR.d.yt.length > 4 && 'yt');
  if (loading || mine.length || ['artists', 'songs', 'yt', 'lyr'].some(srHas)) return out;
  const err = ['songs', 'artists', 'yt'].map(k => SR.d[k] && SR.d[k].err).find(Boolean);
  return `<div class="empty"><b>Ничего не нашлось</b>${err ? esc(err) : 'Попробуйте написать иначе'}</div>`;
}

// Исполнитель: популярное, альбомы, похожие; альбом и «Похожие на …» — обычный экран списка
// Исполнители трека по одному (как VER.splitArtists в src/versions.js): «Kai Angel, 9mice» → два имени;
// pair — «A & B» целиком (может быть дуэтом — компьютер проверит по каталогу)
const ART_SEP = /(\s*(?:,|;|\s\/\s|\s[xх×]\s|\s(?:feat|ft)\.?\s|\sfeaturing\s|\swith\s|\s&\s|\sи\s|\sand\s)\s*)/i;
function splitArtists(str) {
  const bits = String(str || '').replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim().split(ART_SEP);
  const out = [];
  for (let i = 0; i < bits.length; i += 2) {
    const name = bits[i].trim(), sep = bits[i + 1] || '';
    if (!name) { if (out.length) out[out.length - 1].sep += sep; continue; }
    out.push({ name, sep: sep.trim() === ',' ? ', ' : sep ? ` ${sep.trim()} ` : '' });
  }
  if (out.length) out[out.length - 1].sep = '';
  const amp = x => /^\s*(&|и|and)\s*$/i.test(x || '');
  out.forEach((p, i) => {
    if (amp(p.sep) && out[i + 1]) p.pair = `${p.name}${p.sep}${out[i + 1].name}`;
    else if (i && amp(out[i - 1].sep)) p.pair = `${out[i - 1].name}${out[i - 1].sep}${p.name}`;
  });
  return out;
}
// Нажали на исполнителя трека: один — его страница; несколько — того, кого выбрали (i) или список на выбор
function openArtistPart(t, i = null) {
  const parts = splitArtists(t.artist);
  if (parts.length < 2) return openArtist(t.dzArtist || null, t.artist);
  if (i == null) {
    const box = sheet(`<div class="sh-title">Исполнители</div>` + parts.map((p, k) => shIt('ar', 'lib', esc(p.name), '', `data-ai="${k}"`)).join(''));
    box.onclick = e => { const b = e.target.closest('[data-ai]'); if (!b) return; closeSheet(); closePlayer(); openArtistPart(t, +b.dataset.ai); };
    return;
  }
  const p = parts[Math.max(0, Math.min(+i || 0, parts.length - 1))];
  openArtist(null, p.name, { whole: t.artist, pair: p.pair || '' });
}
// Исполнитель — как в Spotify: картинка во всю ширину, популярное, что из него у вас в библиотеке, альбомы,
// синглы, похожие. Нет в каталоге — профиль собирает компьютер/телефон по YouTube и SoundCloud (lib/webartist.js)
async function openArtist(id, name, part = null) {
  const sc = { kind: 'artist', title: name || 'Исполнитель', name: name || '', id: id || null, part, loading: true, ids: [], more: [], albums: [], related: [], n: 5 };
  go(sc);
  await loadArtist(sc);
}
async function loadArtist(sc) {
  sc.loading = true; sc.err = '';
  try {
    const r = await api('artist:get', sc.id ? { id: +sc.id, name: sc.name } : { name: sc.name, hint: artistHint(sc.name), ...(sc.part ? { part: true, whole: sc.part.whole, pair: sc.part.pair || '' } : {}) });
    Object.assign(sc, { a: r.artist, title: r.artist.name, ids: dedupe(remember(r.top), true), more: remember(r.more || []), albums: r.albums || [], related: r.related || [] });
  } catch (e) { sc.err = e.message; }
  sc.loading = false;
  if (cur() === sc) { const y = scrollY; render(); scrollTo(0, y); }
  if (sc.a) { artStats(sc); artPlays(sc); }
}
// Цифры исполнителя (lib/artstats.js): подписчики на всех площадках, слушатели за месяц, прослушивания песен
const repaint = sc => { if (cur() === sc) { const y = scrollY; render(); scrollTo(0, y); } };
async function artStats(sc) {
  const a = sc.a, h = artistHint(sc.name || a.name);
  const titles = [...new Set([...sc.ids.slice(0, 8).map(id => T(id)?.title).filter(Boolean), ...(h.titles || [])])].slice(0, 12);
  try { sc.stats = await api('artist:stats', { name: a.name, dz: a.web ? null : { id: a.id, fans: a.fans }, titles, yt: a.youtube || '', sc: [a.soundcloud, ...(h.sc || [])].filter(Boolean) }); }
  catch { sc.stats = { sources: [], total: 0, monthly: 0 }; }
  repaint(sc);
}
async function artPlays(sc) {
  sc.plays = sc.plays || {};
  const list = sc.ids.slice(0, Math.max(10, sc.n)).filter(id => !(id in sc.plays)).map(id => { const t = T(id); return t && { k: id, artist: t.artist || sc.a.name, title: t.title, duration: t.duration || 0 }; }).filter(Boolean);
  if (!list.length) return;
  sc.pwait = true; repaint(sc);
  try { Object.assign(sc.plays, await api('artist:plays', list)); } catch { }
  sc.pwait = false; repaint(sc);
}
const numShort = n => { const f = x => String(x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).replace('.', ','); return n >= 1e9 ? `${f(n / 1e9)} млрд` : n >= 1e6 ? `${f(n / 1e6)} млн` : n >= 1e3 ? `${f(n / 1e3)} тыс.` : String(Math.round(n || 0)); };
const playsNote = (sc, id) => { const v = sc.plays && sc.plays[id]; return v ? `▶ ${numShort(v.views)}${v.monthly ? ` · ${v.est ? '~' : '≈'}${numShort(v.monthly)} в месяц` : ''}` : ''; };
const AR_SORTS = [['pop', 'Популярные'], ['plays', 'Прослушивания'], ['month', 'За месяц']];
function arSorted(sc) {
  const ids = sc.ids.slice(), v = id => (sc.plays && sc.plays[id]) || null;
  if (sc.sort === 'plays') ids.sort((a, b) => (v(b)?.views ?? -1) - (v(a)?.views ?? -1));
  else if (sc.sort === 'month') ids.sort((a, b) => (v(b)?.monthly ?? -1) - (v(a)?.monthly ?? -1));
  return ids;
}
// Как он подписан в библиотеке («MORGENSHTERN», а каталог пишет «Morgenshtern») — так и показываем
function libName(name) {
  const n = nrmA(name), cnt = new Map();
  for (const id of L.order) { const t = L.tracks[id]; if (!t) continue; for (const p of artistParts(t.artist)) if (nrmA(p) === n) cnt.set(p, (cnt.get(p) || 0) + 1); }
  return [...cnt.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || name;
}
function libByArtist(...names) {
  const want = new Set(names.map(nrmA).filter(Boolean));
  if (!want.size) return [];
  return L.order.filter(id => { const t = L.tracks[id]; return t && (want.has(nrmA(t.artist)) || artistParts(t.artist).some(p => want.has(nrmA(p)))); });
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
// Картинка исполнителя не грузится (бывает у обложек SoundCloud) — берём обложку одной из его песен, нет — букву
function heroCheck(sc) {
  const el = $('.ar-hero .img'), a = sc.a;
  if (!el || !a || !a.picture || sc.picOk === a.picture) return;
  const cands = [a.picture, ...sc.ids.map(id => T(id)?.thumb)].filter((u, i, l) => u && l.indexOf(u) === i).slice(0, 5);
  const tryAt = i => {
    if (cur() !== sc) return;
    if (i >= cands.length) { a.picture = ''; render(); return; }
    const im = new Image();
    im.onload = () => { sc.picOk = a.picture = cands[i]; if (i && cur() === sc) { const y = scrollY; render(); scrollTo(0, y); } };
    im.onerror = () => tryAt(i + 1);
    im.src = thumb(cands[i]);
  };
  tryAt(0);
}
// Кадр YouTube 4:3 с чёрными полосами сверху и снизу (видео 16:9) — показываем без полос
const yt43 = u => /i\.ytimg\.com\/vi\/[\w-]{11}\/(hq|sd)?default\.jpg/.test(u || '');
// Откуда собран профиль не из каталога
const webSrc = a => a.youtube && a.soundcloud ? 'Профиль с YouTube и SoundCloud' : a.soundcloud ? 'Профиль с SoundCloud' : a.youtube ? 'Профиль с YouTube' : 'Песни с YouTube и SoundCloud';

const subsText = n => fansText(n).replace(/поклонник(а|ов)?/, m => ({ 'поклонник': 'подписчик', 'поклонника': 'подписчика', 'поклонников': 'подписчиков' }[m])) + ' на YouTube';
const artistIds = sc => sc.ids.length ? sc.ids : libByArtist(sc.name, sc.a?.name);
function artistHtml(sc) {
  const a = sc.a || { name: sc.name || sc.title, picture: '' };
  const pic = thumb(a.picture);
  const hero = `<div class="ar-hero${pic ? '' : ' nopic'}"><div class="img${yt43(a.picture) ? ' yt43' : ''}"${pic ? ` style="background-image:url('${pic}')"` : ''}>${pic ? '' : esc((a.name || '?').trim().charAt(0).toUpperCase())}</div><h1>${esc(libName(a.name))}</h1></div>`;
  const mine = libByArtist(sc.name, a.name);
  const mineSec = mine.length ? sec(`В вашей библиотеке · ${mine.length}`, `<div class="tl">${rowsHtml(mine.slice(0, 5), 'armine')}</div>`, mine.length > 5 && 'armine') : '';
  if (sc.loading) return hero + `<div class="ar-sub">Загружаю…</div>${mineSec}${skRows(5)}`;
  if (sc.err && !mine.length) return hero + `<div class="empty">${esc(sc.err)}<br><br><button class="btn" data-a="arretry">Ещё раз</button></div>`;
  const kinds = { album: sc.albums.filter(x => x.type === 'album'), single: sc.albums.filter(x => x.type === 'single' || x.type === 'ep'), compile: sc.albums.filter(x => x.type === 'compile') };
  const alCards = list => `<div class="cards">${list.map(al => `<div class="card" data-al="${esc(al.id)}"><div class="c-cover" ${bg(al.cover)}></div><div class="c-title">${esc(al.title)}</div><div class="c-sub">${esc([al.year, AL_TYPE[al.type]].filter(Boolean).join(' · '))}</div></div>`).join('')}</div>`;
  const st = sc.stats;
  const stl = st ? [st.total ? `<b>${numShort(st.total)}</b> подписчиков на всех площадках` : '', st.monthly ? `<b>${numShort(st.monthly)}</b> слушателей за месяц${st.delta > 0 ? ` <i class="up">↑${numShort(st.delta)}</i>` : ''}` : ''].filter(Boolean) : [];
  const plat = st && st.sources.some(x => x.url) ? `<div class="ar-plat">${st.sources.filter(x => x.url).map(x => `<button class="pf pf-${x.k}" data-a="arlink" data-u="${esc(x.url)}"><i></i>${esc(x.label)}${x.n ? `<b>${numShort(x.n)}</b>` : ''}</button>`).join('')}</div>` : '';
  const subl = stl.length ? [] : [a.fans && (!a.web || a.fans >= 1000) ? (a.fansKind === 'youtube' ? subsText(a.fans) : fansText(a.fans)) : a.web ? webSrc(a) : '', sc.albums.length ? `${sc.albums.length} ${word(sc.albums.length, 'релиз', 'релиза', 'релизов')}` : ''].filter(Boolean);
  const ids = artistIds(sc);
  const act = `<div class="act">${a.id ? `<button class="pill" data-a="mix">${icon('wave')}Похожие</button>` : ''}<button class="ib" data-a="armenu" aria-label="Ещё">${icon('more')}</button><span class="grow"></span>${ids.length > 1 ? `<button class="ib" data-a="shuffleall" aria-label="Вперемешку">${icon('shuffle')}</button>` : ''}${ids.length ? `<button class="ib bigplay" data-a="playall" aria-label="Слушать">${icon('play')}</button>` : ''}</div>`;
  const sorts = Object.keys(sc.plays || {}).length > 2 ? `<div class="chips ar-sort">${AR_SORTS.map(([k, n]) => `<button class="chip${(sc.sort || 'pop') === k ? ' on' : ''}" data-a="arsort" data-v="${k}">${n}</button>`).join('')}</div>` : '';
  const top = sc.ids.length ? sec('Популярное', sorts + `<div class="tl">${rowsHtml(arSorted(sc).slice(0, sc.n), 'art', id => playsNote(sc, id), { num: true })}</div>`
    + (sc.ids.length > sc.n ? `<button class="showmore" data-a="armore">${sc.n < 10 ? 'Ещё' : `Все ${sc.ids.length}`}</button>` : sc.n > 5 ? '<button class="showmore" data-a="arless">Свернуть</button>' : '')) : '';
  return hero + (stl.length ? `<div class="ar-sub ar-stats">${stl.join(' · ')}</div>` : subl.length ? `<div class="ar-sub">${subl.join(' · ')}</div>` : '') + plat + act + top + mineSec
    + (kinds.album.length ? sec('Альбомы', alCards(kinds.album)) : '')
    + (kinds.single.length ? sec('Синглы и EP', alCards(kinds.single)) : '')
    + (sc.more.length ? sec('Ещё с YouTube: совместные, каверы', `<div class="tl">${rowsHtml(sc.more.slice(0, 5), 'arweb')}</div>`) : '')
    + (kinds.compile.length ? sec('Сборники', alCards(kinds.compile)) : '')
    + (sc.related.length ? sec('Похожие исполнители', `<div class="cards">${sc.related.map(artistCard).join('')}</div>`) : '')
    + (a.web ? `<div class="web-note">${sc.err ? esc(sc.err) + '. ' : ''}Этого исполнителя нет в музыкальном каталоге — песни собраны с YouTube и SoundCloud.</div>` : '');
}
function artistMenu(sc) {
  const a = sc.a || { name: sc.name };
  const ids = artistIds(sc).filter(id => !L.tracks[id]);
  const box = sheet(`<div class="sh-title">${esc(a.name)}</div>`
    + (ids.length ? shIt('addall', 'plus', `Добавить в библиотеку · ${tracksWord(ids.length)}`) : '')
    + (NATIVE && a.youtube ? shIt('yt', 'open', 'Канал на YouTube') : '')
    + (NATIVE && a.soundcloud ? shIt('sc', 'open', 'Страница на SoundCloud') : '')
    + shIt('search', 'search', 'Найти в поиске'));
  box.onclick = async e => {
    const k = e.target.closest('[data-s]')?.dataset.s; if (!k) return;
    closeSheet();
    try {
      if (k === 'addall') { await addToLib(ids.map(T), false); toast(`В библиотеке: ${tracksWord(ids.length)}`); render(); }
      else if (k === 'yt') NATIVE.open(a.youtube);
      else if (k === 'sc') NATIVE.open(a.soundcloud);
      else if (k === 'search') { S.tab = 'search'; S.stack = []; render(true); runSearch(a.name); }
    } catch (err) { toast(err.message, 'error'); }
  };
}
async function openList(title, load, extra = {}) {
  const sc = { kind: 'list', title, loading: true, ids: [], ...extra };
  go(sc);
  try { Object.assign(sc, await load()); } catch (e) { sc.err = e.message; }
  sc.loading = false; if (cur() === sc) render();
}
const openAlbum = id => openList('Альбом', async () => {
  const r = await api('album:get', +id), al = r.album || {};
  const who = al.artist ? al.artist.name : '';
  return { title: al.title || 'Альбом', artist: al.artist && al.artist.name ? al.artist : null, cover: al.cover, album: true, sub: [AL_TYPE[al.type], al.year].filter(Boolean).join(' · '), plName: who ? `${al.title} — ${who}` : al.title, ids: remember(r.tracks) };
});
const openMix = a => openList(`Похожие на ${a.name}`, async () => ({ ids: remember((await api('artist:mix', a.id)).tracks) }), { plName: `Похожие на ${a.name}`, cover: a.picture, sub: 'Подборка' });

// ── Плеер ──
const au = NATIVE ? NATIVE.audio : $('#au'); // в приложении — «как <audio>», а играет системный плеер
const Q = { ids: [], idx: -1, base: [], shuffle: false, repeat: 'off', ctx: '' };
// Очередь помнится после перезагрузки. Треки не из библиотеки (поиск, «Моя волна», подборки) — вместе с карточками
// (extra), как на компьютере: раньше они выбрасывались, и после перезагрузки такая очередь пропадала. Не больше
// 500 — но вместе с тем, что играет: раньше номер считался по полному списку, а список обрезался — и после перезагрузки
// длинной «Моей волны» играл не тот трек
const Q_MAX = 500;
let qExtra = [];
try {
  const d = JSON.parse(localStorage.getItem('lbx.q') || '{}');
  qExtra = Array.isArray(d.extra) ? d.extra.filter(t => t && typeof t.id === 'string' && /^[\w-]{1,64}$/.test(t.id)) : [];
  delete d.extra; Object.assign(Q, d);
  for (const t of qExtra) tmp.set(t.id, t);
} catch { }
const saveQ = () => {
  try {
    const ok = id => !!T(id), all = Q.ids.filter(ok), at = Q.ids.slice(0, Math.max(0, Q.idx)).filter(ok).length;
    const from = Math.max(0, Math.min(at - 100, all.length - Q_MAX)), ids = all.slice(from, from + Q_MAX);
    const extra = [...new Set(ids)].filter(id => !L.tracks[id] && tmp.has(id)).slice(0, 300).map(id => tmp.get(id));
    localStorage.setItem('lbx.q', JSON.stringify({ ids, idx: Math.min(at - from, Math.max(0, ids.length - 1)), shuffle: Q.shuffle, repeat: Q.repeat, extra }));
  } catch { }
};
// После загрузки библиотеки: из сохранённой очереди — то, что есть (удалённые, пока нас не было, убираем), номер
// играющего — с учётом убранных перед ним; компьютеру (или приложению) напоминаем треки не из библиотеки
function restoreQ() {
  const ok = id => !!T(id), before = Q.ids.slice(0, Math.max(0, Q.idx)).filter(ok).length;
  Q.ids = Q.ids.filter(ok); Q.idx = Math.min(before, Q.ids.length - 1);
  const extra = qExtra.filter(t => !L.tracks[t.id] && Q.ids.includes(t.id)); qExtra = [];
  if (extra.length) api('tracks:remember', extra).catch(() => { });
}
const shuffled = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0;[a[i], a[j]] = [a[j], a[i]]; } return a; };
let playedMarked = false;

// Сколько трек реально звучал — для «Истории» на компьютере (засчитывается от 30 с). Считаем по ходу самого звука:
// перемотка (скачок больше 5 с) и пауза не добавляют, а в фоне на заблокированном экране счёт не теряется
const LS = { id: null, sec: 0, c: 0 };
function listenFlush(keepalive = false) {
  if (LS.id && LS.sec >= 30) dayBump();
  if (LS.id && LS.sec >= 1 && NATIVE) api('track:listened', LS.id, Math.round(LS.sec), 'phone').catch(() => { });
  else if (LS.id && LS.sec >= 1) fetch('/api/call/track:listened', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([LS.id, Math.round(LS.sec)]), keepalive }).catch(() => { });
  LS.id = null; LS.sec = 0; LS.c = 0;
}
function listenStart(id) { listenFlush(); LS.id = id; }

// qGen — номер очереди: включили другой плейлист или волну — ответы, запрошенные для прежней (волна догрузилась,
// таймер пропуска после ошибки), к новой уже не применяются
let qGen = 0;
// Очередь изменили (добавили, убрали, очистили, переставили) — «по порядку» (Q.base) следом: иначе выключение
// перемешивания возвращало убранное и теряло добавленное. after — добавленные «следующими» (в Q.base — после текущего)
const countIds = a => a.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map());
function baseSync(after = []) {
  if (!Q.shuffle) { Q.base = [...Q.ids]; return; }
  // трек может стоять в очереди дважды («Сыграть следующим» у того, что играет) — считаем, сколько раз
  const need = countIds(Q.ids), seen = new Map();
  Q.base = Q.base.filter(id => { const n = (seen.get(id) || 0) + 1; seen.set(id, n); return n <= (need.get(id) || 0); });
  const have = countIds(Q.base), lack = id => (have.get(id) || 0) < (need.get(id) || 0), got = id => have.set(id, (have.get(id) || 0) + 1);
  let at = Q.base.indexOf(Q.ids[Q.idx]);
  for (const id of after) if (lack(id)) { Q.base.splice(at < 0 ? Q.base.length : ++at, 0, id); got(id); }
  for (const id of Q.ids) if (lack(id)) { Q.base.push(id); got(id); }
}
function playList(ids, start = 0, ctx = '') {
  ids = ids.filter(id => T(id));
  if (!ids.length) return;
  qGen++;
  // Listen is ephemeral: release old gift metadata when the user replaces its queue.
  const incomingIds = new Set(ids), coreTemps = window.LBX_BACKEND?.core?.tempTracks;
  for (const old of Q.ids) if (String(old).startsWith('lbxgift-') && !incomingIds.has(old)) { tmp.delete(old); coreTemps?.delete?.(old); }
  Q.base = [...ids]; Q.ctx = ctx;
  if (Q.shuffle) { const first = ids[start]; Q.ids = [first, ...shuffled(ids.filter((_, i) => i !== start))]; Q.idx = 0; }
  else { Q.ids = [...ids]; Q.idx = start; }
  load(true);
  if (NATIVE) setTimeout(bgHint, 2500);
}
function load(autoplay, reload = false) {
  // недоступные (без замены) пропускаем
  let k = Q.idx;
  while (k < Q.ids.length && (!T(Q.ids[k]) || isBad(T(Q.ids[k])))) k++; // и удалённые из библиотеки
  if (k >= Q.ids.length) { toast('В очереди нет доступных треков', 'error'); return; }
  Q.idx = k;
  const t = T(Q.ids[Q.idx]); if (!t) return;
  playedMarked = false; listenStart(t.id);
  api('lyrics:prefetch', [t.id, Q.ids[Q.idx + 1]].filter(Boolean), lyTrOn()).catch(() => { }); // текст — заранее
  if (NATIVE) { syncQ({ play: !!autoplay, reload }); renderNow(); saveQ(); return; }
  au.src = `/m/track/${t.id}.m4a`; // компьютер скачает и перекодирует, если надо — пока ждём, крутится значок
  if (autoplay) au.play().catch(e => { if (e.name === 'NotAllowedError') toast('Нажмите ▶, чтобы начать'); });
  renderNow(); saveQ();
}
// Приложение для Android: очередь живёт в системном плеере (играет и без окна) — после каждого изменения
// отправляем её туда целиком; тот же трек при этом не прерывается. Недоступные в очередь не попадают
let qSentAt = 0; // когда страница последний раз отправила очередь плееру (см. hooks.onSame)
function syncQ(o = {}) {
  if (!NATIVE || Q.idx < 0) return;
  qSentAt = Date.now();
  const keep = []; let idx = -1;
  Q.ids.forEach((id, i) => { if (i === Q.idx) { idx = keep.length; keep.push(id); } else if (T(id) && !isBad(T(id))) keep.push(id); });
  Q.ids = keep; Q.idx = idx;
  if (idx < 0 || !T(keep[idx])) return;
  NATIVE.queue(keep.map(T), idx, { repeat: Q.repeat, ctx: Q.ctx, ...o }).catch(e => toast(e.message, 'error'));
}
function prep(id) { if (NATIVE) return; if (id && T(id) && !isBad(T(id))) fetch('/api/prep/' + id).catch(() => { }); }
// auto — сам (доиграл или не включился). afterError — не включился: «повтор трека» его не повторяет (раньше включал тот
// же сломанный трек снова), а идёт дальше. play — включать ли следующий: стоял на паузе — следующий тоже на паузе
function next(auto, { afterError = false, play = true } = {}) {
  if (auto && Q.repeat === 'one' && !afterError) { au.currentTime = 0; au.play(); return; }
  if (Q.idx < Q.ids.length - 1) { Q.idx++; return load(play); }
  if (Q.repeat === 'all' && Q.ids.length) { Q.idx = 0; return load(play); }
  if (Q.ctx === 'wave') {
    const gen = qGen; // пока подбиралось, включили другое — его не трогаем
    return waveMore().then(ok => { if (ok && gen === qGen) { Q.idx++; load(play); } });
  }
  if (auto) { au.pause(); renderNow(); }
}
function prev(force) {
  if ((!force && au.currentTime > 4) || Q.idx <= 0) { au.currentTime = 0; return; }
  Q.idx--; load(true);
}
function toggle() {
  if (!au.src && Q.ids.length) return load(true);
  if (au.paused) au.play().catch(() => { }); else au.pause();
}

// Моя волна: похожие на любимые треки (компьютер подбирает через YouTube Music) + немного своих лайков
let waveBusy = null;
function waveSeeds() {
  if (Q.ids.length) return [...new Set(Q.ids.slice(-10).reverse())];
  const liked = L.order.filter(id => L.tracks[id]?.liked);
  const pool = liked.length >= 3 ? liked : L.order;
  return shuffled(pool.slice(0, 200)).slice(0, 3);
}
let waveGen = -1;
function waveMore() {
  if (waveBusy && waveGen === qGen) return waveBusy;
  const gen = waveGen = qGen;
  const p = waveBusy = (async () => {
    const list = await api('wave:more', { seeds: waveSeeds(), excludeIds: Q.ids, n: 10 });
    if (gen !== qGen || Q.ctx !== 'wave') return false; // пока подбиралась, включили плейлист — в него не подмешиваем
    const ids = remember(list);
    const mine = shuffled(L.order.filter(id => L.tracks[id]?.liked && !Q.ids.includes(id))).slice(0, 2);
    Q.ids.push(...shuffled([...ids, ...mine]));
    if (Q.idx >= 0) syncQ();
    return true;
  })().catch(e => { if (gen === qGen) toast('Волна: ' + e.message, 'error'); return false; }).finally(() => { if (waveBusy === p) waveBusy = null; });
  return p;
}
async function startWave() {
  toast('Подбираю волну…');
  const gen = ++qGen;
  Q.ids = []; Q.idx = -1; Q.ctx = 'wave'; Q.base = [];
  if (await waveMore() && gen === qGen) { Q.idx = 0; load(true); }
}

let errRow = 0; // сколько треков подряд не включилось
// Хочет ли слушатель, чтобы играло (▶ — да, ⏸ — нет). По au.paused после ошибки этого не понять: браузер ставит паузу
// сам, а ⏸ на уже стоящем после ошибки плеере события pause не даёт — поэтому ⏸ запоминаем и в самом вызове
let wantPlay = false;
au.addEventListener('play', () => { wantPlay = true; });
au.addEventListener('pause', () => { if (!au.error) wantPlay = false; });
{ const pause = au.pause; au.pause = function () { wantPlay = false; return pause.call(this); }; }
au.addEventListener('playing', () => {
  setWait(false); errRow = 0;
  prep(Q.ids[Q.idx + 1]); // следующий трек — заранее, чтобы переключился сразу
  if (Q.ctx === 'wave' && Q.ids.length - Q.idx - 1 <= 2) waveMore();
});
au.addEventListener('waiting', () => setWait(true));
au.addEventListener('loadstart', () => setWait(true));
au.addEventListener('play', renderPlayState);
au.addEventListener('pause', () => { setWait(false); renderPlayState(); });
au.addEventListener('ended', () => {
  const id = LS.id; listenFlush(); LS.id = id;
  if (!NATIVE && SLEEP.end) { SLEEP.end = false; sleepPaint(); return; } // таймер сна «до конца трека»
  next(true);
});
window.addEventListener('pagehide', () => listenFlush(true));
au.addEventListener('error', () => {
  setWait(false);
  if (!au.getAttribute('src') || !Q.ids.length) return;
  const t = T(Q.ids[Q.idx]);
  fetch('/api/prep/' + t.id).then(r => r.json()).then(d => toast(`${t.title}: ${d.error || 'не включился'}`, 'error')).catch(() => toast('Компьютер не отвечает', 'error'));
  if (++errRow >= 3) { errRow = 0; return toast('Три трека подряд не включились — остановил', 'error'); }
  const at = Q.idx, id = Q.ids[Q.idx], gen = qGen; // за 1,5 с сами переключили — лишний трек не пропускаем
  // Дальше — следующий; последний: с повтором очереди — первый (если он другой), в «Моей волне» — подобранные (как на
  // компьютере; раньше музыка тут вставала). Слушатель поставил паузу — следующий тоже без звука
  const more = () => Q.idx < Q.ids.length - 1 || (Q.repeat === 'all' && Q.ids.length > 1) || Q.ctx === 'wave';
  setTimeout(() => { if (gen === qGen && Q.idx === at && Q.ids[Q.idx] === id && more()) next(true, { afterError: true, play: wantPlay }); }, 1500);
});
// Длина в плеере: пока звук не загрузился — та, что знаем о треке (а не «0:00»)
const durShown = () => au.duration > 0 && isFinite(au.duration) ? au.duration : T(Q.ids[Q.idx])?.duration || 0;
au.addEventListener('durationchange', () => {
  $('#tDur').textContent = fmt(durShown()); posState();
  const t = L.tracks[Q.ids[Q.idx]], d = Math.round(au.duration); // нет длительности (списки SoundCloud) — запоминаем
  if (t && !t.duration && Number.isFinite(d) && d > 0) { t.duration = d; api('track:update', t.id, { duration: d }).catch(() => { }); }
});
au.addEventListener('timeupdate', () => {
  const d = durShown(), c = au.currentTime; // длину плеер телефона иногда сообщает позже — пока по данным трека
  if (!seeking && d) { seek.value = c / d * 1000; seek.style.setProperty('--v', c / d * 100 + '%'); }
  $('#tCur').textContent = fmt(c);
  $('.m-bar').style.width = d ? c / d * 100 + '%' : 0;
  const id = Q.ids[Q.idx];
  if (LS.id === id) { const dc = c - LS.c; if (dc > 0 && dc < 5) LS.sec += dc; }
  LS.c = c;
  if (!playedMarked && L.tracks[id] && (c > 30 || (d && c > d / 2))) { playedMarked = true; api('track:played', id).catch(() => { }); }
  if (!$('#plLy').hidden) lyTick();
});
const seek = $('#seek'); let seeking = false;
seek.addEventListener('input', () => { seeking = true; seek.style.setProperty('--v', seek.value / 10 + '%'); const d = durShown(); if (d) $('#tCur').textContent = fmt(seek.value / 1000 * d); });
seek.addEventListener('change', () => { seeking = false; const d = durShown(); if (d) au.currentTime = seek.value / 1000 * d; });

function setWait(on) { $('#mini').classList.toggle('wait', on); $('#bPlay').classList.toggle('wait', on); }
function renderPlayState() {
  const p = au.paused ? 'play' : 'pause';
  document.querySelectorAll('[data-p="toggle"]').forEach(b => { b.innerHTML = icon(p); });
  if (!NATIVE && 'mediaSession' in navigator) navigator.mediaSession.playbackState = au.paused ? 'paused' : 'playing';
}
// Фон в цвет обложки того, что играет (приглушённый — фон, а не пятно)
// Плеер — всегда в цвет обложки; верх остальных экранов — свечение цвета темы или (с «Цветом от обложки») тоже обложки
const TINT = { key: null, c: null, fail: null };
// Есть ли у обложки свой цвет: ярких пикселей почти нет (чёрно-белая, серая) — нет. Тогда свечение — цветом темы,
// а не запасным цветом визуалов (раньше в «Графите» такие обложки светились сиреневым)
function coverHasColor(img) {
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 24;
    const x = cv.getContext('2d'); x.drawImage(img, 0, 0, 24, 24);
    const d = x.getImageData(0, 0, 24, 24).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) { const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); if (mx >= 50 && (mx - mn) / mx >= 0.22) n++; }
    return n >= 18; // хотя бы 3 % картинки
  } catch { return false; }
}
// Прежний цвет держим, пока не посчитан новый (как на компьютере, src/app/look.js): раньше на каждом переключении
// свечение уходило в цвет темы и через долю секунды возвращалось — мигало дважды за переход
// Обложка не загрузилась (не было сети) — свечение цвета темы, а ту же обложку потом пробуем снова: при следующем
// обновлении экрана (не чаще раза в 10 с) и когда сеть вернулась. Раньше неудача запоминалась навсегда — цвета не было
// ни у этой песни, ни у следующих с той же обложкой (альбом)
function tintFrom(t) {
  const key = (t && t.thumb) || '';
  if (TINT.key === key) return;
  if (TINT.fail && TINT.fail.key === key && Date.now() - TINT.fail.at < 10e3) return;
  TINT.key = key;
  const src = thumb(key);
  if (!src || !window.LbxViz) { TINT.c = null; tintPaint(); return; }
  const img = new Image();
  img.onload = () => {
    if (TINT.key !== key) return;
    TINT.fail = null;
    const c = coverHasColor(img) ? LbxViz.vizPalette(img, LC['--accent'])[0] : null;
    TINT.c = /^#[0-9a-f]{6}$/i.test(c || '') ? c : null; tintPaint();
  };
  img.onerror = () => { if (TINT.key === key) { TINT.key = null; TINT.fail = { key, at: Date.now() }; TINT.c = null; tintPaint(); } };
  img.src = src;
}
window.addEventListener('online', () => { TINT.fail = null; if (TINT.key === null && Q.idx >= 0) tintFrom(T(Q.ids[Q.idx])); });
function tintPaint() {
  const r = document.documentElement.style, deep = c => rgbHex(hexRgb(c).map(x => x * .4));
  r.setProperty('--ptint', TINT.c ? deep(TINT.c) : mixHex(LC['--pbg'], LC['--accent'], .3));
  r.setProperty('--tint', LOOK.cover && TINT.c ? (LOOK.mode === 'light' ? mixHex(LC['--bg'], TINT.c, .22) : deep(TINT.c)) : LC['--theme-tint']);
}
function renderNow() {
  const t = T(Q.ids[Q.idx]);
  $('#mini').hidden = !t; document.body.classList.toggle('has-mini', !!t);
  tintFrom(t);
  if (!t) return;
  $('.m-cover').style.backgroundImage = thumb(t.thumb) ? `url('${thumb(t.thumb)}')` : '';
  $('.m-cover').classList.toggle('ph', !thumb(t.thumb));
  $('.m-text b').textContent = t.title; $('.m-text small').textContent = t.artist || t.source || '';
  $('#plCover').style.backgroundImage = thumb(t.thumb) ? `url('${thumb(t.thumb)}')` : '';
  $('#plCover').classList.toggle('ph', !thumb(t.thumb));
  $('#plTitle').textContent = t.title; $('#plArtist').textContent = t.artist || t.source || '';
  $('#tDur').textContent = fmt(durShown());
  $('#plLike').classList.toggle('on', !!t.liked); $('#plLike').innerHTML = icon(t.liked ? 'heart-f' : 'heart');
  sleepPaint();
  $('#bShuf').classList.toggle('on', Q.shuffle);
  $('#bRep').classList.toggle('on', Q.repeat !== 'off'); $('#bRep').classList.toggle('one', Q.repeat === 'one');
  document.querySelectorAll('.tr').forEach(el => el.classList.toggle('now', el.dataset.id === t.id));
  renderPlayState(); mediaMeta(t);
  if (!$('#plLy').hidden) loadLyrics(t.id);
  if (!$('#player').hidden) pvSync();
}

// Экран блокировки и Пункт управления
function mediaMeta(t) {
  if (NATIVE || !('mediaSession' in navigator)) return; // в приложении экран блокировки ведёт системный плеер
  const art = thumb(t.thumb) ? [{ src: location.origin + thumb(t.thumb), sizes: '512x512', type: 'image/jpeg' }] : [];
  navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || '', album: t.album || 'Linkbox', artwork: art });
}
function posState() {
  if (NATIVE || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !isFinite(au.duration)) return;
  try { navigator.mediaSession.setPositionState({ duration: au.duration, position: Math.min(au.currentTime, au.duration), playbackRate: au.playbackRate || 1 }); } catch { }
}
if (!NATIVE && 'mediaSession' in navigator) {
  const ms = navigator.mediaSession, h = (a, f) => { try { ms.setActionHandler(a, f); } catch { } };
  h('play', () => au.play()); h('pause', () => au.pause());
  h('nexttrack', () => next()); h('previoustrack', () => prev());
  h('seekto', e => { au.currentTime = e.seekTime; posState(); });
  au.addEventListener('seeked', posState); au.addEventListener('play', posState);
}

// Полноэкранный плеер
// закрыли и тут же открыли снова — отложенное «спрятать» от закрытия не должно сработать (плеер пропадал)
let plHideT = 0;
function openPlayer() { clearTimeout(plHideT); const p = $('#player'); p.hidden = false; p.classList.add('hide'); requestAnimationFrame(() => requestAnimationFrame(() => p.classList.remove('hide'))); renderNow(); }
function closePlayer() { const p = $('#player'); p.classList.add('hide'); clearTimeout(plHideT); plHideT = setTimeout(() => { p.hidden = true; pvSync(); }, 280); }

// ── Визуалы под музыку (общие с компьютером: /viz.js) ──
// Звук айфона в Web Audio не пускаем — иначе с заблокированным экраном музыка замолкает.
// Поэтому спектр трека заранее считает компьютер (/api/viz/<id>), а телефон рисует его по времени песни
const PV = { viz: null, data: new Map(), want: null, mode: 'ring', scale: 1, retry: 0, palFor: null };
const PV_MODES = ['ring', 'aura', 'waves', 'off'], PV_NAMES = { ring: 'Визуалы: кольцо', aura: 'Визуалы: сияние', waves: 'Визуалы: волны', off: 'Визуалы выключены' };
try { const m = localStorage.getItem('lbxViz'); if (PV_MODES.includes(m)) PV.mode = m; } catch { }
function pvInit() {
  if (PV.viz || !window.LbxViz) return PV.viz;
  const cover = $('#plCover');
  PV.viz = new LbxViz.Visualizer($('#plViz'), {
    maxDpr: 2,
    paused: () => au.paused,
    anchor: () => {
      if (cover.hidden) return null;
      const r = cover.getBoundingClientRect(), c = PV.viz.rect;
      return r.width && c ? { x: r.left + r.width / 2 - c.left, y: r.top + r.height / 2 - c.top, size: cover.offsetWidth * PV.scale } : null;
    },
    floor: () => { const r = $('.pl-main').getBoundingClientRect(), c = PV.viz.rect; return c ? r.bottom - c.top : 0; }, // «Волны» — над названием, не под кнопками
    onFrame: v => { // обложка качается в такт басу, «кольцо» ещё и вращается
      if (cover.hidden) return;
      PV.scale = v.mode === 'ring' ? 1 + v.bass * 0.035 + v.glow * 0.012 : v.mode === 'aura' ? 1 + v.bass * 0.05 + v.glow * 0.015 : 1 + v.bass * 0.02;
      cover.style.transform = `scale(${PV.scale.toFixed(4)})` + (v.mode === 'ring' ? ` rotate(${v.spin.toFixed(2)}deg)` : '');
    },
  });
  return PV.viz;
}
function pvSync() {
  const pl = $('#player'), cover = $('#plCover'), m = PV.mode, v = pvInit();
  for (const x of PV_MODES) pl.classList.toggle('vz-' + x, x === m);
  const run = v && !pl.hidden && m !== 'off' && !document.hidden;
  if (run) { v.lite = cover.hidden; if (v.mode !== m) v.setMode(m); pvLoad(); v.start(); }
  else if (v) v.stop();
  if (!run || cover.hidden) { cover.style.transform = ''; PV.scale = 1; }
}
// Спектр текущего трека (пока считается — только плавные цветные пятна)
async function pvLoad() {
  const id = Q.ids[Q.idx], v = PV.viz; if (!v || !id) return;
  pvPalette(T(id));
  if (PV.want === id) return;
  PV.want = id;
  if (NATIVE) return v.setSource(null); // звук у системного плеера, спектра нет — только цветные пятна по обложке
  const have = PV.data.get(id);
  if (have) return v.setSource(LbxViz.framesSource(have, () => au.currentTime));
  v.setSource(null);
  try {
    const r = await fetch('/api/viz/' + encodeURIComponent(id));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const b = new Uint8Array(await r.arrayBuffer());
    if (b.length < 10 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'LBV1') throw new Error('не тот формат');
    const fps = b[4], nb = b[5], frames = new DataView(b.buffer, b.byteOffset, 10).getUint32(6, true);
    const d = { fps, nb, frames, bands: b.subarray(10, 10 + frames * nb), beats: b.subarray(10 + frames * nb, 10 + frames * nb + frames) };
    PV.data.set(id, d); if (PV.data.size > 6) PV.data.delete(PV.data.keys().next().value);
    if (PV.want === id && PV.viz) PV.viz.setSource(LbxViz.framesSource(d, () => au.currentTime));
  } catch {
    if (PV.want !== id) return;
    PV.want = null; clearTimeout(PV.retry); // трек ещё качается на компьютер — попробуем позже
    PV.retry = setTimeout(() => { if (!$('#player').hidden && Q.ids[Q.idx] === id) pvSync(); }, 15000);
  }
}
// Цвета — из обложки
function pvPalette(t) {
  const v = PV.viz, key = t?.thumb || ''; if (!v || PV.palFor === key) return;
  PV.palFor = key;
  const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const set = img => { if (PV.palFor === key) v.setPalette(LbxViz.vizPalette(img, acc)); };
  if (!thumb(key)) return set(null);
  const img = new Image(); img.onload = () => set(img); img.onerror = () => set(null); img.src = thumb(key);
}
function pvNextMode() {
  PV.mode = PV_MODES[(PV_MODES.indexOf(PV.mode) + 1) % PV_MODES.length];
  try { localStorage.setItem('lbxViz', PV.mode); } catch { }
  toast(PV_NAMES[PV.mode]); pvSync();
}
document.addEventListener('visibilitychange', () => pvSync());
// Свайп влево/вправо по обложке и мини-плееру — следующий/предыдущий трек
function swipeNav(el, moveEl = el) {
  let x0 = null, y0 = 0, horiz = false;
  el.addEventListener('touchstart', e => { const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; horiz = false; }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (x0 == null) return;
    const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
    if (!horiz && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) horiz = true;
    if (horiz) { moveEl.style.transition = 'none'; moveEl.style.transform = `translateX(${dx * 0.7}px)`; moveEl.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 500)); }
  }, { passive: true });
  const end = e => {
    if (x0 == null) return;
    const dx = (e.changedTouches[0] || {}).clientX - x0; x0 = null;
    moveEl.style.transition = 'transform .2s ease, opacity .2s ease'; moveEl.style.transform = ''; moveEl.style.opacity = '';
    if (horiz && Math.abs(dx) > 70) { el.dataset.swiped = Date.now(); if (dx < 0) next(); else prev(true); }
  };
  el.addEventListener('touchend', end, { passive: true });
  el.addEventListener('touchcancel', end, { passive: true });
}
swipeNav($('#plCover'), $('.pl-main'));
swipeNav($('#mini'));
const justSwiped = el => el && Date.now() - (+el.dataset.swiped || 0) < 500;
// Свайп вниз — закрыть
{ let y0 = null; const p = $('#player');
  p.addEventListener('touchstart', e => { y0 = e.target.closest('#seek, .pl-ly, #plCover') ? null : e.touches[0].clientY; }, { passive: true });
  p.addEventListener('touchend', e => { if (y0 != null && e.changedTouches[0].clientY - y0 > 90) closePlayer(); y0 = null; }, { passive: true }); }

// Текст песни. Не нашёлся или не тот — можно найти другой, вставить свой или поправить найденный
// (свой хранится в треке и уходит на компьютер); найденным можно поделиться
// user — когда листали сами (3,5 с не прокручиваем к текущей строке); shown — чей текст на экране (перерисовка
// того же — без прыжка в начало); tr — перевод (кнопка «Перевод» под текстом, своя на этом телефоне)
// rev — номер текста на экране: перевод, запрошенный для прежнего текста (до правки или замены), не показываем
const LY = { id: null, d: null, cur: -1, user: 0, shown: null, tr: null, trBusy: null, rev: 0 };
const lyTrOn = () => localStorage.getItem('lyTr') === '1';
async function loadLyrics(id) {
  if (LY.id === id) return;
  LY.id = id; LY.d = null; LY.cur = -1; LY.tr = null; LY.rev++;
  const el = $('#plLy'); el.className = 'pl-ly'; el.innerHTML = '<p class="msg">Ищу текст…</p>';
  $('#lyMore').hidden = true;
  const rev = LY.rev; let d;
  try { d = await api('lyrics:get', id); } catch (e) { d = { error: e.message }; }
  if (LY.id !== id || LY.rev !== rev) return;
  LY.d = d; lyRender();
  if (NATIVE && !String(id).startsWith('lbxgift-') && (d?.via === 'local-whisper' || (!lyHas(d) && !d?.instrumental))) await asrRefresh(id, !lyHas(d), rev);
}
const ASR = { state: null, owner: '', error: '', active: null };
function asrControls(id) {
  if (!NATIVE || !id) return '';
  if (String(id).startsWith('lbxgift-')) return '<p class="page-note">Для распознавания сохраните плейлист и скачайте запись.</p>';
  const st = ASR.owner === id ? ASR.state : null;
  if (!st) return '<p class="page-note">Проверяю локальное распознавание…</p>';
  let hint = '', action = '', label = '';
  if (st.stage) { hint = (st.stage === 'install' ? 'Скачиваю модель' : st.id && st.id !== id ? 'Распознаётся другая запись' : 'Распознаю запись на телефоне') + ' · ' + Math.max(0,st.pct || 0) + '%'; action = 'asr-cancel'; label = 'Остановить'; }
  else if (!st.enabled || !st.ready) { hint = 'Whisper может разобрать слова из скачанной записи. Звук не покидает телефон.'; action = 'asr-setup'; label = st.ready ? 'Включить распознавание' : 'Настроить распознавание'; }
  else if (!st.local) { hint = 'Для распознавания нужна полная запись на телефоне.'; action = 'asr-audio'; label = 'Скачать трек'; }
  else { hint = 'Whisper · приблизительные таймкоды по фрагментам записи.'; action = 'asr-run'; label = 'Распознать на телефоне'; }
  return `<p class="page-note">${esc(ASR.error && ASR.owner === id ? ASR.error : hint)}</p><div class="ly-none-b"><button class="btn" data-ly="${action}">${label}</button>${st.enabled ? '<button class="btn" data-ly="asr-disable">Выключить</button>' : ''}</div>`;
}
async function asrRefresh(id, auto, rev = LY.rev) {
  let st; try { st = await api('lyrics:local-state', id); } catch (e) { if (LY.id === id && LY.rev === rev) { ASR.owner=id; ASR.state={}; ASR.error=e.message; lyRender(); } return; }
  if (id !== LY.id || rev !== LY.rev) return;
  if (ASR.owner !== id) ASR.error = ''; ASR.owner = id; ASR.state = st; lyRender();
  if (auto && st.local && st.enabled && st.ready && !st.stage && !lyHas(LY.d) && !LY.d?.instrumental) await asrRun(id);
}
async function asrRun(id) {
  if (ASR.active || id !== LY.id) return; const rev = LY.rev;
  ASR.active = id; ASR.error = ''; ASR.state = {...ASR.state, stage:'run', pct:0}; lyRender();
  try { const d = await api('lyrics:local-run', id); if (LY.id===id && LY.rev===rev) { LY.d=d; LY.tr=null; LY.rev++; lyRender(); } }
  catch(e) { if (LY.id===id) ASR.error=e.message; }
  finally { ASR.active=null; if (LY.id===id) await asrRefresh(id,false); }
}
async function asrAction(a) {
  const id=LY.id; if (!NATIVE || !id) return;
  try {
    if (a==='asr-run') return await asrRun(id);
    if (a==='asr-cancel' || a==='asr-disable') { await api(a==='asr-disable' ? 'lyrics:local-disable' : 'lyrics:local-cancel',id); if (LY.id===id) { ASR.error=''; await asrRefresh(id,false); } return; }
    if (a==='asr-audio') { await download([id]); return; }
    const st=await api('lyrics:local-state',id); if (LY.id!==id) return;
    const box=sheet(`<div class="sh-title">Распознавание слов на телефоне</div><p class="page-note">${st.ready ? 'Модель уже на телефоне.' : 'Скачать многоязычную модель Whisper с Hugging Face: 104 МБ. Лучше по Wi-Fi.'} Затем, когда вы откроете текст скачанного трека и слова не найдутся, Linkbox разберёт запись сам. Микрофон и отправка звука не нужны. На пении бывают ошибки.</p>`+shIt('yes','down',st.ready?'Включить':'Скачать и включить')+shIt('no','x','Не сейчас'));
    box.onclick=async e=>{ const k=e.target.closest('[data-s]')?.dataset.s; if (!k) return; closeSheet(); if(k!=='yes' || LY.id!==id) return;
      ASR.error=''; ASR.state={...st,stage:'install',pct:0}; lyRender();
      try { await api('lyrics:local-install',id); if(LY.id===id) await asrRefresh(id,true); }
      catch(e) { if(LY.id===id){ASR.error=e.message; await asrRefresh(id,false);} }
    };
  } catch(e) { if (LY.id===id) toast(e.message,'error'); }
}
if (NATIVE) NATIVE.on('lyrics:progress', p => {
  if (!p || !LY.id) return;
  if (!p.stage) { if (ASR.owner === LY.id) asrRefresh(LY.id, false); return; }
  if (p.id === LY.id && !lyHas(LY.d)) { ASR.owner = LY.id; ASR.state = {...ASR.state,...p}; lyRender(); }
});
const lyHas = d => !!(d && ((d.synced && d.synced.length) || d.plain));
function lyRender() {
  const el = $('#plLy'), d = LY.d || {};
  const again = LY.shown === LY.id && !!el.querySelector('p'), top = el.scrollTop;
  el.className = 'pl-ly'; LY.cur = -1;
  // Перевод — только строк не на русском (d.foreign — сколько их; компьютер переводит и запоминает)
  if (!LY.tr && d.tr && d.tr.lines) LY.tr = d.tr;
  const localWords = d.via === 'local-whisper';
  const foreign = localWords ? 0 : (d.foreign ?? (d.isRu ? 0 : 1)), trOn = lyTrOn() && lyHas(d) && foreign > 0;
  const tr = trOn && LY.tr ? LY.tr.lines : null;
  const line = (s, i) => esc(s) + (tr && tr[i] && tr[i] !== s ? `<span class="lt">${esc(tr[i])}</span>` : '');
  const src = (d.mine ? 'Ваш текст' : localWords ? 'Whisper · распознано на телефоне, время приблизительное' : d.via === 'genius' ? 'Текст: Genius' : d.loose ? 'Текст оригинала — без подсветки строк' : lyHas(d) ? 'Текст: lrclib' : '')
    + (trOn ? (LY.tr ? ' · перевод: ' + (LY.tr.engine || 'Google') : ' · перевожу…') : '');
  let html;
  if (d.synced && d.synced.length) html = d.synced.map(([, s], i) => `<p data-i="${i}">${s ? line(s, i) : '♪'}</p>`).join('');
  else if (d.plain) { el.classList.add('plain'); html = d.plain.split('\n').map((s, i) => `<p>${s ? line(s, i) : '&nbsp;'}</p>`).join(''); }
  if (html) html += `<div class="ly-foot"><small>${esc(src)}</small><button data-ly="tr" class="${trOn ? 'on' : ''}" ${foreign ? '' : 'disabled'} aria-label="${foreign ? 'Перевод на русский' : localWords ? 'Распознанный текст не отправляется на перевод' : 'Песня на русском — переводить нечего'}">${icon('tr')}Перевод</button>${localWords && ASR.owner === LY.id && ASR.state?.enabled ? '<button data-ly="asr-disable">Выключить автораспознавание</button>' : ''}<button data-ly="edit">${icon('edit')}Изменить</button><button data-ly="share">${icon('share')}Поделиться</button></div>`;
  else html = `<div class="ly-none"><div class="msg">${esc(d.error || (d.instrumental ? 'Похоже, это песня без слов' : 'Текст не нашёлся'))}</div>`
    + `<div class="ly-none-b"><button class="btn" data-ly="find">${icon('search')}Найти</button><button class="btn" data-ly="edit">${icon('plus')}Вставить свой</button></div>${!d.instrumental ? asrControls(LY.id) : ''}</div>`;
  el.innerHTML = html;
  $('#lyMore').hidden = !lyHas(d);
  el.scrollTo({ top: again ? top : 0, behavior: 'instant' }); // новый текст — с начала, тот же — где был
  if (!again) LY.user = 0; // новый текст ведём к текущей строке сразу, даже если старый только что листали
  LY.shown = lyHas(d) ? LY.id : null; LY.cur = -2;
  lyTick();
  if (trOn && !LY.tr) lyTranslate();
}
async function lyTranslate() {
  const id = LY.id, rev = LY.rev; if (!id || LY.trBusy === id + ':' + rev) return;
  LY.trBusy = id + ':' + rev;
  try {
    const tr = await api('lyrics:translate', id);
    if (LY.id !== id || LY.rev !== rev) return;
    if (tr.ru) LY.d.foreign = 0; else LY.tr = tr;
    lyRender();
  } catch (e) { if (LY.id === id && LY.rev === rev) toast('Перевод: ' + e.message, 'err'); }
  finally { if (LY.trBusy === id + ':' + rev) LY.trBusy = null; }
}
const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const lyEditText = d => (d.synced && d.synced.length ? d.synced.map(([tm, tx]) => `[${mmss(tm)}]${tx}`).join('\n') : String(d.plain || ''));
const lyPlain = d => String(d.plain || (d.synced || []).map(l => l[1]).join('\n')).trim();
function lyricsSheet() {
  const t = T(LY.id), d = LY.d || {}; if (!t) return;
  const has = lyHas(d);
  const box = sheet(shHead(t)
    + shIt('edit', has ? 'edit' : 'plus', has ? 'Изменить текст' : 'Вставить свой текст')
    + shIt('find', 'search', has ? 'Найти другой текст' : 'Найти текст')
    + (has ? shIt('share', 'share', 'Поделиться текстом') : '')
    + (d.mine ? shIt('unmine', 'x', 'Убрать свой текст', 'danger') : ''));
  box.onclick = e => { const a = e.target.closest('[data-s]')?.dataset.s; if (a) lyAct(a); };
}
function lyAct(a) {
  if (a.startsWith('asr-')) return asrAction(a);
  if (a === 'tr') { localStorage.setItem('lyTr', lyTrOn() ? '0' : '1'); lyRender(); }
  else if (a === 'edit') lyEditor();
  else if (a === 'find') lyFinder();
  else if (a === 'share') { closeSheet(); lyShare(); }
  else if (a === 'unmine') { closeSheet(); lySet(''); }
}
async function lySet(text, id = LY.id) {
  try {
    const d = await api('lyrics:set', id, text);
    if (LY.id === id) { LY.d = d; LY.tr = null; LY.rev++; lyRender(); } // другой текст — и перевод другой
    toast(text ? 'Текст сохранён — он будет и на компьютере, если они связаны' : 'Свой текст убран');
  } catch (e) { toast(e.message, 'err'); }
}
function lyEditor() {
  const id = LY.id, t = T(id), d = LY.d || {}; if (!t) return;
  const box = sheet(`<div class="ly-ed"><div class="ly-ed-h"><b>${lyHas(d) ? 'Изменить текст' : 'Свой текст'}</b><small>${esc((t.artist ? t.artist + ' — ' : '') + t.title)}</small></div>
    <textarea id="lyTa" spellcheck="false" autocapitalize="sentences" placeholder="Вставьте или напишите текст песни"></textarea>
    <p class="ly-ed-hint">${d.synced ? 'В [квадратных скобках] — время строки: по нему строка подсвечивается под музыку. Можно поправить или стереть.' : 'Можно вставить текст с любого сайта. Строки со временем [01:23.45] будут подсвечиваться под музыку.'}</p>
    <div class="ly-ed-b"><button class="btn" data-e="paste">${icon('clip')}Из буфера</button><span class="grow"></span><button class="btn" data-e="cancel">Отмена</button><button class="btn primary" data-e="save">Сохранить</button></div></div>`);
  const ta = box.querySelector('#lyTa'); ta.value = lyEditText(d);
  box.onclick = async e => {
    const a = e.target.closest('[data-e]')?.dataset.e; if (!a) return;
    if (a === 'cancel') closeSheet();
    else if (a === 'paste') {
      let tx = '';
      try { tx = NATIVE ? String(await NATIVE.clipboard() || '') : await navigator.clipboard.readText(); } catch { }
      if (!tx.trim()) { toast('В буфере обмена нет текста'); return; }
      ta.value = ta.value.trim() ? ta.value.trimEnd() + '\n' + tx : tx; ta.focus();
    } else if (a === 'save') {
      const v = ta.value.trim();
      if (v === lyEditText(d).trim()) { closeSheet(); return; }
      closeSheet(); await lySet(v, id);
    }
  };
}
function lyFinder() {
  const id = LY.id, t = T(id); if (!t) return;
  const q0 = `${(t.artist || '').split(/\s*(?:,|&|\sfeat\.?\s|\sft\.?\s)\s*/i)[0]} ${String(t.title || '').replace(/\s*[\[(][^\])]*[\])]/g, '')}`.trim();
  const box = sheet(`<div class="ly-find"><form class="search" id="lyfForm"><svg><use href="#i-search"/></svg><input id="lyfQ" type="search" enterkeyhint="search" autocomplete="off" placeholder="Исполнитель и название"></form><div id="lyfRes"></div></div>`);
  const inp = box.querySelector('#lyfQ'); inp.value = q0;
  const res = box.querySelector('#lyfRes');
  const run = async q => {
    if (!q.trim()) return;
    res.innerHTML = '<p class="page-note">Ищу…</p>';
    try {
      const list = await api('lyrics:search', q);
      const near = x => t.duration && x.duration && Math.abs(x.duration - t.duration) <= 4;
      list.sort((a, b) => near(b) - near(a));
      res.innerHTML = list.length ? list.map(x => `<button class="sh-it ly-hit" data-pick="${esc(x.id)}" ${x.synced || x.plain ? '' : 'disabled'}><span class="grow"><b>${esc(x.track)}</b><small>${esc(x.artist)}${x.duration ? ' · ' + fmt(x.duration) : ''} · ${x.synced ? 'подсветка строк' : x.plain ? 'текст' : 'без слов'}${near(x) ? ' · <em>та же длина</em>' : ''}</small></span></button>`).join('')
        : '<p class="page-note">Ничего не нашлось. Попробуйте по-другому — например, только название, или вставьте свой текст.</p>';
    } catch (e) { res.innerHTML = `<p class="page-note">${esc(e.message)}</p>`; }
  };
  box.querySelector('#lyfForm').onsubmit = e => { e.preventDefault(); inp.blur(); run(inp.value); };
  box.onclick = async e => {
    const b = e.target.closest('[data-pick]'); if (!b || b.disabled) return;
    closeSheet();
    if (LY.id === id) $('#plLy').innerHTML = '<p class="msg">Загружаю текст…</p>';
    try { const d = await api('lyrics:pick', id, +b.dataset.pick); if (LY.id === id) { LY.d = d; LY.tr = null; LY.rev++; lyRender(); toast('Текст заменён'); } }
    catch (err) { toast(err.message, 'err'); if (LY.id === id) lyRender(); }
  };
  run(q0);
}
function lyShare() {
  const t = T(LY.id), d = LY.d || {}; if (!t || !lyHas(d)) return;
  const text = `${t.artist ? t.artist + ' — ' : ''}${t.title}\n\n${lyPlain(d)}\n`;
  if (NATIVE) NATIVE.share(text, t.title);
  else if (navigator.share) navigator.share({ title: t.title, text }).catch(() => { });
  else navigator.clipboard.writeText(text).then(() => toast('Текст скопирован'), () => toast('Не получилось скопировать', 'err'));
}
function lyTick() {
  const now = Q.ids[Q.idx];
  // Текст — всегда того, что играет. Смена трека прошла мимо экрана текста (событие потерялось или пришло
  // не по порядку, обработчик упал) — догружаем текст играющего, а не держим на экране последние строки прошлого
  if (LY.id !== now) { if (now && T(now) && !$('#plLy').hidden) loadLyrics(now); return; }
  const d = LY.d; if (!d || !d.synced) return;
  const pos = au.currentTime * (d.scale || 1) + (d.offset || 0);
  let i = -1; for (let k = 0; k < d.synced.length; k++) { if (d.synced[k][0] <= pos + 0.15) i = k; else break; }
  if (i === LY.cur) return;
  LY.cur = i;
  const el = $('#plLy');
  el.querySelectorAll('p').forEach((p, k) => { p.classList.toggle('cur', k === i); p.classList.toggle('past', k < i); });
  const p = el.children[Math.max(0, i)];
  if (p && Date.now() - LY.user > 3500) el.scrollTo({ top: p.offsetTop - el.clientHeight * 0.38, behavior: 'smooth' });
}
// Листают пальцем — 3,5 с не тянем к текущей строке (раньше дёргало обратно на каждой новой строке)
for (const ev of ['touchmove', 'wheel']) $('#plLy').addEventListener(ev, () => { LY.user = Date.now(); }, { passive: true });
// Подсветка строки: timeupdate бывает раз в 0,25 с — чаще, пока текст на экране и музыка играет
setInterval(() => { if (!$('#plLy').hidden && !$('#player').hidden && !au.paused) lyTick(); }, 120);
$('#plLy').addEventListener('click', e => {
  const b = e.target.closest('[data-ly]'); if (b) { lyAct(b.dataset.ly); return; }
  const p = e.target.closest('p[data-i]'); if (!p || !LY.d?.synced) return;
  au.currentTime = Math.max(0, (LY.d.synced[+p.dataset.i][0] - (LY.d.offset || 0)) / (LY.d.scale || 1));
  LY.user = 0; if (au.paused) au.play().catch(() => { }); // как на компьютере: нажали строку — играет с неё
});

// ── Нижнее меню ──
function sheet(html) {
  const s = $('#sheet'); s.querySelector('.sh-box').innerHTML = html; s.hidden = false;
  return s.querySelector('.sh-box');
}
const closeSheet = () => {
  if (GIFT.active) { GIFT.active = false; GIFT.generation++; GIFT.candidateGeneration++; if (window.LBX_INCOMING_GIFT) window.LBX_INCOMING_GIFT.invalidate(); }
  GIFT.reviewText = ''; GIFT.text = ''; GIFT.paint = null;
  if (GIFT.ids.length) { const coreTemps = window.LBX_BACKEND?.core?.tempTracks, queued = new Set(Q.ids); for (const id of GIFT.ids) if (!queued.has(id)) { tmp.delete(id); coreTemps?.delete?.(id); } GIFT.ids = []; }
  $('#sheet').hidden = true;
  if (typeof PORTABLE !== 'undefined' && PORTABLE.token) { const token = PORTABLE.token; PORTABLE.token = null; api('portable:cancel', token).catch(() => { }); }
};
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
const shHead = t => `<div class="sh-head"><div class="t-cover" ${bg(t.thumb)}></div><div class="grow"><b>${esc(t.title)}</b><small>${esc(t.artist || t.source || '')}</small></div></div>`;
const shIt = (a, ic, text, cls = '', extra = '') => `<button class="sh-it ${cls}" data-s="${a}" ${extra}>${icon(ic)}<span>${text}</span></button>`;

// Не открываем системное удаление по умолчанию. Любое закрытие панели = отмена.
function chooseLibraryRemoval(t, proceed) {
  const box = sheet(`<div class="sh-title">Удалить «${esc(t.title)}»?</div>`
    + shIt('record', 'list', 'Только запись — оставить файл на телефоне')
    + shIt('both', 'x', 'Запись и скачанный файл', 'danger') + shIt('cancel', 'x', 'Отмена'));
  box.onclick = async e => {
    const action = e.target.closest('[data-s]')?.dataset.s;
    if (!['record', 'both', 'cancel'].includes(action)) return;
    closeSheet(); if (action === 'cancel') return;
    try { await proceed(action === 'both'); } catch (err) { toast(err.message, 'error'); }
  };
}
function trackSheet(id) {
  const t = T(id); if (!t) return;
  const inLib = !!L.tracks[id];
  const giftTemp = !inLib && String(id).startsWith('lbxgift-');
  const locked = (ic, label) => `<button class="sh-it" disabled aria-disabled="true" style="opacity:.42">${icon(ic)}<span>${esc(label)}</span></button>`;
  const box = sheet(shHead(t)
    + (t.needsSource ? '' : shIt('next', 'next', 'Сыграть следующим') + shIt('queue', 'queue', 'В очередь'))
    + (giftTemp ? locked('heart', 'Лайк недоступен для временного трека') : shIt('like', t.liked ? 'heart-f' : 'heart', t.liked ? 'Убрать из лайков' : 'Лайк'))
    + (giftTemp ? locked('list', 'Добавление в плейлист недоступно') : shIt('pl', 'list', 'В плейлист'))
    + (inLib ? '' : giftTemp ? locked('plus', 'Для библиотеки используйте «Сохранить»') : shIt('add', 'plus', 'В библиотеку'))
    + shIt('similar', 'wave', 'Похожие треки')
    + (t.artist ? splitArtists(t.artist).slice(0, 4).map((p, k) => shIt('artist', 'lib', `Исполнитель: ${esc(p.name)}`, '', `data-ai="${k}"`)).join('') : '')
    + (NATIVE && !t.needsSource ? (giftTemp ? locked('down', 'Скачивание недоступно для временного трека') : DL.done[id] ? shIt('undl', 'x', 'Удалить с телефона') : DL.busy.has(id) ? shIt('dlno', 'x', 'Не скачивать') : shIt('dl', 'down', 'Скачать на телефон')) : '')
    + (inLib ? shIt('alt', 'search', t.needsSource ? 'Найти версию' : isBad(t) ? 'Найти замену' : 'Другая версия с YouTube') : '')
    + (cur().kind === 'playlist' && inLib ? shIt('unpl', 'x', 'Убрать из плейлиста') : '')
    + (inLib ? shIt('rm', 'x', 'Удалить из библиотеки', 'danger') : ''));
  box.onclick = async e => {
    const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
    try {
      // «Сыграть следующим»: уже стоял дальше в очереди — переносим, а не добавляем вторую копию
      if (a === 'next') { const k = Q.ids.indexOf(id, Q.idx + 1); if (k > Q.idx) Q.ids.splice(k, 1); Q.ids.splice(Q.idx + 1, 0, id); baseSync([id]); closeSheet(); toast('Сыграет следующим'); if (Q.idx < 0) { Q.idx = 0; load(true); } else { syncQ(); saveQ(); } }
      else if (a === 'queue') { Q.ids.push(id); baseSync(); closeSheet(); toast('Добавлено в очередь'); if (Q.idx < 0) { Q.idx = 0; load(true); } else { syncQ(); saveQ(); } }
      else if (a === 'dl') { closeSheet(); await download([id]); }
      else if (a === 'undl') { closeSheet(); if (!confirm(`Удалить скачанный файл «${t.title}» с телефона? Запись останется в библиотеке.`)) return; dlSet(await NATIVE.dl('remove', [id])); toast('Удалено с телефона — играет из интернета'); }
      else if (a === 'dlno') { closeSheet(); dlSet(await NATIVE.dl('cancel', [id])); }
      else if (a === 'like') { closeSheet(); await toggleLike(id); }
      else if (a === 'pl') plSheet([id]);
      else if (a === 'add') { closeSheet(); await ensureInLib(id); toast('Добавлено в библиотеку'); render(); }
      else if (a === 'similar') { closeSheet(); showSimilar(id); }
      else if (a === 'artist') { closeSheet(); closePlayer(); openArtistPart(t, +(e.target.closest('[data-ai]')?.dataset.ai || 0)); }
      else if (a === 'alt') altSheet(id);
      else if (a === 'unpl') { closeSheet(); const p = await api('playlist:update', cur().id, { removeTrack: id }); replacePl(p); render(); }
      else if (a === 'rm') {
        closeSheet();
        const proceed = async removeFile => {
          if (NATIVE) dlSet(await NATIVE.dl(removeFile ? 'remove' : 'detach', removeFile ? [id] : id));
          await api('track:remove', id);
          if (Q.ids[Q.idx] === id) tmp.set(id, t); // играющий — доиграет (и очередь вокруг него обновится)
          delete L.tracks[id]; L.order = L.order.filter(x => x !== id);
          if (Q.ids.includes(id)) { // и из очереди: иначе на нём всё останавливалось (кроме того, что играет сейчас)
            const cur = Q.idx;
            Q.idx -= Q.ids.slice(0, Math.max(0, cur)).filter(x => x === id).length;
            Q.ids = Q.ids.filter((x, i) => x !== id || i === cur);
            baseSync(); syncQ(); saveQ(); renderNow();
          }
          L.playlists.forEach(p => { p.tracks = p.tracks.filter(x => x !== id); }); render(); toast('Удалено');
        };
        if (NATIVE && DL.done[id]) chooseLibraryRemoval(t, proceed);
        else if (confirm(`Удалить «${t.title}» из библиотеки?`)) await proceed(false);
      }
    } catch (err) { toast(err.message, 'error'); }
  };
}
const replacePl = p => { const i = L.playlists.findIndex(x => x.id === p.id); if (i >= 0) L.playlists[i] = p; else L.playlists.push(p); };
function plSheet(ids) {
  const box = sheet(`<div class="sh-title">Добавить в плейлист</div>` + shIt('new', 'plus', 'Новый плейлист')
    + L.playlists.map(p => shIt('pl', 'list', esc(p.name), '', `data-pl="${esc(p.id)}"`)).join(''));
  box.onclick = async e => {
    const it = e.target.closest('[data-s]'); if (!it) return;
    try {
      for (const id of ids) await ensureInLib(id);
      if (it.dataset.s === 'new') {
        const name = prompt('Название плейлиста'); if (!name) return;
        replacePl(await api('playlist:create', name.trim(), ids)); toast(`Плейлист «${name.trim()}» создан`);
      } else { const p = await api('playlist:update', it.dataset.pl, { add: ids }); replacePl(p); toast(`Добавлено в «${p.name}»`); }
      closeSheet(); render();
    } catch (err) { toast(err.message, 'error'); }
  };
}
async function altSheet(id, q) {
  const t = T(id);
  const box = sheet(`${shHead(t)}<div class="sh-title">${isBad(t) ? 'Оригинал недоступен — выберите замену с YouTube' : 'Выберите версию — дальше будет играть она'}</div><div class="spin"></div>`);
  let r;
  try { r = await api('track:candidates', id, q || ''); } catch (e) { box.innerHTML = shHead(t) + `<div class="empty">${esc(e.message)}</div>`; return; }
  box.innerHTML = shHead(t) + `<label class="search" style="margin:8px 6px"><input id="altQ" type="search" value="${esc(r.query)}"></label>`
    + (r.list.map((c, i) => `<button class="sh-cand" data-c="${i}"><i ${bg(c.thumb)}></i><div class="grow"><b>${esc(c.title)}</b><small>${esc(c.channel)}${c.duration ? ' · ' + fmt(c.duration) : ''}${t.duration && c.duration && Math.abs(c.duration - t.duration) <= 5 ? ' · ✓ длина совпадает' : ''}${t.alt === c.url ? ' · сейчас' : ''}</small></div></button>`).join('') || '<div class="empty">Ничего не нашлось</div>');
  const qi = box.querySelector('#altQ');
  qi.onkeydown = e => { if (e.key === 'Enter') { qi.blur(); altSheet(id, qi.value.trim()); } };
  box.onclick = async e => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    const c = r.list[+b.dataset.c]; closeSheet();
    const wasDl = !!(NATIVE && (DL.done[id] || DL.busy.has(id))); // была на телефоне (или качалась) — новая версия тоже будет
    try {
      const nt = await api('track:setAlt', id, c.url); if (!nt) throw new Error('Не получилось');
      L.tracks[id] = nt; render(); toast('Теперь играет: ' + c.title);
      if (NATIVE) dlSet(await NATIVE.dl('verify')); // прежнюю запись телефон забыл (android/js/handlers.js track:setAlt)
      if (wasDl) await download([id]); // как раньше: без интернета играет уже новая версия
      if (Q.ids[Q.idx] === id) load(!au.paused, true);
    } catch (err) { toast(err.message, 'error'); }
  };
}
// Очередь: что играет, что дальше; убрать трек, перетащить за «≡», очистить
function queueSheet() {
  const now = T(Q.ids[Q.idx]), up = Q.ids.slice(Q.idx + 1, Q.idx + 151);
  const box = sheet((now ? `<div class="sh-title">Сейчас играет</div><div class="tl" style="padding:0 8px">${rowHtml(now, Q.idx, 'q')}</div>` : '')
    + `<div class="sh-title row"><span>Дальше · ${Math.max(0, Q.ids.length - Q.idx - 1)}</span>${up.length ? '<button data-qa="clear">Очистить</button>' : ''}</div>
    <div class="tl" id="qList" style="padding:0 0 0 8px">${up.map((id, k) => T(id) ? `<div class="qrow" data-qi="${Q.idx + 1 + k}">${rowHtml(T(id), Q.idx + 1 + k, 'q')}<button class="ib" data-qa="rm" aria-label="Убрать из очереди">${icon('x')}</button><button class="ib drag" aria-label="Перетащить">${icon('drag')}</button></div>` : '').join('')
    || `<div class="empty">Дальше пусто — «…» у трека → «В очередь»${Q.ctx === 'wave' ? '. Моя волна сама добавит ещё' : ''}</div>`}</div>`);
  box.querySelectorAll('.tr .ib').forEach(b => b.remove());
  const changed = () => { syncQ(); saveQ(); renderNow(); const st = box.scrollTop; queueSheet(); box.scrollTop = st; };
  box.onclick = e => {
    const qa = e.target.closest('[data-qa]');
    if (qa) {
      if (qa.dataset.qa === 'clear') Q.ids = Q.ids.slice(0, Q.idx + 1);
      else Q.ids.splice(+qa.closest('.qrow').dataset.qi, 1);
      baseSync();
      return changed();
    }
    if (e.target.closest('.drag')) return;
    const r = e.target.closest('.tr'); if (!r) return;
    if (+r.dataset.i === Q.idx) { closeSheet(); return openPlayer(); }
    Q.idx = +r.dataset.i; closeSheet(); load(true);
  };
  const list = box.querySelector('#qList');
  list.addEventListener('pointerdown', e => {
    const h = e.target.closest('.drag'); if (!h) return;
    e.preventDefault();
    const row = h.closest('.qrow'), rows = [...list.querySelectorAll('.qrow')], from = rows.indexOf(row), H = row.offsetHeight;
    const y0 = e.clientY, s0 = box.scrollTop; let to = from;
    row.classList.add('dragging'); try { h.setPointerCapture(e.pointerId); } catch { }
    const move = ev => {
      const br = box.getBoundingClientRect();
      if (ev.clientY < br.top + 70) box.scrollTop -= 10; else if (ev.clientY > br.bottom - 70) box.scrollTop += 10;
      const dy = ev.clientY - y0 + box.scrollTop - s0;
      row.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / H)));
      rows.forEach((r, k) => { if (r === row) return; const sh = k > from && k <= to ? -H : k < from && k >= to ? H : 0; r.style.transition = 'transform .15s'; r.style.transform = sh ? `translateY(${sh}px)` : ''; });
    };
    const up = () => {
      h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
      rows.forEach(r => { r.style.transform = ''; r.style.transition = ''; }); row.classList.remove('dragging');
      if (to === from) return;
      const base = Q.idx + 1, [id] = Q.ids.splice(base + from, 1); Q.ids.splice(base + to, 0, id); baseSync();
      changed();
    };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  });
}

// ── Режим прослушивания (как «Эффекты» на компьютере): скорость и тон, бас, реверб, 8D, эквалайзер ──
// В приложении для Android звук обрабатывает сам плеер (FxProcessor.java) — и в фоне, и с выключенным экраном.
// На айфоне (страница с компьютера) — только скорость и тон: Web Audio там глушит музыку на заблокированном экране.
// crossfade — плавный переход между треками (с), его делает плеер Android (PlaybackService); пресеты его не трогают
const FX_DEF = { speed: 1, keepPitch: false, reverb: 0, bass: 0, eightD: false, eightDRate: 0.12, eq: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], crossfade: 0 };
const FX_PRE = [
  { name: 'Обычный', fx: {}, web: 1 },
  { name: 'Speed up', fx: { speed: 1.25 }, web: 1 },
  { name: 'Nightcore', fx: { speed: 1.3, bass: 3, eq: [0, 0, 0, 0, 0, 0, 1, 2, 2, 1] } },
  { name: 'Slowed + reverb', fx: { speed: 0.85, reverb: 0.4, eq: [1, 1, 0, 0, 0, 0, -1, -2, -3, -4] } },
  { name: 'Slowed', fx: { speed: 0.85 }, web: 1 },
  { name: 'Bass boost', fx: { bass: 9, eq: [3, 2, 1, 0, 0, 0, 0, 0, 0, 0] } },
  { name: '8D', fx: { eightD: true, eightDRate: 0.12, reverb: 0.18 } },
  { name: 'Ускорить без бурундука', fx: { speed: 1.2, keepPitch: true }, web: 1 },
];
const EQ_PRE = { 'Ровно': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'Бас': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0], 'Вокал': [-2, -2, -1, 0, 2, 3, 3, 2, 0, -1], 'Рок': [4, 3, 1, 0, -1, 0, 1, 3, 4, 4], 'Поп': [-1, 0, 2, 3, 3, 1, 0, -1, -1, -1], 'Электроника': [5, 4, 1, 0, -1, 1, 0, 1, 3, 4], 'Наушники': [3, 2, 0, -1, 0, 0, 1, 2, 3, 2] };
const EQ_L = ['31', '62', '125', '250', '500', '1к', '2к', '4к', '8к', '16к'];
const fxFull = f => { const o = { ...FX_DEF, ...(f || {}) }; o.eq = Array.from({ length: 10 }, (_, i) => +((f && f.eq && f.eq[i]) || 0)); for (const k of ['speed', 'reverb', 'bass', 'eightDRate']) o[k] = +o[k] || FX_DEF[k]; o.keepPitch = !!o.keepPitch; o.eightD = !!o.eightD; o.crossfade = Math.max(0, Math.min(12, Math.round(+o.crossfade || 0))); return o; };
const fxNeutral = f => f.speed === 1 && !f.reverb && !f.bass && !f.eightD && f.eq.every(v => !v);
const fxSame = (a, b) => { const x = fxFull(a), y = fxFull(b); x.crossfade = y.crossfade; return JSON.stringify(x) === JSON.stringify(y); };
function fxName(f) {
  const p = FX_PRE.find(x => fxSame(x.fx, f)); if (p) return p.name;
  const out = [];
  if (f.speed !== 1) out.push(`${f.speed.toFixed(2).replace(/0$/, '')}×`);
  if (f.bass) out.push(`бас +${f.bass}`);
  if (f.reverb) out.push('реверб');
  if (f.eightD) out.push('8D');
  if (f.eq.some(v => v)) out.push('EQ');
  return out.join(', ') || 'Обычный';
}
let FXS = fxFull();
try { FXS = fxFull(JSON.parse(localStorage.getItem('lbx.fx') || 'null')); } catch { }
if (!NATIVE) FXS = fxFull({ speed: FXS.speed, keepPitch: FXS.keepPitch });
let fxTimer = 0;
function fxApply(now = false) {
  try { localStorage.setItem('lbx.fx', JSON.stringify(FXS)); } catch { }
  const b = $('#plMode'); if (b) { b.classList.toggle('on', !fxNeutral(FXS)); b.querySelector('span').textContent = fxNeutral(FXS) ? 'Режим' : fxName(FXS); }
  if (!NATIVE) { au.defaultPlaybackRate = au.playbackRate = FXS.speed; au.preservesPitch = au.webkitPreservesPitch = FXS.keepPitch; return; }
  clearTimeout(fxTimer); // ползунок тянут — шлём не чаще 12 раз в секунду
  fxTimer = setTimeout(() => NATIVE.fx(FXS).catch(e => toast(e.message, 'error')), now ? 0 : 80);
}
if (!NATIVE) au.addEventListener('loadstart', () => { au.playbackRate = FXS.speed; au.preservesPitch = au.webkitPreservesPitch = FXS.keepPitch; });
function fxSheet() {
  const f = FXS, full = !!NATIVE, pct = (v, a, b) => `--v:${(v - a) / (b - a) * 100}%`;
  const rng = (k, label, min, max, step, out) => `<div class="fx-r"><span>${label}</span><input type="range" data-fx="${k}" min="${min}" max="${max}" step="${step}" value="${f[k]}" style="${pct(f[k], min, max)}"><b data-out="${k}">${out(f[k])}</b></div>`;
  const tog = (k, label, small = '') => `<button class="tog${f[k] ? ' on' : ''}" data-tog="${k}"><span>${label}${small ? `<small>${small}</small>` : ''}</span><i class="sw"></i></button>`;
  const outs = { speed: v => `${(+v).toFixed(2)}×`, bass: v => `+${v} дБ`, reverb: v => `${Math.round(v * 100)}%`, eightDRate: v => `${Math.round(1 / v)} с`, crossfade: v => (+v ? `${v} с` : 'выкл') };
  const box = sheet(`<div class="sh-title">Режим прослушивания</div><div class="fx">
    <div class="chips">${FX_PRE.filter(p => full || p.web).map(p => `<button class="chip${fxSame(p.fx, f) ? ' on' : ''}" data-fxp="${FX_PRE.indexOf(p)}">${esc(p.name)}</button>`).join('')}</div>
    ${rng('speed', 'Скорость', 0.5, 2, 0.01, outs.speed)}
    ${tog('keepPitch', 'Сохранять тон', 'быстрее без «бурундука», медленнее без «басовитости»')}
    ${full ? `${rng('bass', 'Бас', 0, 12, 0.5, outs.bass)}${rng('reverb', 'Реверб', 0, 1, 0.01, outs.reverb)}
      ${tog('eightD', '8D — звук ходит по кругу', 'слушать в наушниках')}${f.eightD ? rng('eightDRate', 'Круг за', 0.03, 0.5, 0.01, outs.eightDRate) : ''}
      <h3>Эквалайзер</h3><div class="chips">${Object.keys(EQ_PRE).map(k => `<button class="chip${f.eq.join() === EQ_PRE[k].join() ? ' on' : ''}" data-eqp="${k}">${k}</button>`).join('')}</div>
      <div class="eq">${f.eq.map((v, i) => `<div class="eqb"><b data-eqo="${i}">${v > 0 ? '+' : ''}${v}</b><div class="vr"><input type="range" data-eq="${i}" min="-12" max="12" step="1" value="${v}" style="${pct(v, -12, 12)}"></div><span>${EQ_L[i]}</span></div>`).join('')}</div>
      <h3>Между треками</h3>${rng('crossfade', 'Плавный переход', 0, 12, 1, outs.crossfade)}
      <div class="sub" style="margin:2px 4px 0">Конец трека затихает, а следующий уже набирает громкость — музыка идёт без пауз</div>`
    : '<div class="sub" style="margin:8px 4px 0">Бас, реверб, 8D и эквалайзер — в приложении Linkbox для Android и в программе на компьютере.</div>'}
    <div class="fx-foot"><button class="btn" data-fxa="reset">Сбросить</button></div></div>`);
  const again = () => { const st = box.scrollTop; fxSheet(); box.scrollTop = st; };
  box.oninput = e => {
    const el = e.target, k = el.dataset.fx, i = el.dataset.eq;
    if (k) { FXS[k] = +el.value; const o = box.querySelector(`[data-out="${k}"]`); if (o) o.textContent = outs[k](FXS[k]); el.style.setProperty('--v', (el.value - el.min) / (el.max - el.min) * 100 + '%'); }
    else if (i != null) { FXS.eq[+i] = +el.value; box.querySelector(`[data-eqo="${i}"]`).textContent = `${el.value > 0 ? '+' : ''}${el.value}`; el.style.setProperty('--v', (+el.value + 12) / 24 * 100 + '%'); }
    else return;
    fxApply();
    box.querySelectorAll('[data-fxp]').forEach(c => c.classList.toggle('on', fxSame(FX_PRE[+c.dataset.fxp].fx, FXS)));
  };
  box.onchange = e => { if (e.target.matches('input[type=range]')) { fxApply(true); again(); } };
  box.onclick = e => {
    const p = e.target.closest('[data-fxp]'), t = e.target.closest('[data-tog]'), q = e.target.closest('[data-eqp]'), a = e.target.closest('[data-fxa]');
    if (p) FXS = fxFull({ ...FX_PRE[+p.dataset.fxp].fx, crossfade: FXS.crossfade });
    else if (t) FXS[t.dataset.tog] = !FXS[t.dataset.tog];
    else if (q) FXS.eq = [...EQ_PRE[q.dataset.eqp]];
    else if (a) FXS = fxFull({ crossfade: FXS.crossfade });
    else return;
    fxApply(true); again();
  };
}

// ── Таймер сна: через N минут или в конце трека музыка плавно затихает и встаёт на паузу ──
const SLEEP = { at: 0, end: false, timer: 0 };
function sleepState() { return NATIVE ? { at: au.sleepAt || 0, end: !!au.sleepEnd } : SLEEP; }
function sleepLeft() { const s = sleepState(); return s.end ? 'до конца трека' : s.at > Date.now() ? `${Math.ceil((s.at - Date.now()) / 60000)} мин` : ''; }
function sleepPaint() {
  const left = sleepLeft(), b = $('#plSleep');
  if (b) b.classList.toggle('on', !!left);
  const t = T(Q.ids[Q.idx]); if (!t) return;
  $('#plCtx').textContent = (Q.ctx === 'wave' ? 'Моя волна' : `${Q.idx + 1} из ${Q.ids.length}`) + (left ? ` · сон: ${left}` : '');
}
setInterval(() => { if (!$('#player').hidden) sleepPaint(); }, 15000);
function sleepSheet() {
  const left = sleepLeft();
  const box = sheet(`<div class="sh-title">Таймер сна${left ? ` · <span class="sleep-left">остановится: ${left}</span>` : ''}</div>`
    + (left ? shIt('0', 'x', 'Выключить таймер') : '')
    + [5, 10, 15, 30, 45, 60, 90].map(m => shIt(String(m), 'moon', `Через ${m} мин`)).join('')
    + shIt('-1', 'moon', 'В конце трека'));
  box.onclick = e => { const v = e.target.closest('[data-s]')?.dataset.s; if (v == null) return; closeSheet(); sleepSet(+v); };
}
async function sleepSet(min) {
  if (NATIVE) { try { await NATIVE.player('sleep', min); } catch (e) { return toast(e.message, 'error'); } }
  else {
    clearTimeout(SLEEP.timer);
    SLEEP.at = min > 0 ? Date.now() + min * 60e3 : 0; SLEEP.end = min === -1;
    if (min > 0) SLEEP.timer = setTimeout(() => { au.pause(); SLEEP.at = 0; sleepPaint(); }, min * 60e3);
  }
  toast(min === 0 ? 'Таймер сна выключен' : min === -1 ? 'Музыка остановится в конце трека' : `Музыка остановится через ${min} мин`);
  sleepPaint();
}
async function toggleLike(id) {
  const t = await ensureInLib(id); if (!t) return;
  t.liked = !t.liked;
  await api('track:update', id, { liked: t.liked });
  toast(t.liked ? 'Добавлено в лайки' : 'Убрано из лайков');
  renderNow(); if (['lib', 'libv', 'playlist', 'smart', 'artist', 'home'].includes(cur().kind)) { const y = scrollY; render(); scrollTo(0, y); }
}
async function showSimilar(id) {
  const t = T(id); closePlayer();
  const sc = { kind: 'list', title: 'Похожие', sub: `на «${t.title}»`, loading: true, ids: [] };
  go(sc);
  try { const r = await api('similar:get', id); sc.ids = remember(r.tracks); } catch (e) { sc.err = e.message; }
  sc.loading = false; if (cur() === sc) render();
}

// ── Нажатия ──
document.addEventListener('click', async e => {
  const tab = e.target.closest('#tabs [data-tab]');
  if (tab) {
    if (S.tab === tab.dataset.tab && !S.stack.length) { if (S.tab === 'search' && scrollY < 40) return $('#sq')?.focus(); return scrollTo({ top: 0, behavior: 'smooth' }); }
    S.tab = tab.dataset.tab; S.stack = []; return render(true);
  }
  if (e.target.closest('#back')) return back();
  const tg = e.target.closest('[data-tabgo]');
  if (tg) { S.tab = tg.dataset.tabgo; S.stack = []; return render(true); }
  const port = e.target.closest('[data-port]');
  if (port) {
    const action = port.dataset.port;
    if (action === 'close') { closeSheet(); return; }
    if (action === 'export') { portableExport(); return; }
    if (action === 'import') { portableImport(); return; }
    if (action === 'gift') { receiveGiftFromPicker(); return; }
  }
  const lk = e.target.closest('[data-look]');
  if (lk) { LOOK.theme = lk.dataset.look; applyLook(); return render(); }
  const lm = e.target.closest('[data-lookmode]');
  if (lm) { LOOK.mode = lm.dataset.lookmode; applyLook(); return render(); }
  const pp = e.target.closest('[data-plplay]');
  if (pp) {
    const k = pp.dataset.plplay, ids = k === 'liked' ? L.order.filter(id => L.tracks[id]?.liked) : (L.playlists.find(x => x.id === k)?.tracks || []).filter(id => L.tracks[id]);
    if (!ids.length) return toast('Плейлист пуст');
    Q.shuffle = false; return playList(ids, 0);
  }
  const smp = e.target.closest('[data-smplay]');
  if (smp) { const ids = smIds(smDef(smp.dataset.smplay)); if (!ids.length) return toast('Здесь пока нет треков'); Q.shuffle = false; return playList(ids, 0); }
  const smc = e.target.closest('[data-sm]');
  if (smc && !e.target.closest('#sheet')) return go({ kind: 'smart', id: smc.dataset.sm });
  const p = e.target.closest('[data-p]')?.dataset.p;
  if (p) {
    if (p === 'toggle') toggle();
    else if (p === 'next') next();
    else if (p === 'prev') prev();
    else if (p === 'close') closePlayer();
    else if (p === 'viz') { if (!justSwiped($('#plCover'))) pvNextMode(); }
    else if (p === 'mode') fxSheet();
    else if (p === 'sleep') sleepSheet();
    else if (p === 'artist') { const t = T(Q.ids[Q.idx]); if (t && t.artist) { if (splitArtists(t.artist).length < 2) closePlayer(); openArtistPart(t); } }
    else if (p === 'like') { const id = Q.ids[Q.idx]; if (id) toggleLike(id).catch(err => toast(err.message, 'error')); }
    else if (p === 'more') { const id = Q.ids[Q.idx]; if (id) trackSheet(id); }
    else if (p === 'shuffle') {
      Q.shuffle = !Q.shuffle; const id = Q.ids[Q.idx];
      if (Q.ctx !== 'wave' && id) { if (Q.shuffle) Q.ids = [id, ...shuffled(Q.ids.filter(x => x !== id))]; else Q.ids = Q.base.length ? [...Q.base] : Q.ids; Q.idx = Math.max(0, Q.ids.indexOf(id)); }
      syncQ(); renderNow(); saveQ(); toast(Q.shuffle ? 'Вперемешку' : 'По порядку');
    } else if (p === 'repeat') { Q.repeat = { off: 'all', all: 'one', one: 'off' }[Q.repeat]; if (NATIVE) NATIVE.player('repeat', Q.repeat).catch(() => { }); renderNow(); saveQ(); toast({ off: 'Без повтора', all: 'Повтор очереди', one: 'Повтор трека' }[Q.repeat]); }
    else if (p === 'lyrics') {
      const ly = $('#plLy'), on = ly.hidden; ly.hidden = !on; $('#plCover').hidden = on; $('#bLy').classList.toggle('on', on); pvSync();
      $('#lyMore').hidden = !on || !lyHas(LY.d);
      if (on && Q.ids[Q.idx]) { LY.id = null; loadLyrics(Q.ids[Q.idx]); }
    }
    else if (p === 'lymenu') lyricsSheet();
    else if (p === 'queue') queueSheet();
    else if (p === 'similar') { const id = Q.ids[Q.idx]; if (id) showSimilar(id); }
    return;
  }
  if (e.target.closest('#mini')) return justSwiped($('#mini')) ? undefined : openPlayer();
  const chip = e.target.closest('[data-chip]');
  if (chip) { S.libChip = chip.dataset.chip; S.q = ''; return render(true); }
  const sch = e.target.closest('[data-sc]');
  if (sch) { SR.chip = sch.dataset.sc; return render(true); }
  const sq = e.target.closest('[data-sq]');
  if (sq) { $('#sq').value = sq.dataset.sq; return runSearch(sq.dataset.sq); }
  const ar = e.target.closest('[data-ar]');
  if (ar && !e.target.closest('#sheet')) return openArtist(ar.dataset.ar, ar.dataset.name);
  const al = e.target.closest('[data-al]');
  if (al && !e.target.closest('#sheet')) return openAlbum(al.dataset.al);
  const pl = e.target.closest('[data-pl]');
  if (pl && !e.target.closest('#sheet')) return go({ kind: 'playlist', id: pl.dataset.pl });
  const a = e.target.closest('[data-a]')?.dataset.a;
  const row = e.target.closest('.tr[data-id], .card[data-id]');
  if (a === 'more' && row) return trackSheet(row.dataset.id);
  if (row && !e.target.closest('#sheet')) {
    if (T(row.dataset.id)?.needsSource) return altSheet(row.dataset.id);
    const ids = lists[row.dataset.list] || [row.dataset.id];
    if (Q.ids[Q.idx] === row.dataset.id && au.src) return openPlayer();
    return playList(ids, Math.max(0, ids.indexOf(row.dataset.id)), row.dataset.list === 'pl' ? 'pl' : '');
  }
  if (!a) return;
  try {
    if (a === 'portable:open') { portableOpenSheet(); return; }
    const sc = cur();
    const viewIds = () => sc.kind === 'lib' || sc.kind === 'libv' ? libIds() : sc.kind === 'playlist' ? (L.playlists.find(x => x.id === sc.id)?.tracks || []).filter(id => L.tracks[id]) : sc.kind === 'smart' ? smIds(smDef(sc.id)) : sc.kind === 'search' ? lists.lk || [] : sc.kind === 'artist' ? artistIds(sc) : sc.ids || [];
    if (a === 'wave') startWave();
    else if (a === 'mixplay') { const ids = mixIds(); if (ids.length) playList(ids, 0, 'mix'); }
    else if (a === 'mixopen') { const ids = mixIds(); if (ids.length) go({ kind: 'list', title: 'Микс дня', sub: 'Любимое и новое', ids, plName: `Микс дня · ${new Date().toLocaleDateString('ru', { day: 'numeric', month: 'long' })}` }); }
    else if (a === 'mix' && sc.a) openMix(sc.a);
    else if (a === 'armore') { sc.n = sc.n < 10 ? 10 : 50; render(); artPlays(sc); }
    else if (a === 'arsort') { sc.sort = e.target.closest('[data-a]').dataset.v; render(); }
    else if (a === 'arlink') { const u = e.target.closest('[data-a]').dataset.u; if (/^https?:\/\//.test(u)) { if (NATIVE) NATIVE.open(u); else open(u, '_blank'); } }
    else if (a === 'arless') { sc.n = 5; render(); }
    else if (a === 'arretry') { render(); loadArtist(sc); }
    else if (a === 'armenu') artistMenu(sc);
    else if (a === 'armine') { const a2 = sc.a || { name: sc.name }; go({ kind: 'list', title: a2.name, sub: 'В вашей библиотеке', ids: libByArtist(sc.name, a2.name), cover: a2.picture, mine: true }); }
    else if (a === 'openliked') openLib('liked');
    else if (a.startsWith('lib:')) openLib(a.slice(4));
    else if (a.startsWith('homesec:')) { const x = home && home.sections[+a.slice(8)]; if (x) go({ kind: 'list', title: x.title, sub: x.sub, ids: remember(x.tracks) }); }
    else if (a === 'lookcover') { LOOK.cover = !LOOK.cover; applyLook(); render(); }
    else if (a === 'libsort') {
      const box = sheet(`<div class="sh-title">Сортировка</div>` + Object.entries(LIB_SORTS).map(([k, n]) => shIt(k, (S.libSort || 'added') === k ? 'check' : 'sort', n)).join(''));
      box.onclick = ev => { const k = ev.target.closest('[data-s]')?.dataset.s; if (!k) return; S.libSort = k; try { localStorage.setItem('lbx.libSort', k); } catch { } closeSheet(); render(true); };
    }
    else if (a === 'dlok') toast('Всё уже скачано на телефон — играет и без интернета');
    else if (a === 'plmenu') plMenu(sc.id);
    else if (a === 'smmenu') smMenu(sc.id);
    else if (a === 'smnew') smEdit(null);
    else if (a === 'smsave' && sc.kind === 'smed') await smSave(sc);
    else if (a === 'smrm' && sc.kind === 'smed') { sc.st.rules.splice(+e.target.closest('.smr').dataset.ri, 1); sc.repaint(); }
    else if (a === 'smadd' && sc.kind === 'smed') {
      const used = new Set(sc.st.rules.map(r => r.f)), k = ['artist', 'year', 'plays', 'added', 'liked', 'played', 'title', 'source', 'dl', 'dur'].find(x => !used.has(x)) || 'artist';
      const r = SMART.newRule(k); if (r.f === 'source') r.v = sc.srcs[0] || '';
      sc.st.rules.push(r); sc.repaint();
    }
    else if (a === 'srclear') { SR.recent = []; try { localStorage.removeItem('lbx.sq'); } catch { } render(); }
    else if (a === 'playall') { const ids = viewIds(); Q.shuffle = false; playList(ids, 0); }
    else if (a === 'shuffleall') { const ids = viewIds(); Q.shuffle = true; playList(ids, Math.random() * ids.length | 0); }
    else if (a === 'newpl') { const name = prompt('Название плейлиста'); if (name && name.trim()) { replacePl(await api('playlist:create', name.trim(), [])); render(); } }
    else if (a === 'pldel') await plDelete(sc.id);
    else if (a === 'saveall') { const name = prompt('Название плейлиста', sc.plName || (sc.sub ? `Похожие ${sc.sub}` : sc.title)); if (!name) return; for (const id of sc.ids) await ensureInLib(id); replacePl(await api('playlist:create', name.trim(), sc.ids)); toast('Плейлист сохранён'); }
    else if (a === 'dlremain') { await download(viewIds().filter(id => canRetrieve(T(id)))); }
    else if (a === 'asr-settings') {
      const st = await api('lyrics:local-state', '');
      const box = sheet(`<div class="sh-title">Локальное распознавание</div><p class="page-note">${st.enabled ? 'Включено. Если слова не найдены, Linkbox распознаёт скачанный трек при открытии текста.' : 'Выключено. Включить можно на экране текста песни, если слова не нашлись.'} ${st.ready ? 'Модель на устройстве.' : 'Модель (104 МБ) не скачана полностью.'} Уже распознанный текст останется на телефоне.</p>` + (st.enabled || st.stage ? shIt('disable','x','Выключить распознавание') : '') + shIt('close','x','Закрыть'));
      box.onclick = async ev => { const key=ev.target.closest('[data-s]')?.dataset.s; if (!key) return; closeSheet(); if(key==='disable') { await api('lyrics:local-disable',''); if(LY.id) await asrRefresh(LY.id,false); toast('Автораспознавание выключено'); } };
    }
    else if (a === 'asr-licenses') asrLicenseSheet();
    else if (a === 'dlall') await download(viewIds());
    else if (a === 'settings' || a === 'me') { S.tab = 'me'; S.stack = []; render(true); }
    else if (a.startsWith('go:')) go({ kind: a.slice(3), title: PAGE_TITLES[a.slice(3)] || '' });
    else if (a === 'fx') fxSheet();
    else if (a === 'mename') { const n = prompt('Как вас зовут? Это имя видно только вам', myName || ''); if (n != null) { myName = n.trim().slice(0, 40); try { localStorage.setItem('lbx.name', myName); } catch { } render(); } }
    else if (a === 'srx') { LK = null; SR.q = ''; SR.d = {}; SR.seq++; render(true); $('#sq')?.focus(); }
    else if (a === 'clipgo' || a === 'hello:paste') await clipGo();
    else if (a === 'hello:search') { $('#tabs [data-tab="search"]')?.click(); setTimeout(() => $('#sq')?.focus(), 80); }
    else if (a === 'clipno') { CLIP.seen = clipKey(CLIP.info); try { localStorage.setItem('lbx.clipSeen', CLIP.seen); } catch { } const el = $('#clipSlot'); if (el) el.innerHTML = clipHtml(); }
    else if (a === 'lkplay') { const ids = lists.lk || []; Q.shuffle = false; playList(ids, 0); }
    else if (a === 'lkin') toast('Уже в библиотеке');
    else if (a === 'lkadd' && LK && LK.res) { const r = await addToLib(LK.res.tracks, false, LK.res.name); toast(`В библиотеке: ${tracksWord(r.tracks.length)}`); render(); }
    else if (a === 'lkpl' && LK && LK.res) { const r = await addToLib(LK.res.tracks, true, LK.res.name); toast(r.playlist ? `Плейлист «${r.playlist.name}» добавлен` : r.playlists && r.playlists.length ? `Плейлистов: ${r.playlists.length}` : 'Добавлено'); render(); }
    else if (a === 'syncgo') syncNow(true);
    else if (a === 'syncoff') syncOff();
    else if (a === 'libdl') openLib('dl');
    else if (a === 'updcheck') updCheck(true);
    else if (a === 'report') sendReport();
    else if (a === 'bgask') bgAsk();
    else if (a === 'bgvendor') NATIVE.bg('vendor');
    else if (a === 'trscan') { const t = String(await NATIVE.scan() || '').trim(); if (!t) return; if (isTransfer(t)) transferFrom(t); else if (/^https?:\/\//.test(t)) openShared(t); else toast('Это не QR-код Linkbox', 'error'); }
    else if (a === 'updgo') updInstall();
    else if (a === 'dlstop') dlSet(await NATIVE.dl('cancel', [...DL.busy]));
    else if (a === 'dlretry') await download(Object.keys(DL.failed));
    else if (a === 'dlwipe') { const ids = Object.keys(DL.done); if (ids.length && confirm(`Удалить с телефона все скачанные треки (${ids.length})? В библиотеке они останутся и будут играть из интернета.`)) { dlSet(await NATIVE.dl('remove', ids)); toast('Скачанное удалено'); } }
  } catch (err) { toast(err.message, 'error'); }
});
// Долгое нажатие на трек — то же меню, что «…»
document.addEventListener('contextmenu', e => {
  const row = e.target.closest('.tr[data-id], .card[data-id]');
  if (!row || e.target.closest('#sheet .qrow')) return;
  e.preventDefault(); if (navigator.vibrate) navigator.vibrate(10);
  trackSheet(row.dataset.id);
});
// Шапка: у исполнителя — прозрачная над картинкой, у плейлиста — с названием, когда его заголовок ушёл вверх
addEventListener('scroll', () => {
  const k = cur().kind, lim = k === 'artist' ? Math.min(innerWidth * 0.92, 380) - 110 : 230;
  document.body.classList.toggle('scrolled', scrollY > lim);
  document.body.classList.toggle('sc', scrollY > 6 && k !== 'artist');
}, { passive: true });
async function plDelete(id) {
  const p = L.playlists.find(x => x.id === id);
  if (!p || !confirm(`Удалить плейлист «${p.name}»? Треки останутся в библиотеке.`)) return;
  await api('playlist:delete', p.id); L.playlists = L.playlists.filter(x => x.id !== p.id);
  if (cur().kind === 'playlist' && cur().id === id) back(); else render();
  toast('Плейлист удалён');
}
function plMenu(id) {
  const p = L.playlists.find(x => x.id === id); if (!p) return;
  const ids = p.tracks.filter(x => L.tracks[x]), nDl = ids.filter(x => DL.done[x]).length;
  const box = sheet(`<div class="sh-title">${esc(p.name)}</div>` + shIt('rename', 'edit', 'Переименовать')
    + (NATIVE ? shIt('share', 'share', 'Поделиться плейлистом') : '')
    + (NATIVE && nDl < ids.length ? shIt('dl', 'down', `Скачать на телефон · ${tracksWord(ids.length - nDl)}`) : '')
    + (NATIVE && nDl ? shIt('undl', 'x', `Удалить скачанное с телефона · ${nDl}`) : '')
    + shIt('queue', 'queue', 'Добавить в очередь')
    + shIt('del', 'x', 'Удалить плейлист', 'danger'));
  box.onclick = async e => {
    const k = e.target.closest('[data-s]')?.dataset.s; if (!k) return;
    closeSheet();
    try {
      if (k === 'rename') { const name = prompt('Название плейлиста', p.name); if (name && name.trim() && name.trim() !== p.name) { replacePl(await api('playlist:update', p.id, { name: name.trim() })); render(); toast('Переименован'); } }
      else if (k === 'share') await portableSharePlaylist(p.id);
      else if (k === 'dl') await download(ids);
      else if (k === 'undl') { if (confirm(`Удалить с телефона ${tracksWord(nDl)} этого плейлиста? В библиотеке они останутся.`)) { dlSet(await NATIVE.dl('remove', ids.filter(x => DL.done[x]))); render(); } }
      else if (k === 'queue') { Q.ids.push(...ids); baseSync(); if (Q.idx < 0) { Q.idx = 0; load(true); } else { syncQ(); saveQ(); } toast(`В очереди: +${tracksWord(ids.length)}`); }
      else if (k === 'del') await plDelete(p.id);
    } catch (err) { toast(err.message, 'error'); }
  };
}
document.addEventListener('submit', e => { if (e.target.id !== 'srForm') return; e.preventDefault(); const q = $('#sq'); q.blur(); runSearch(q.value); });
// Вставили ссылку в поле поиска — открываем сразу, без «Найти»
document.addEventListener('paste', e => {
  if (e.target.id !== 'sq') return;
  const tx = (e.clipboardData && e.clipboardData.getData('text')) || '';
  const m = tx.match(/https?:\/\/[^\s<>"']+/);
  if (m && !e.target.value.trim()) { e.preventDefault(); e.target.blur(); openLink(m[0]); }
});

// Обложки и исполнители, найденные в фоне: меняем прямо в строках, без перерисовки экрана
function metaPatch(list) {
  let nowHit = false;
  for (const p of Array.isArray(list) ? list : []) {
    const t = T(p.id); if (!t) continue;
    Object.assign(t, p);
    if (p.id === Q.ids[Q.idx]) nowHit = true;
    document.querySelectorAll(`[data-id="${CSS.escape(p.id)}"]`).forEach(el => {
      const c = el.querySelector('.t-cover, .c-cover');
      if (c && p.thumb && thumb(p.thumb)) { c.style.backgroundImage = `url('${thumb(p.thumb)}')`; c.classList.remove('ph'); }
      const sub = el.querySelector('.t-sub:not(.sn), .c-sub');
      if (sub && p.artist && !sub.textContent.trim()) sub.textContent = p.artist;
    });
  }
  if (nowHit) renderNow();
}

// ── Связь с компьютером: изменения библиотеки приходят сами ──
let reloadTimer = null;
async function reloadLib() {
  try { L = await api('lib:get'); } catch { return; }
  const sc = cur();
  if (document.activeElement && document.activeElement.id === 'q') { const t = $('#libList'); if (t) { t.innerHTML = libRows(); libMore(); } }
  else if (['lib', 'libv', 'playlist', 'smart'].includes(sc.kind) && $('#sheet').hidden) { const y = scrollY; render(); scrollTo(0, y); }
  renderNow();
}
let es = null;
function connectEvents() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.addEventListener('lib', () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(reloadLib, 300); });
  es.addEventListener('track:changed', e => { const t = JSON.parse(e.data); if (t && L.tracks[t.id]) L.tracks[t.id] = t; });
  es.addEventListener('tracks:meta', e => metaPatch(JSON.parse(e.data)));
}
document.addEventListener('visibilitychange', () => { if (NATIVE && document.visibilityState === 'visible') refreshNativeDownloads(); else if (!NATIVE && document.visibilityState === 'visible' && $('#pair').hidden) { reloadLib(); connectEvents(); } });

async function start() {
  if (NATIVE) return nativeStart();
  try { L = await api('lib:get'); } catch (e) { if (!/не подключён/.test(e.message)) showPair('Компьютер не отвечает — Linkbox запущен?'); return; }
  $('#pair').hidden = true;
  restoreQ();
  render(); renderNow(); connectEvents(); loadHome(); fxApply(true);
}

// ── Приложение для Android: скачивание, обновления, настройки, кнопка «Назад», «Поделиться» ──
const mb = b => b >= 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} ГБ` : `${Math.max(1, Math.round(b / 1e6))} МБ`;
let dlPaint = null, dlWasBusy = 0, dlCount = -1, dlReadyKey = '';
function refreshNativeDownloads() { if (NATIVE) NATIVE.dl('verify').then(dlSet, () => { }); }
function dlSet(s) {
  if (!s || typeof s !== 'object' || !s.done) return;
  Object.assign(DL, s);
  DL.wait = s.wait || 0; DL.waitWhy = s.waitWhy || ''; // пауза: сайт попросил подождать
  DL.busy = new Set([...(DL.queue || []), ...(DL.cur ? [DL.cur] : [])]);
  paintDl();
}
function paintDl() {
  document.querySelectorAll('.tr[data-id]').forEach(el => { const id = el.dataset.id; el.classList.toggle('dl', !!DL.done[id]); el.classList.toggle('dlq', !DL.done[id] && DL.busy.has(id)); });
  if (dlWasBusy && !DL.busy.size) toast(Object.keys(DL.failed).length ? 'Скачивание закончено, но не всё — см. «Я» → «Скачанное»' : `Скачано — в папке «${DL.folder}»`);
  dlWasBusy = DL.busy.size;
  const n = Object.keys(DL.done).length, k = cur().kind;
  const readinessKey = `${Object.keys(DL.done).sort().join(',')}|${[...DL.busy].sort().join(',')}`;
  const readinessChanged = k === 'playlist' && readinessKey !== dlReadyKey;
  if (readinessChanged) dlReadyKey = readinessKey;
  const busyInput = () => document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  const page = ['me', 'downloads'].includes(k);
  if ((page || ((k === 'lib' || k === 'libv') && n !== dlCount) || readinessChanged) && $('#sheet').hidden && !dlPaint) {
    dlPaint = setTimeout(() => { dlPaint = null; if (busyInput()) return; const y = scrollY; render(); scrollTo(0, y); }, page ? 700 : 300);
  }
  dlCount = n;
}
async function download(ids) {
  ids = [...new Set(ids)].filter(id => canRetrieve(T(id)) && !DL.done[id] && !DL.busy.has(id));
  if (!ids.length) return toast('Уже скачано');
  if (ids.length > 25 && !confirm(`Скачать ${tracksWord(ids.length)} на телефон? Это примерно ${mb(ids.length * 4e6)}.`)) return;
  if ((NATIVE.info.sdk || 99) < 29 && !(await NATIVE.perm('storage'))) return toast('Разрешите Linkbox сохранять файлы — и нажмите «Скачать» ещё раз', 'error');
  NATIVE.perm('notifications').catch(() => { }); // для полоски «Скачиваю…» в шторке; без разрешения качает так же
  const fresh = ids.filter(id => !L.tracks[id]).map(T);
  if (fresh.length) await addToLib(fresh, false); // скачанное — всегда в библиотеке (вкладка «Скачанные»)
  dlSet(await NATIVE.dl('add', ids.map(id => NATIVE.slim(T(id)))));
  toast(ids.length > 1 ? `Скачиваю ${tracksWord(ids.length)} в «${DL.folder}»` : `Скачиваю в «${DL.folder}»`);
  if (['lib', 'libv', 'playlist', 'list', 'artist'].includes(cur().kind) || (cur().kind === 'search' && LK)) { const y = scrollY; render(); scrollTo(0, y); }
}

const UPD = { info: null, busy: false, err: '', p: null, manual: false };
function updBanner() {
  const u = UPD.info;
  if (!NATIVE || !u || !u.available) return '';
  return `<div class="upd">${icon('upd')}<div class="grow"><b>Вышла версия ${esc(u.version)}</b>${u.notes ? `<small>${esc(u.notes)}</small>` : ''}</div>
    <button class="btn primary" data-a="updgo"${UPD.p != null ? ' disabled' : ''}>${UPD.p != null ? `${Math.round(UPD.p * 100)}%` : 'Обновить'}</button></div>`;
}
function paintUpd() { if (['home', 'me', 'about'].includes(cur().kind) && $('#sheet').hidden) { const y = scrollY; render(); scrollTo(0, y); } }
async function updCheck(manual) {
  if (UPD.busy) {
    if (manual) { UPD.manual = true; paintUpd(); } // Присоединяем нажатие к текущему запросу.
    return;
  }
  UPD.manual = !!manual; UPD.busy = true; UPD.err = ''; UPD.info = null; paintUpd();
  try {
    UPD.info = await NATIVE.update('check');
    if (UPD.manual) toast(UPD.info.available ? `Доступна версия ${String(UPD.info.version || '')}` : 'Это последняя версия');
  } catch (e) {
    UPD.info = null;
    UPD.err = String(e && e.message || e || 'Не удалось проверить обновления');
    if (UPD.manual) toast(UPD.err, 'error'); // toast выводит через textContent, не HTML.
  } finally {
    UPD.busy = false; UPD.manual = false; paintUpd();
  }
}
async function updInstall() {
  if (UPD.p != null) return;
  try { UPD.info = await NATIVE.update('check'); } catch (e) { return toast(e.message, 'error'); }
  const u = UPD.info;
  if (!u.available) { paintUpd(); return toast('Это последняя версия'); }
  if (!u.canInstall) {
    const box = sheet(`<div class="sh-title">Разрешите Linkbox ставить обновления</div>
      <div class="sub" style="margin:0 14px 10px">Откроются настройки Android: включите «Разрешить установку из этого источника», вернитесь сюда и нажмите «Обновить» ещё раз. Это нужно один раз.</div>`
      + shIt('open', 'check', 'Открыть настройки'));
    box.onclick = e => { if (e.target.closest('[data-s]')) { closeSheet(); NATIVE.installSettings(); } };
    return;
  }
  UPD.p = 0; paintUpd();
  try { await NATIVE.update('install', u); toast('Android спросит «Обновить приложение?» — нажмите «Обновить»'); }
  catch (e) { toast(e.message, 'error'); }
  UPD.p = null; paintUpd();
}

// ── Я: профиль, цифры, настройки группами (каждая строка — своя страница) ──
let myName = ''; try { myName = localStorage.getItem('lbx.name') || ''; } catch { }
const dlSize = () => Object.values(DL.done).reduce((a, x) => a + (x.size || 0), 0);
const li = (a, c, ic, name, val = '', vcls = '') => `<button class="li" data-a="${a}"><span class="sq ${c}">${icon(ic)}</span><span class="n">${name}</span>${val ? `<span class="v ${vcls}">${val}</span>` : ''}${icon('chevr')}</button>`;
// Главная карточка «Я»: вышло обновление → оно; на Android — связь с компьютером; иначе — оформление
function featHtml() {
  const u = UPD.info;
  if (NATIVE && u && u.available) return `<div class="feat"><span class="fi">${icon('upd')}</span><span class="grow"><b>Вышла версия ${esc(u.version)}</b><small>${esc(u.notes || `У вас ${NATIVE.info.version || ''}`)}</small></span><button class="btn primary" data-a="updgo"${UPD.p != null ? ' disabled' : ''}>${UPD.p != null ? `${Math.round(UPD.p * 100)}%` : 'Обновить'}</button></div>`;
  if (NATIVE) return `<button class="feat" data-a="go:sync"><span class="fi">${icon('sync')}</span><span class="grow"><b>${SYNC.pc ? `Вместе с «${esc(SYNC.pc.name)}»` : 'Связать с компьютером'}</b><small>${SYNC.pc ? (SYNC.err ? 'Нет связи — Linkbox на компьютере открыт?' : 'Одна библиотека на телефоне и компьютере') : 'Добавили трек в одном месте — он появится и в другом'}</small></span>${icon('chevr')}</button>`;
  return `<button class="feat" data-a="go:look"><span class="fi">${icon('palette')}</span><span class="grow"><b>Оформление</b><small>Светлая или тёмная тема и цвет под себя</small></span>${icon('chevr')}</button>`;
}
// Сколько слушали по дням (засчитывается от 30 с): свой счёт на этом устройстве + когда треки играли последний раз
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
function dayBump() {
  try {
    const m = JSON.parse(localStorage.getItem('lbx.days') || '{}'), k = dayKey(Date.now());
    m[k] = (m[k] || 0) + 1;
    const ks = Object.keys(m); for (const x of ks.slice(0, Math.max(0, ks.length - 40))) delete m[x];
    localStorage.setItem('lbx.days', JSON.stringify(m));
  } catch { }
}
function statHtml() {
  const N = 14, out = [], lp = {};
  let m = {}; try { m = JSON.parse(localStorage.getItem('lbx.days') || '{}') || {}; } catch { }
  for (const id of L.order) { const t = L.tracks[id]?.lastPlayed; if (t) { const k = dayKey(t); lp[k] = (lp[k] || 0) + 1; } }
  for (let i = N - 1; i >= 0; i--) { const k = dayKey(Date.now() - i * 864e5); out.push(Math.max(m[k] || 0, lp[k] || 0)); }
  const max = Math.max(1, ...out), sum = out.reduce((x, y) => x + y, 0);
  const bars = out.map((v, i) => `<i class="${v ? '' : 'z'}${i === N - 1 ? ' today' : ''}" style="height:${v ? Math.max(8, Math.round(v / max * 100)) : 4}%"></i>`).join('');
  const from = new Date(Date.now() - (N - 1) * 864e5).toLocaleDateString('ru', { day: 'numeric', month: 'short' });
  return sec('Статистика', `<div class="chart">${bars}</div><div class="chart-x"><span>${esc(from)}</span><span>сегодня</span></div>`, '', sum ? `${sum} ${word(sum, 'прослушивание', 'прослушивания', 'прослушиваний')} за 2 недели` : 'Здесь появится, сколько вы слушаете');
}
function meHtml() {
  const n = L.order.length, np = L.playlists.length, nl = L.order.filter(id => L.tracks[id]?.liked).length;
  const nd = Object.keys(DL.done).length, size = dlSize(), nf = Object.keys(DL.failed).length;
  const name = myName || 'Моя музыка';
  const line = NATIVE ? syncLine() : 'Музыка с компьютера по Wi-Fi';
  return `<div class="me" data-a="mename"><div class="av">${esc([...name][0].toUpperCase())}</div><div class="grow"><b>${esc(name)}</b><small>${line}</small></div></div>
    <div class="stats"><div><b>${n}</b><span>${word(n, 'трек', 'трека', 'треков')}</span></div><div><b>${np}</b><span>${word(np, 'плейлист', 'плейлиста', 'плейлистов')}</span></div>${NATIVE ? `<div><b>${size ? mb(size) : 0}</b><span>скачано</span></div>` : `<div><b>${nl}</b><span>${word(nl, 'лайк', 'лайка', 'лайков')}</span></div>`}</div>
    ${featHtml()}
    <div class="grp">
      ${li('go:look', 'c0', 'palette', 'Оформление', esc(lookName()))}
      ${li('fx', 'c1', 'fx', 'Режим прослушивания', esc(fxName(FXS)))}
      ${NATIVE ? li('go:downloads', 'c2', 'down', 'Скачанное', nf ? `не скачалось: ${nf}` : nd ? `${nd} · ${mb(size)}` : DL.busy.size ? `качается ${DL.busy.size}` : 'пусто', nf ? 'warn' : '') : ''}
      ${NATIVE ? li('go:sync', 'c3', 'sync', 'Компьютер', SYNC.pc ? (SYNC.err ? 'нет связи' : 'вместе') : 'не связан', SYNC.pc ? (SYNC.err ? 'warn' : 'ok') : '') : ''}
    </div>
    ${NATIVE ? `<div class="grp"><button class="li" data-a="portable:open"><span class="sq c3">${icon('sync')}</span><span class="n">Перенести библиотеку</span><span class="v">без компьютера</span>${icon('chevr')}</button></div>` : ''}
    <div class="grp">
      ${NATIVE && BG.free !== null ? li('go:bg', 'c4', 'bat', 'Работа в фоне', BG.free ? '● всё ок' : 'нужно разрешить', BG.free ? 'ok' : 'warn') : ''}
      ${NATIVE ? li('report', 'c5', 'bug', 'Сообщить о проблеме') : ''}
      ${li('go:about', 'c6', 'info', 'О приложении', NATIVE ? esc(NATIVE.info.version || '') : '')}
    </div>
    ${statHtml()}`;
}
// «Оформление»: тема (с картинкой-образцом), цвет, свой оттенок, цвет от обложки
function lookHtml() {
  const light = LOOK.mode === 'light';
  const mock = m => { const c = lookColors({ ...LOOK, mode: m }); return `<span class="mock" style="background:${c['--bg']}"><i class="h" style="background:${c['--text']};opacity:.85"></i><i class="c" style="background:linear-gradient(135deg, ${c['--accent2']}, ${c['--accent']})"></i><i style="background:${c['--panel']};box-shadow:inset 0 0 0 1px ${c['--line']}"></i><i class="s" style="background:${c['--panel']};box-shadow:inset 0 0 0 1px ${c['--line']}"></i></span>`; };
  const modes = Object.entries(MODES).map(([k, n]) => `<button class="${LOOK.mode === k ? 'on' : ''}" data-lookmode="${k}">${mock(k)}${n}</button>`).join('');
  const sws = THEMES.map(t => { const [a, d] = t[light ? 'light' : 'dark']; return `<button class="swc${LOOK.theme === t.id ? ' on' : ''}" data-look="${t.id}" style="--sw:${a}"><i style="background:linear-gradient(135deg, ${a}, ${d})"></i>${t.name}</button>`; }).join('')
    + `<button class="swc${LOOK.theme === 'custom' ? ' on' : ''}" data-look="custom" style="--sw:${LOOK.theme === 'custom' ? LC['--accent'] : 'transparent'}"><i class="rb">${LOOK.theme === 'custom' ? '' : icon('plus')}</i>Свой</button>`;
  return `<div class="ghd">Тема</div><div class="seg">${modes}</div>
    <div class="ghd">Цвет${light ? ' · оттенки для светлой темы' : ''}</div><div class="swc-grid">${sws}</div>
    ${LOOK.theme === 'custom' ? `<div class="hue"><span>Оттенок</span><input type="range" id="lookHue" min="0" max="359" value="${LOOK.hue}"></div>` : ''}
    <div class="grp"><button class="tog${LOOK.cover ? ' on' : ''}" data-a="lookcover"><span class="grow">Цвет от обложки<small>Фон сверху подстраивается под обложку того, что играет</small></span><i class="sw"></i></button></div>`;
}
function dlPageHtml() {
  const n = Object.keys(DL.done).length, size = dlSize(), nf = Object.keys(DL.failed).length, now = DL.cur && T(DL.cur);
  return `<div class="page-note">${n ? `<b>${tracksWord(n)} · ${mb(size)}</b> — играют и без интернета.` : 'Пока ничего. «…» у трека → «Скачать на телефон» или ↓ у плейлиста — и музыка играет без интернета.'} Папка «${esc(DL.folder)}» — её видят и другие плееры.</div>
    ${DL.busy.size ? `<div class="page-note">Скачивается: ${tracksWord(DL.busy.size)}${DL.wait ? ` · пауза до ${new Date(DL.wait).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}: ${esc(DL.waitWhy)} — продолжу сам` : now ? ` · сейчас «${esc(now.title)}»${DL.p > 0 ? ` ${Math.round(DL.p * 100)}%` : ''}` : ''}</div>` : ''}
    <div class="btns">${n ? `<button class="btn primary" data-a="libdl">${icon('lib')}Открыть скачанное</button>` : ''}${DL.busy.size ? `<button class="btn" data-a="dlstop">Остановить</button>` : ''}${nf ? `<button class="btn" data-a="dlretry">Повторить неудачные · ${nf}</button>` : ''}${n ? `<button class="btn" data-a="dlwipe">Удалить всё скачанное</button>` : ''}</div>
    ${nf ? `<div class="sec"><div class="sec-head"><div class="grow"><h2>Не скачалось</h2></div></div><div class="tl fails">${rowsHtml(Object.keys(DL.failed).slice(0, 30), 'fail', id => DL.failed[id])}</div></div>` : ''}`;
}
function asrLicenseSheet() {
  const docs = [['sherpa-onnx','sherpa-onnx · Apache 2.0'], ['onnxruntime','ONNX Runtime · MIT'], ['onnxruntime-third-party','Уведомления ONNX Runtime'], ['whisper','Whisper · MIT']];
  const box = sheet('<div class="sh-title">Лицензии распознавания</div>' + docs.map(([key,label]) => shIt(key,'info',label)).join('') + shIt('close','x','Закрыть'));
  box.onclick = async e => {
    const key = e.target.closest('[data-s]')?.dataset.s; if (!key) return;
    if (key === 'close') return closeSheet();
    const doc = docs.find(([k]) => k === key); if (!doc) return;
    const expected = e.target.closest('[data-s]');
    try { const r = await fetch('/asr-licenses/' + key + '.txt'); if (!r.ok) throw Error(); const body = await r.text();
      if ($('#sheet').hidden || !box.contains(expected)) return;
      box.innerHTML = '<div class="sh-title">' + esc(doc[1]) + '</div><pre style="max-height:52vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere">' + esc(body) + '</pre>' + shIt('back','chevr','Назад');
      box.onclick = ev => { if (ev.target.closest('[data-s="back"]')) asrLicenseSheet(); };
    } catch { toast('Не удалось открыть текст лицензии', 'error'); }
  };
}
function aboutHtml() {
  const i = NATIVE ? NATIVE.info : {}, u = UPD.info;
  const updLine = UPD.busy ? 'Проверяю обновления…' : UPD.err ? `Ошибка: ${esc(UPD.err)}` : u ? (u.available ? `Доступна версия ${esc(u.version)}` : `У вас актуальная версия ${esc(i.version || '')}`) : 'Обновления ещё не проверялись';
  return `<div class="about"><img src="icon-180.png" alt=""><h2>Linkbox</h2><p${NATIVE ? ' role="status" aria-live="polite"' : ''}>${NATIVE ? `Версия ${esc(i.version || '')} · ${updLine}` : 'Музыка по ссылке'}</p>
    ${NATIVE ? `<div class="btns" style="justify-content:center">${u && u.available ? `<button class="btn primary" data-a="updgo"${UPD.p != null ? ' disabled' : ''}>${UPD.p != null ? `Скачиваю ${Math.round(UPD.p * 100)}%` : `Обновить до ${esc(u.version)}`}</button>` : `<button class="btn" data-a="updcheck">${UPD.busy ? 'Проверяю…' : UPD.err ? 'Повторить проверку' : 'Проверить обновления'}</button>`}</div>` : ''}</div>
    <div class="page-note">${NATIVE ? 'Linkbox для Android: музыку находит, играет и скачивает сам телефон, компьютер не нужен. Каталог — Deezer, звук — YouTube и SoundCloud, тексты — lrclib и Genius.' : 'Linkbox на телефоне: музыку находит и готовит компьютер, телефон играет.'}</div>
    ${NATIVE ? `<div class="page-note">Распознавание на телефоне: Whisper — OpenAI (MIT), sherpa-onnx (Apache 2.0), ONNX Runtime (MIT). <button class="btn" data-a="asr-settings">Настройки распознавания</button> <button class="btn" data-a="asr-licenses">Лицензии</button></div><div class="page-note">Внутри — NewPipe Extractor (GPLv3), AndroidX Media3 и ZXing Android Embedded (Apache 2.0). Исходный код — в каждом выпуске на github.com/Binolbr/linkbox-updates (Linkbox-android-source.zip). ${esc(i.device || '')} · Android API ${i.sdk || '?'}</div>
    <div class="page-note">Что-то не играет или не скачивается — «Я» → «Сообщить о проблеме»: перед отправкой проверьте отчёт: он содержит сведения об устройстве, названия, ссылки или поисковые запросы неудачных загрузок и журнал приложения.</div>` : ''}`;
}

// ── Вместе с компьютером: одна библиотека на телефоне и компьютере (lib/sync.js, android/js/sync.js) ──
const SYNC = { pc: null, at: 0, err: '', busy: false };
function syncSet(d) {
  if (!d || typeof d !== 'object') return;
  const was = JSON.stringify([SYNC.pc && SYNC.pc.name, !!SYNC.err, SYNC.busy]);
  Object.assign(SYNC, { pc: d.pc || null, at: d.at || 0, err: d.err || '', busy: !!d.busy });
  if (['sync', 'me'].includes(cur().kind) && $('#sheet').hidden && (cur().kind === 'sync' || was !== JSON.stringify([SYNC.pc && SYNC.pc.name, !!SYNC.err, SYNC.busy]))) { const y = scrollY; render(); scrollTo(0, y); }
}
function syncLine() {
  if (!SYNC.pc) return 'Библиотека на этом телефоне';
  if (SYNC.err) return `Компьютер «${esc(SYNC.pc.name)}» сейчас не отвечает`;
  return `<span class="ok">●</span> Вместе с компьютером «${esc(SYNC.pc.name)}»`;
}
const agoText = t => { const x = (Date.now() - t) / 1000; return x < 60 ? 'только что' : x < 3600 ? `${Math.round(x / 60)} мин назад` : x < 86400 ? `${Math.round(x / 3600)} ч назад` : new Date(t).toLocaleDateString('ru'); };
// Переносимый пакет — отдельный обмен файлами, не связанный с подключением к компьютеру.
const PORTABLE = { busy: false, token: null };
const portableLabel = (value, max = 72) => { const s = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
function portableNames(items, key, name) {
  const arr = Array.isArray(items?.[key]) ? items[key] : [];
  return arr.slice(0, 4).map(x => portableLabel(x?.[name])).filter(Boolean);
}
const portableCount = a => Array.isArray(a) ? a.length : 0;
function portableSummaryHtml(r) {
  const s = r.summary || {}, items = r.items || {};
  const additions = [...portableNames(items, 'tracks', 'title'), ...portableNames(items, 'playlists', 'name')].slice(0, 6);
  const conflicts = portableCount(s.conflicts), skipped = portableCount(s.skippedTracks) + portableCount(s.skippedPlaylists);
  return `<div class="page-note"><b>Добавится</b><br>${tracksWord(portableCount(s.addedTracks))} · ${portableCount(s.addedPlaylists)} ${word(portableCount(s.addedPlaylists), 'плейлист', 'плейлиста', 'плейлистов')}${additions.length ? `<ul>${additions.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>
    <div class="page-note">Совпадений/конфликтов: ${conflicts} · пропусков: ${skipped}</div>`;
}
async function portableSharePlaylist(id) {
  try {
    const packet = await api('portable:playlist-text', id);
    if (!packet || typeof packet.text !== 'string') throw new Error('Не удалось подготовить плейлист');
    const count = Number.isSafeInteger(packet.count) && packet.count >= 0 ? packet.count : 0;
    const missing = Number.isSafeInteger(packet.missing) ? packet.missing : 0;
    const box = sheet(`<div class="sh-title">Поделиться плейлистом</div>
      <div class="page-note"><b>${esc(portableLabel(packet.name || 'Плейлист'))}</b><br>В файл войдут: ${tracksWord(count)} в порядке плейлиста.${missing ? ` Без ссылки: ${missing}. У друга останутся названия — он сможет выбрать версию.` : ''}<br>Аудиофайлы и лайки не передаются.</div>
      <div class="page-note">Будет создан файл .lbxshare. Выберите получателя в системном меню «Поделиться». В Linkbox 0.6.3 друг сможет открыть его прямо из чата, послушать или сохранить.${packet.format === 'solo-v2' ? ' Для этого плейлиста нужна версия 0.6.3 или новее.' : ''}</div>
      <div class="btns"><button class="btn" data-port-share="cancel">Отмена</button><button class="btn primary" data-port-share="send">Поделиться</button></div>`);
    box.onclick = async e => {
      const action = e.target.closest('[data-port-share]')?.dataset.portShare;
      if (action === 'cancel') { closeSheet(); return; }
      if (action !== 'send') return;
      const button = box.querySelector('[data-port-share="send"]'); if (button) button.disabled = true;
      try { closeSheet(); await NATIVE.sharePlaylist(packet.text, packet.name || 'Плейлист'); }
      catch (err) { toast(err.message || 'Не удалось поделиться плейлистом', 'error'); }
    };
  } catch (e) { closeSheet(); toast(e.message || 'Не удалось подготовить плейлист', 'error'); }
}
async function portableCancel(token = PORTABLE.token) {
  PORTABLE.token = null;
  if (token) { try { await api('portable:cancel', token); } catch { } }
}
function portableOpenSheet() {
  sheet(`<div class="sh-title">Обмен библиотекой</div><div class="page-note">Файл переносит только данные библиотеки. Перед экспортом Linkbox покажет предупреждение о содержимом файла.</div>
    <button class="sh-it" data-port="export">${icon('down')}<span>Экспортировать в файл</span></button><button class="sh-it" data-port="import">${icon('open')}<span>Импортировать библиотеку</span></button>${NATIVE ? `<button class="sh-it" data-port="gift">${icon('open')}<span>Получить плейлист .lbxshare</span></button>` : ''}<button class="sh-it" data-port="close">${icon('x')}<span>Закрыть</span></button>`);
}
async function portableExport() {
  if (PORTABLE.busy) return;
  PORTABLE.busy = true;
  try {
    const text = await api('portable:export-text');
    const box = sheet(`<div class="sh-title">Перед сохранением</div><div class="page-note">Файл содержит названия треков, исполнителей, плейлистов, лайки и ссылки на источники. Он не зашифрован — сохраните его только в место, которому доверяете.</div>
      <div class="btns"><button class="btn" data-port="close">Отмена</button><button class="btn primary" data-port="save">Сохранить файл</button></div>`);
    box.onclick = async e => {
      const b = e.target.closest('[data-port]')?.dataset.port; if (b !== 'save' && b !== 'close') return;
      if (b === 'close') { closeSheet(); return; }
      if (PORTABLE.busy) return;
      PORTABLE.busy = true;
      try { const saved = await window.__lbn.call('portableSave', text); closeSheet(); if (saved === true) toast('Файл сохранён'); }
      catch (err) { closeSheet(); toast(err.message || 'Не удалось сохранить файл', 'error'); }
      finally { PORTABLE.busy = false; }
    };
  } catch (e) { closeSheet(); toast(e.message, 'error'); }
  finally { PORTABLE.busy = false; }
}
async function portableImport() {
  if (PORTABLE.busy) return;
  PORTABLE.busy = true; closeSheet();
  try {
    const text = await window.__lbn.call('portableOpen');
    if (text == null) return; // native picker отменён
    const r = await api('portable:review', text);
    if (!r || !r.token || !r.summary) throw new Error('Не удалось подготовить предварительный просмотр');
    PORTABLE.token = r.token;
    const additions = portableCount(r.summary.addedTracks) + portableCount(r.summary.addedPlaylists);
    if (!additions) await portableCancel(r.token);
    const box = sheet(`<div class="sh-title">Проверьте импорт</div>${portableSummaryHtml(r)}
      ${additions ? '<div class="sub" style="margin:0 14px 10px">Ничего не изменится, пока вы явно не подтвердите импорт.</div>' : '<div class="page-note">Новых данных нет — импорт ничего не изменит.</div>'}
      <div class="btns"><button class="btn" data-port="cancel">Отмена</button>${additions ? '<button class="btn primary" data-port="apply">Импортировать</button>' : ''}</div>`);
    box.onclick = async e => {
      const action = e.target.closest('[data-port]')?.dataset.port;
      if (!['cancel', 'apply'].includes(action) || PORTABLE.busy) return;
      const token = PORTABLE.token; PORTABLE.busy = true;
      if (action === 'cancel') { await portableCancel(token); closeSheet(); PORTABLE.busy = false; return; }
      const button = box.querySelector('[data-port="apply"]'); if (button) button.disabled = true;
      try {
        const result = await api('portable:apply', token);
        PORTABLE.token = null;
        if (!result?.applied) throw new Error('Предварительный просмотр устарел. Выберите файл и проверьте его ещё раз.');
        L = await api('lib:get');
        closeSheet(); render(); renderNow(); loadHome(true); toast('Импорт завершён');
      } catch (err) {
        await portableCancel(token); closeSheet(); toast(err.message || 'Импорт не выполнен', 'error');
      } finally { PORTABLE.busy = false; }
    };
  } catch (e) {
    await portableCancel(); closeSheet(); toast(e.message || 'Не удалось прочитать пакет', 'error');
  } finally { PORTABLE.busy = false; }
}
function syncHtml() {
  if (!SYNC.pc) {
    return `<div class="synccard"><b>Одна библиотека на телефоне и компьютере</b><small>Добавили трек, лайк или плейлист в одном месте — он появится и в другом. Удалили — удалится везде. Работает, когда телефон и компьютер в одной сети Wi-Fi.</small></div>
      <div class="page-note">На компьютере: Linkbox → Настройки → «Телефон» → <b>«Показать QR-код»</b>. Потом здесь:</div>
      <div class="btns"><button class="btn primary" data-a="trscan">${icon('qr')}Сканировать QR-код</button></div>`;
  }
  return `<div class="synccard"><b>Вместе с «${esc(SYNC.pc.name)}»</b><small>${SYNC.busy ? 'Синхронизирую…' : SYNC.err ? esc(SYNC.err) : SYNC.at ? `Синхронизировано ${agoText(SYNC.at)}` : 'Ещё не синхронизировано'}</small>
      <div class="btns"><button class="btn primary" data-a="syncgo"${SYNC.busy ? ' disabled' : ''}>${icon('sync')}Синхронизировать</button><button class="btn" data-a="syncoff">Отвязать</button></div></div>
    <div class="page-note">Треки, лайки, плейлисты, свои тексты песен и удаления — одинаковые на телефоне и компьютере. Синхронизируется само: сразу после изменений и раз в минуту, пока Linkbox открыт. Компьютер должен быть включён, Linkbox на нём — открыт, и оба — в одной сети Wi-Fi.</div>
    <div class="btns"><button class="btn" data-a="trscan">${icon('qr')}Связать заново по QR-коду</button></div>`;
}
async function syncNow(manual) {
  if (!SYNC.pc) return;
  try { syncSet(await api('sync:now')); if (manual) toast(SYNC.err ? SYNC.err : 'Готово — библиотеки одинаковые', SYNC.err ? 'error' : ''); }
  catch (e) { if (manual) toast(e.message, 'error'); }
}
async function syncOff() {
  if (!SYNC.pc || !confirm(`Отвязать телефон от «${SYNC.pc.name}»? Библиотека на телефоне останется, но перестанет обновляться вместе с компьютером.`)) return;
  syncSet(await api('sync:off')); toast('Отвязано');
}

// ── Музыка с выключенным экраном ──
// Huawei, Xiaomi и др. усыпляют фоновые приложения даже с уведомлением плеера: нужны «без ограничений батареи» + свой автозапуск
const BG = { free: null, vendor: false, brand: '', strict: false };
const isHw = () => /huawei|honor/i.test(BG.brand);
async function bgRefresh() {
  if (!NATIVE || !NATIVE.bg) return;
  try { Object.assign(BG, await NATIVE.bg('status')); } catch { return; }
  if (['me', 'bg'].includes(cur().kind) && $('#sheet').hidden) { const y = scrollY; render(); scrollTo(0, y); }
}
const bgVendorHint = () => isHw()
  ? 'Кнопка откроет «Батарею»: там «Запуск приложений» → Linkbox → выключите «Управлять автоматически» и в окне включите все три: «Автозапуск», «Косвенный запуск», «Работа в фоне».'
  : 'Найдите Linkbox и разрешите автозапуск / работу в фоне.';
function bgPageHtml() {
  if (BG.free === null) return '<div class="spin"></div>';
  const ok = BG.free;
  return `<div class="page-note">${ok ? '<b>✓ Ограничения батареи сняты</b> — музыка играет и с выключенным экраном.' : 'Телефон может остановить музыку, когда экран выключен. Разрешите Linkbox работать в фоне.'}</div>
      ${BG.vendor ? `<div class="page-note">На ${esc(BG.brand)} ещё и свой «Запуск приложений»: ${bgVendorHint()}</div>` : ''}
      <div class="btns">${ok ? '' : `<button class="btn primary" data-a="bgask">Разрешить работу в фоне</button>`}${BG.vendor ? `<button class="btn" data-a="bgvendor">Запуск приложений</button>` : ''}</div>`;
}
// Один раз — при первом включении музыки, если телефон ограничивает Linkbox
function bgHint() {
  if (!NATIVE || BG.free !== false) return;
  try { if (localStorage.getItem('lbx.bgHint')) return; localStorage.setItem('lbx.bgHint', '1'); } catch { }
  const box = sheet(`<div class="sh-title">Чтобы музыка не останавливалась с выключенным экраном</div>
    <div class="sub" style="margin:0 14px 10px">${esc(BG.brand)} усыпляет приложения в фоне. Разрешите Linkbox работать в фоне${BG.vendor ? `, затем откройте «Запуск приложений». ${bgVendorHint()}` : '.'} Это нужно один раз, потом — «Я» → «Работа в фоне».</div>`
    + shIt('ask', 'check', 'Разрешить работу в фоне')
    + (BG.vendor ? shIt('vendor', 'gear', 'Запуск приложений') : '')
    + shIt('later', 'x', 'Не сейчас'));
  box.onclick = e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    const k = b.dataset.s;
    if (k === 'ask') { bgAsk(); if (BG.vendor) b.remove(); else closeSheet(); }
    else if (k === 'vendor') { closeSheet(); NATIVE.bg('vendor'); }
    else closeSheet();
  };
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) bgRefresh(); });
window.addEventListener('focus', bgRefresh);
// Системный вопрос открывается поверх страницы (она не скрывается) — следим минуту, пока не ответят
async function bgAsk() {
  await NATIVE.bg('ask');
  for (let i = 0; i < 60 && !BG.free; i++) { await new Promise(r => setTimeout(r, 1000)); await bgRefresh(); }
  if (BG.free) toast('Готово: музыка будет играть и с выключенным экраном');
}

// Плеер сам перешёл на другой трек (кончился, кнопки в шторке или на наушниках) или сам дополнил очередь
// Одна сверка с плеером за раз: её зовут и смена трека, и смена очереди, и «тот же трек, но у страницы другой»
let adopting = null;
function adoptQueue() {
  if (!adopting) adopting = adoptQueueNow().finally(() => { adopting = null; });
  return adopting;
}
async function adoptQueueNow() {
  let r; try { r = await NATIVE.playerTracks(); } catch { return; }
  const st = r.state || {};
  if (!r.tracks || !r.tracks.length) return;
  Q.ids = remember(r.tracks); Q.idx = Math.max(0, Math.min(st.idx || 0, Q.ids.length - 1));
  Q.ctx = st.ctx || ''; Q.repeat = st.repeat || 'off';
  const have = new Set(Q.ids); Q.base = Q.base.filter(id => have.has(id));
  const inBase = new Set(Q.base); for (const id of Q.ids) if (!inBase.has(id)) Q.base.push(id);
  if (LS.id !== Q.ids[Q.idx]) { playedMarked = false; listenStart(Q.ids[Q.idx]); }
  renderNow(); saveQ();
}
// Перенос с компьютера: адрес из QR-кода (http://<компьютер>:<порт>/t/<ключ>) → библиотека целиком
const isTransfer = u => /^https?:\/\/[\w.-]+(?::\d+)?\/t\/[\w-]{20,}$/.test(String(u || '').trim());
// Запрос к компьютеру: ответ — не дольше ms (тело — ещё до минуты: библиотека бывает большой). Компьютер недоступен так,
// что пакеты молча пропадают (брандмауэр Windows, телефон не в той сети, VPN, изоляция клиентов у роутера), — ошибка
// «не отвечает» через несколько секунд. Раньше «Связываюсь с компьютером…» крутилось минутами, пока не сдастся сама сеть
async function pcFetch(url, opts = {}, ms = 8000) {
  const ac = new AbortController();
  let t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    clearTimeout(t); t = setTimeout(() => ac.abort(), 60e3);
    const d = await r.json().catch(e => { if (ac.signal.aborted) throw e; return {}; });
    return { r, d };
  } catch (e) {
    throw ac.signal.aborted ? Object.assign(new Error('Компьютер не отвечает'), { noAnswer: true }) : e;
  } finally { clearTimeout(t); }
}
// Компьютер не ответил: что проверить. Адрес — из QR-кода: видно, куда телефон стучался (в окне QR-кода он тот же)
function pcNoAnswer(url) {
  let host = ''; try { host = new URL(url).hostname; } catch { }
  return `<div class="sh-title">Компьютер не отвечает</div>
    <div class="sub" style="margin:0 14px 8px">Телефон не дождался ответа${host ? ` от ${esc(host)}` : ''}. Проверьте:</div>
    <div class="sub" style="margin:0 14px 12px;line-height:1.5">• телефон и компьютер — в одной сети Wi-Fi (не гостевой, не мобильный интернет);<br>
      • VPN на телефоне и на компьютере выключен (или в нём разрешена локальная сеть);<br>
      • в окне QR-кода на компьютере нет предупреждения Windows — если есть, нажмите там кнопку;<br>
      • у компьютера несколько адресов — выберите там другой и отсканируйте ещё раз.</div>`
    + shIt('retry', 'sync', 'Попробовать ещё раз') + shIt('no', 'x', 'Закрыть');
}
const noAnswer = e => !!(e && (e.noAnswer || /связи|интернет|отвечает|timeout|failed|не открывается|network/i.test(e.message)));
async function transferFrom(url) {
  closeSheet();
  const box = sheet(`<div class="sh-title">Компьютер</div><div class="spin"></div><div class="sub" style="text-align:center">Связываюсь с компьютером…</div>`);
  let d;
  try {
    const x = await pcFetch(url.trim().replace('/t/', '/api/transfer/'));
    d = x.d;
    if (!x.r.ok) throw new Error(d.error || `Компьютер ответил ${x.r.status}`);
  } catch (e) {
    if (!noAnswer(e)) { box.innerHTML = `<div class="sh-title">Компьютер</div><div class="empty">${esc(e.message)}</div>`; return; }
    box.innerHTML = pcNoAnswer(url);
    box.onclick = ev => { const a = ev.target.closest('[data-s]')?.dataset.s; if (a === 'retry') transferFrom(url); else if (a === 'no') closeSheet(); };
    return;
  }
  const nl = d.tracks.filter(t => t.liked).length, np = (d.playlists || []).length;
  box.innerHTML = `<div class="sh-title">Компьютер${d.from ? ` «${esc(d.from)}»` : ''}</div>
    <div class="sub" style="margin:0 14px 10px">На нём ${tracksWord(d.tracks.length)} · лайков ${nl} · плейлистов ${np}. Библиотеки объединятся и дальше будут одинаковыми: добавили трек или лайк в одном месте — он появится и в другом. То, что есть на телефоне, останется.</div>`
    + shIt('go', 'sync', 'Связать и объединить') + shIt('no', 'x', 'Отмена');
  box.onclick = async e => {
    const a = e.target.closest('[data-s]')?.dataset.s; if (!a) return;
    if (a === 'no') return closeSheet();
    box.onclick = null;
    box.innerHTML = '<div class="spin"></div><div class="sub" style="text-align:center">Объединяю библиотеки…</div>';
    const before = new Set(Object.keys(L.tracks));
    let r, linked = false;
    try {
      const st = await api('sync:link', url);
      if (st && st.old) r = await api('lib:import', d); // Linkbox на компьютере старый — просто перенос
      else { linked = true; syncSet(st); }
      L = await api('lib:get');
    } catch (err) {
      if (noAnswer(err)) { box.innerHTML = pcNoAnswer(url); box.onclick = ev => { const a = ev.target.closest('[data-s]')?.dataset.s; if (a === 'retry') transferFrom(url); else if (a === 'no') closeSheet(); }; return; }
      closeSheet(); return toast(err.message, 'error');
    }
    if (linked) {
      const ids = d.tracks.map(t => t.id).filter(id => L.tracks[id]);
      r = { tracks: ids.length, ids, added: ids.filter(id => !before.has(id)).length, liked: ids.filter(id => L.tracks[id].liked), playlists: np };
    }
    S.tab = 'lib'; S.stack = []; S.libChip = 'all'; S.q = ''; render(true); renderNow(); loadHome(true);
    const size = n => mb(n * 4e6);
    const b2 = sheet(`<div class="sh-title">${linked ? `Готово: вместе с «${esc(d.from || 'компьютером')}»` : `Перенесено: ${tracksWord(r.tracks)}`}</div>
      <div class="sub" style="margin:0 14px 10px">С компьютера новых — ${r.added}, плейлистов — ${r.playlists}.${linked ? ' Дальше синхронизируется само, когда телефон и компьютер в одной сети.' : ''} Играет из интернета; чтобы слушать без него — скачайте на телефон.</div>`
      + (r.liked.length ? shIt('likes', 'heart', `Скачать лайки (${r.liked.length}, ≈ ${size(r.liked.length)})`) : '')
      + shIt('all', 'down', `Скачать всё (${r.ids.length}, ≈ ${size(r.ids.length)})`) + shIt('later', 'x', 'Не сейчас'));
    b2.onclick = async e2 => {
      const k = e2.target.closest('[data-s]')?.dataset.s; if (!k) return;
      closeSheet();
      if (k === 'likes') await dlMany(r.liked); else if (k === 'all') await dlMany(r.ids);
    };
  };
}
// Отчёт об ошибках: телефон, версии, неудачные скачивания с причинами, журнал приложения → «Поделиться»
async function sendReport() {
  const i = NATIVE.info, fails = Object.entries(DL.failed).slice(0, 60).map(([id, why]) => { const t = T(id); return `- ${t ? `${t.artist} — ${t.title}` : id} (${t && t.url ? t.url : t && t.search ? 'поиск: ' + t.search : ''}): ${why}`; });
  const log = await NATIVE.logs(250).catch(() => '');
  const ua = navigator.userAgent.match(/Chrome\/[\d.]+/);
  const text = `Отчёт Linkbox ${i.version} (${i.code})\n${i.device} · Android API ${i.sdk} · WebView ${ua ? ua[0] : '?'}\nТреков: ${L.order.length}, скачано: ${Object.keys(DL.done).length}, не скачалось: ${Object.keys(DL.failed).length}\n\n`
    + (fails.length ? `Не скачалось:\n${fails.join('\n')}\n\n` : '') + `Журнал:\n${log || '(пусто)'}`;
  if (confirm(`Передать этот отчёт через «Поделиться»?\n\n${text}`)) NATIVE.share(text, 'Отчёт об ошибках Linkbox');
}
// Много треков сразу — без лишнего вопроса «Скачать N?» (уже спросили)
async function dlMany(ids) {
  ids = [...new Set(ids)].filter(id => canRetrieve(L.tracks[id]) && !DL.done[id] && !DL.busy.has(id));
  if (!ids.length) return toast('Уже скачано');
  if ((NATIVE.info.sdk || 99) < 29 && !(await NATIVE.perm('storage'))) return toast('Разрешите Linkbox сохранять файлы — и нажмите «Скачать» ещё раз', 'error');
  NATIVE.perm('notifications').catch(() => { });
  dlSet(await NATIVE.dl('add', ids.map(id => NATIVE.slim(L.tracks[id]))));
  toast(`Скачиваю ${tracksWord(ids.length)} в «${DL.folder}» — можно закрыть приложение`);
}
function openIncomingGift(text) {
  closeSheet();
  const generation = ++GIFT.generation;
  GIFT.text = text; GIFT.reviewText = '';
  const box = sheet('<div class="sh-title">Входящий плейлист</div><div class="page-note">Проверяю файл… Ничего не добавляется в библиотеку и воспроизведение не запускается.</div>');
  GIFT.active = true;
  Promise.resolve().then(() => api('gift:inspect', text)).then(packet => {
    if (generation !== GIFT.generation || !GIFT.active) return;
    const tracks = Array.isArray(packet?.tracks) ? packet.tracks : [];
    if (!packet || !Array.isArray(packet.tracks)) throw new Error('Файл не содержит плейлист');
    GIFT.reviewText = typeof packet.reviewText === 'string' ? packet.reviewText : '';
    const serial = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${generation.toString(36)}`;
    const projected = tracks.map((t, i) => {
      const url = typeof t?.url === 'string' ? t.url : '';
      const id = `lbxgift-${serial}-${i}`;
      const needsSource = !!t?.needsSource || !url;
      return { ...t, id, title: String(t?.title || 'Без названия'), artist: String(t?.artist || ''), url, needsSource, exactSource: !!url && !needsSource, unavail: !url || needsSource, giftPlaceholder: !url || needsSource };
    });
    GIFT.ids = projected.map(t => t.id); GIFT.page = 0;
    for (const t of projected) tmp.set(t.id, t); // ephemeral lookup only; never touches L.tracks/library
    const picks = new Map(), pageSize = 100;
    const paint = () => {
      box.onclick = handlePreview;
      const start = GIFT.page * pageSize;
      const rows = projected.slice(start, start + pageSize).map((t, i) => `<div class="sh-it" style="justify-content:flex-start;gap:12px;cursor:default"><span style="min-width:26px;opacity:.65">${start + i + 1}</span><span style="min-width:0;flex:1"><b>${esc(t.title)}</b><small style="display:block">${esc(t.artist || 'Исполнитель не указан')}${t.giftPlaceholder ? ' · Нет ссылки для воспроизведения' : ''}</small></span>${t.needsSource ? `<button class="btn" data-gift-candidate="${esc(t.id)}">Найти версию</button>` : ''}</div>`).join('');
      const pages = Math.ceil(projected.length / pageSize), canListen = projected.some(t => !t.needsSource);
      const pager = pages > 1 ? `<div class="btns"><button class="btn" data-gift-page="prev" ${GIFT.page ? '' : 'disabled'}>Назад</button><span class="page-note">${GIFT.page + 1} / ${pages}</span><button class="btn" data-gift-page="next" ${GIFT.page + 1 < pages ? '' : 'disabled'}>Дальше</button></div>` : '';
      box.innerHTML = `<div class="sh-title">${esc(String(packet.name || 'Входящий плейлист'))}</div><div class="page-note">${tracksWord(projected.length)} · без ссылки: ${projected.filter(t => t.giftPlaceholder).length}. Предпросмотр не скачивает аудио и не меняет библиотеку.${projected.some(t => t.needsSource) ? ' «Слушать» включит только позиции со ссылкой.' : ''}</div><div style="max-height:52vh;overflow:auto">${rows}</div>${pager}<div class="page-note">${picks.size ? 'Выбранные вами версии войдут в плейлист, только если вы подтвердите сохранение.' : '«Слушать» — только в очередь. «Сохранить» — добавить в библиотеку.'}</div><div class="btns"><button class="btn" data-gift="close">Закрыть</button><button class="btn" data-gift="save" ${GIFT.reviewText ? '' : 'disabled'}>Сохранить плейлист</button><button class="btn primary" data-gift="listen" ${canListen ? '' : 'disabled'}>Слушать</button></div>`;
    };
    const handlePreview = e => {
      const candidate = e.target.closest('[data-gift-candidate]')?.dataset.giftCandidate;
      if (candidate && GIFT.active && generation === GIFT.generation) { giftCandidateSheet(candidate, selected => { if (selected) { const k = projected.findIndex(t => t.id === candidate); if (k >= 0) { projected[k] = selected; picks.set(k, selected.url); } tmp.set(candidate, selected); } paint(); }); return; }
      const page = e.target.closest('[data-gift-page]')?.dataset.giftPage;
      if (page) { GIFT.page = Math.max(0, Math.min(Math.ceil(projected.length / pageSize) - 1, GIFT.page + (page === 'next' ? 1 : -1))); paint(); return; }
      const action = e.target.closest('[data-gift]')?.dataset.gift;
      if (action === 'close') { closeSheet(); return; }
      if (action === 'save' && GIFT.active && generation === GIFT.generation && GIFT.reviewText) { const source = GIFT.reviewText; GIFT.active = false; GIFT.text = ''; GIFT.reviewText = ''; saveIncomingGift(source, Array.from(picks, ([index,url]) => ({index,url}))); return; }
      if (action !== 'listen' || !GIFT.active || generation !== GIFT.generation) return;
      const ids = projected.filter(t => !t.needsSource).map(t => t.id); if (!ids.length) return;
      const coreTemps = window.LBX_BACKEND?.core?.tempTracks;
      for (const t of projected) { if (t.needsSource) { tmp.delete(t.id); coreTemps?.delete?.(t.id); } else coreTemps?.set?.(t.id, t); }
      GIFT.active = false; GIFT.generation++;
      GIFT.ids = []; GIFT.text = '';
      closeSheet();
      // Deliberate user action is the only point that replaces the playback queue or starts audio.
      Q.shuffle = false; playList(ids, 0, 'gift');
    };
    paint(); GIFT.paint = paint;
  }).catch(error => {
    if (generation !== GIFT.generation || !GIFT.active) return;
    GIFT.active = false;
    sheet(`<div class="sh-title">Не удалось открыть плейлист</div><div class="page-note">${esc(error?.message || 'Файл повреждён или имеет неподдерживаемый формат.')}</div><button class="sh-it" data-gift="close">Закрыть</button>`).onclick = e => { if (e.target.closest('[data-gift]')) closeSheet(); };
  });
}
async function giftCandidateSheet(id, onPick, query = '') {
  const request = ++GIFT.candidateGeneration;
  const t = tmp.get(id); if (!t || !t.needsSource) return;
  const core = window.LBX_BACKEND?.core;
  core?.tempTracks?.set?.(id, t);
  const head = `<div class="sh-head"><div class="grow"><b>${esc(t.title)}</b><small>${esc(t.artist || '')}</small></div></div>`;
  const box = sheet(`${head}<div class="sh-title">Выберите версию вручную. Воспроизведение не начнётся.</div><label class="search" style="margin:8px 6px"><input id="giftQ" type="search" value="${esc(query)}" placeholder="Поиск версии"></label><div class="spin"></div><button class="sh-it" data-gift-cancel>Назад к плейлисту</button>`);
  box.onclick = e => { if (request===GIFT.candidateGeneration && e.target.closest('[data-gift-cancel]')) { GIFT.candidateGeneration++; onPick(null); } };
  let r;
  try { r = await api('track:candidates', id, query); }
  catch (error) { if (request !== GIFT.candidateGeneration || !GIFT.active) return; box.innerHTML = `${head}<div class="empty">${esc(error?.message || 'Не удалось найти версии')}</div><button class="sh-it" data-gift-cancel>Назад к плейлисту</button>`; box.onclick = e => { if (e.target.closest('[data-gift-cancel]')) onPick(null); }; return; }
  if (request !== GIFT.candidateGeneration || !GIFT.active) return;
  box.innerHTML = `${head}<div class="sh-title">Выберите версию вручную. Воспроизведение не начнётся.</div><label class="search" style="margin:8px 6px"><input id="giftQ" type="search" value="${esc(r.query || query)}" placeholder="Поиск версии"></label>${(r.list || []).map((c, i) => `<button class="sh-cand" data-gift-c="${i}"><div class="grow"><b>${esc(c.title)}</b><small>${esc(c.channel || '')}${c.duration ? ' · ' + fmt(c.duration) : ''}</small></div></button>`).join('') || '<div class="empty">Ничего не нашлось</div>'}<button class="sh-it" data-gift-cancel>Назад к плейлисту</button>`;
  const input = box.querySelector('#giftQ');
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); giftCandidateSheet(id, onPick, input.value.trim()); } };
  box.onclick = e => {
    if (request !== GIFT.candidateGeneration || !GIFT.active) return;
    if (e.target.closest('[data-gift-cancel]')) { GIFT.candidateGeneration++; onPick(null); return; }
    const button = e.target.closest('[data-gift-c]'); if (!button) return;
    const candidate = r.list[+button.dataset.giftC];
    const selected = window.LBX_INCOMING_GIFT?.selectCandidate(t, candidate?.url);
    if (!selected) { toast('Выберите действующую ссылку на YouTube', 'error'); return; }
    GIFT.candidateGeneration++; tmp.set(id, selected); core?.tempTracks?.set?.(id, selected); onPick(selected);
    toast('Версия выбрана для этой позиции.');
  };
}
async function saveIncomingGift(text, picks = []) {
  if (PORTABLE.busy) return;
  PORTABLE.busy = true; closeSheet();
  const generation = GIFT.generation;
  try {
    const scoped = picks.length ? await api('gift:selections', text, picks) : text;
    const r = await api('portable:review', scoped);
    if (generation !== GIFT.generation) { if (r?.token) await api('portable:cancel', r.token); return; }
    if (!r || !r.token || !r.summary) throw new Error('Не удалось подготовить сохранение плейлиста');
    PORTABLE.token = r.token;
    const additions = portableCount(r.summary.addedTracks) + portableCount(r.summary.addedPlaylists);
    if (!additions) await portableCancel(r.token);
    const box = sheet(`<div class="sh-title">Проверьте сохранение</div>${portableSummaryHtml(r)}${additions ? '<div class="sub" style="margin:0 14px 10px">Ничего не сохранится, пока вы явно не подтвердите действие.</div>' : '<div class="page-note">Новых данных нет — сохранение ничего не изменит.</div>'}<div class="btns"><button class="btn" data-gift-save="cancel">Отмена</button>${additions ? '<button class="btn primary" data-gift-save="apply">Сохранить</button>' : ''}</div>`);
    box.onclick = async e => {
      const action = e.target.closest('[data-gift-save]')?.dataset.giftSave;
      if (!['cancel', 'apply'].includes(action) || PORTABLE.busy) return;
      const token = PORTABLE.token; PORTABLE.busy = true;
      if (action === 'cancel') { await portableCancel(token); closeSheet(); PORTABLE.busy = false; return; }
      const button = box.querySelector('[data-gift-save="apply"]'); if (button) button.disabled = true;
      try {
        const result = await api('portable:apply', token);
        PORTABLE.token = null;
        if (!result?.applied) throw new Error('Предварительный просмотр устарел. Откройте плейлист ещё раз.');
        L = await api('lib:get'); closeSheet(); render(); renderNow(); loadHome(true); toast('Плейлист сохранён');
      } catch (error) { await portableCancel(token); closeSheet(); toast(error.message || 'Плейлист не сохранён', 'error'); }
      finally { PORTABLE.busy = false; }
    };
  } catch (error) { if (generation === GIFT.generation) { await portableCancel(); closeSheet(); toast(error.message || 'Не удалось подготовить сохранение', 'error'); } }
  finally { PORTABLE.busy = false; }
}
async function receiveGiftFromPicker() {
  if (!NATIVE || !window.__lbn || GIFT.active) return;
  try {
    const text = await window.__lbn.call('portableOpen');
    if (text != null) openIncomingGift(text); // same bounded local picker read, gift:inspect only; never portable:apply
  } catch (error) { toast(error?.message || 'Не удалось прочитать файл .lbxshare', 'error'); }
}
function openShared(text) {
  if (isTransfer(text)) return transferFrom(text);
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/);
  if (m) return openLink(m[0]);
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200); if (!q) return;
  closeSheet(); if (!$('#player').hidden) closePlayer();
  S.tab = 'search'; S.stack = []; render(true); runSearch(q);
}
async function nativeStart() {
  $('#pair').hidden = true;
  try { L = await api('lib:get'); } catch (e) { toast('Библиотека не открылась: ' + e.message, 'error'); }
  restoreQ();
  NATIVE.hooks.toast = toast;
  // Сайт не отдал звук — нашлась та же песня на другом сайте. Говорим только про то, что играет сейчас
  NATIVE.hooks.onSwap = e => {
    if (e.id === Q.ids[Q.idx]) toast(`${e.from ? e.from + ' не отдал' : 'Не играл'} «${e.title}» — играет с ${e.to}`);
  };
  NATIVE.hooks.onTrack = s => {
    if (!s.id || Q.idx < 0) return; // Q.idx < 0 — страница как раз собирает новую очередь (волна)
    if (Q.ids[s.idx] === s.id) Q.idx = s.idx;
    else { const k = Q.ids.indexOf(s.id); if (k < 0) return adoptQueue(); Q.idx = k; }
    if (LS.id !== s.id) { playedMarked = false; listenStart(s.id); }
    renderNow(); saveQ();
  };
  NATIVE.hooks.onQueue = () => { if (Q.idx >= 0 || !Q.ids.length) adoptQueue(); };
  // Плеер играет тот же трек, а у страницы «сейчас» другой — догоняем (плеер присылает состояние раз в секунду). Сразу после
  // своей команды не спорим: плеер её ещё выполняет; не чаще раза в 5 с, чтобы не сверяться без конца
  let sameAt = 0;
  NATIVE.hooks.onSame = s => {
    if (!s.id || Q.idx < 0 || Q.ids[Q.idx] === s.id || Date.now() - qSentAt < 2000 || Date.now() - sameAt < 5000) return;
    sameAt = Date.now(); NATIVE.hooks.onTrack(s);
  };
  NATIVE.hooks.netDown = list => { const was = NET.down.join(); NET.down = list || []; if (was !== NET.down.join()) paintNet(); };
  if (NATIVE.netDown) NATIVE.netDown().then(l => { NET.down = Array.isArray(l) ? l : []; paintNet(); }, () => { });
  NATIVE.on('dl', dlSet);
  NATIVE.on('share', openShared);
  if (window.LBX_INCOMING_GIFT) window.LBX_INCOMING_GIFT.init(openIncomingGift, msg => toast(msg, 'error'));
  NATIVE.on('perm', p => { if (p && p.what === 'storage' && p.ok) toast('Готово — нажмите «Скачать» ещё раз'); });
  NATIVE.on('update:progress', p => { UPD.p = Math.min(1, +p || 0); paintUpd(); });
  NATIVE.on('update:error', msg => { UPD.p = null; toast(msg, 'error'); paintUpd(); });
  NATIVE.onBackend((ch, d) => {
    if (ch === 'toast' && d) toast(d.text, d.kind);
    else if (ch === 'tracks:meta') metaPatch(d);
    else if (ch === 'releases:new' && d) { rel = d; relAt = Date.now(); if (cur().kind === 'home') render(); }
    else if (ch === 'sync') syncSet(d);
    else if (ch === 'lib:remote') { clearTimeout(reloadTimer); reloadTimer = setTimeout(reloadLib, 200); } // пришло с компьютера
  });
  window.LBX_BACK = () => {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (!$('#player').hidden) { closePlayer(); return true; }
    if (S.stack.length) { back(); return true; }
    if (S.tab === 'search' && (LK || SR.q)) { LK = null; SR.q = ''; SR.d = {}; SR.seq++; render(true); return true; }
    if (S.tab !== 'home') { S.tab = 'home'; render(true); return true; }
    return false;
  };
  render(); renderNow(); loadHome(); fxApply(true);
  NATIVE.dl('status').then(dlSet, () => { });
  api('sync:status').then(syncSet, () => { });
  bgRefresh();
  await adoptQueue();
  const shared = NATIVE.takeShare(); if (shared) openShared(shared);
  setTimeout(() => updCheck(false), 4000);
  setInterval(() => updCheck(false), 12 * 3600e3);
}

applyLook();
start();
