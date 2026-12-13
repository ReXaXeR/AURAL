'use strict';
// Linkbox — интерфейс. Данные приходят из главного процесса через window.lbx.
// Код разложен по файлам src/app/*.js; они подключаются по порядку в index.html и видят переменные друг друга.
// Общее: короткие помощники ($, esc, fmt…), состояние (библиотека L, очередь Q, экран view), уведомления, события от главного процесса, есть ли интернет.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Длина списка: «18 ч 19 мин», «42 мин»
const fmtLong = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600); return h ? `${h} ч ${Math.floor(s % 3600 / 60)} мин` : `${Math.max(1, Math.round(s / 60))} мин`; };
const fmt = s => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const icon = n => `<svg><use href="#i-${n}"/></svg>`;
const urlPart = u => encodeURIComponent(u).replace(/['()*!]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); // и для url('…') в стиле
const thumb = u => u ? `lbx://app/thumb/?u=${urlPart(u)}` : '';
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return `${n} ${m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c}`; };
const tracksWord = n => plural(n, 'трек', 'трека', 'треков');

let L = { tracks: {}, order: [], playlists: [], settings: {} };
const tmp = new Map();                // треки из предпросмотра, ещё не в библиотеке
// Не больше 20 000: автоволна часами, поиски и главная иначе копили бы их без конца. Выбрасываются самые старые —
// кроме тех, что в очереди, в списках на экранах и в самой разметке (по ним ещё можно нажать), и кроме 5000 самых
// свежих: только что пришедшая пачка (поиск, большой плейлист) ещё не на экране, но сейчас будет
{
  const set = tmp.set.bind(tmp);
  tmp.set = (k, v) => {
    tmp.delete(k); set(k, v);
    if (tmp.size > 20000) {
      const keep = new Set();
      try { Q.ids.forEach(id => keep.add(id)); for (const l of Object.values(LISTS)) if (Array.isArray(l)) l.forEach(id => keep.add(id)); } catch { }
      document.querySelectorAll('[data-id]').forEach(el => keep.add(el.dataset.id));
      let i = 0;
      const old = tmp.size - 5000;
      for (const id of tmp.keys()) { if (tmp.size <= 15000 || i++ >= old) break; if (!keep.has(id)) tmp.delete(id); }
    }
    return tmp;
  };
}
const dl = new Map();                 // id → процент скачивания
let view = { name: 'home' };
let filter = '', sort = 'added', filterTimer = 0;
let preview = null;                   // { input, res }
const Q = { ids: [], idx: -1, base: [], shuffle: false, repeat: 'off', ctx: null, waveIds: new Set() };
const hist = [];                     // что звучало в этой сессии (для волны — без повторов)
let whisper = { bin: false, model: false, script: '' };
let acid = { fpcalc: false, key: false, hint: '' };   // запасное узнавание AcoustID
let netOnline = navigator.onLine;                     // есть ли интернет (уточняет главный процесс)
let offSt = null;                                     // фоновое скачивание: { queue, active, have, total, paused, root }
let cachedIds = new Set();                            // треки в кэше прослушивания — тоже играют без сети
const isAvail = t => !!t && (!!t.file || cachedIds.has(t.id));
const audioEls = [$('#audio'), $('#audio2')]; // два плеера — для кроссфейда
let audio = audioEls[0];
FX.init(audioEls[0], audioEls[1]);
const on = (ev, fn) => audioEls.forEach(el => el.addEventListener(ev, e => { if (el === audio) fn(e); }));

const T = id => L.tracks[id] || tmp.get(id);

// ── Toasts ──
function toast(text, kind = '') {
  lbx.terminal({event: 'notice', text: String(text)});
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 2800);
}
lbx.on('toast', d => toast(d.text, d.kind));
// Изменения с телефона — перечитываем библиотеку
let remoteTimer = null;
lbx.on('lib:remote', () => { clearTimeout(remoteTimer); remoteTimer = setTimeout(async () => {
  const old = L.tracks;
  L = await lbx.getLibrary();
  // Удалённые на телефоне — и из очереди здесь (иначе плавный переход или перезапуск спотыкались бы о них)
  const gone = Q.ids.filter(id => old[id] && !L.tracks[id]);
  if (gone.length) dropFromQueue(gone, old);
  if (['library', 'liked', 'downloaded', 'playlist', 'broken', 'smart', 'lib'].includes(view.name) && document.activeElement?.id !== 'filter') { const y = $('#view').scrollTop; render(); $('#view').scrollTop = y; } else renderSide();
  renderNow();
}, 400); });
lbx.on('track:changed', t => {
  const was = L.tracks[t.id]; if (!was) return;
  const vis = isBad(was) !== isBad(t) || !!was.altReason !== !!t.altReason;
  L.tracks[t.id] = t; patchRow(t.id);
  if (vis) { clearTimeout(chgTimer); chgTimer = setTimeout(() => view.name === 'broken' ? render() : renderSide(), 400); }
});
let chgTimer = null;
const isBad = t => !!(t && t.unavail && !t.alt);
const REASON = { age: 'с ограничением 18+ (YouTube без входа не отдаёт)', drm: 'защищён от копирования', preview: 'есть только 30-секундным отрывком', geo: 'заблокирован в стране', gone: 'удалён с сайта', nf: 'не нашёлся на YouTube', manual: 'заменён вручную' };
function brokenSub() {
  const nB = L.order.filter(id => isBad(L.tracks[id])).length, nA = L.order.filter(id => L.tracks[id]?.altReason).length;
  return `${nB} без замены · ${nA} заменено с YouTube`;
}
// Выбор замены с YouTube: свой запрос, 8 вариантов, текущая отмечена
async function pickReplacement(id, q) {
  const t = T(id); if (!t || !L.tracks[id]) return;
  menuStamp = performance.now();
  const m = $('#menu'); m.hidden = false; m.classList.remove('flip'); m.classList.add('pick');
  Object.assign(m.style, { left: '50%', top: '12%', transform: 'translateX(-50%)' });
  const why = t.unavail ? `Оригинал ${REASON[t.unavail] || 'недоступен'}.` : t.altReason ? `Оригинал ${REASON[t.altReason]}, сейчас играет замена.` : 'Выберите другую версию — будет играть она.';
  const head = (query, body) => `<div class="pk-head">Замена для «${esc(t.title)}»${t.artist ? ' — ' + esc(t.artist) : ''}</div>
    <div class="pk-sub">${why}${t.duration ? ` Длительность оригинала ${fmt(t.duration)}.` : ''}</div>
    <form><input value="${esc(query)}" placeholder="Исполнитель — название" spellcheck="false"><button class="btn primary">Искать</button></form>
    <div class="pk-list">${body}</div>`;
  m.innerHTML = head(q || '', '<div class="pk-empty">Ищу на YouTube…</div>');
  menuCancel = () => m.classList.remove('pick');
  let r;
  try { r = await lbx.candidates(id, q || ''); } catch (e) { r = { query: q || '', list: [], err: errText(e) }; }
  if (m.hidden || !m.classList.contains('pick')) return;
  const close = () => { closeMenuSilently(); m.classList.remove('pick'); };
  m.innerHTML = head(r.query, r.list.map((c, i) => `<div class="pk${t.alt === c.url ? ' cur' : ''}" data-i="${i}"><i style="background-image:url('${thumb(c.thumb)}')"></i>
    <div><b title="${esc(c.title)}">${esc(c.title)}</b><small>${esc(c.channel)}${c.duration ? ' · ' + fmt(c.duration) : ''}${t.duration && c.duration && Math.abs(c.duration - t.duration) <= 5 ? ' · ✓ длительность совпадает' : ''}</small></div></div>`).join('')
    || `<div class="pk-empty">${esc(r.err || 'Ничего не нашлось — измените запрос')}</div>`);
  const inp = m.querySelector('input'); inp.focus();
  m.querySelector('form').onsubmit = e => { e.preventDefault(); pickReplacement(id, inp.value.trim() || r.query); };
  m.querySelectorAll('.pk').forEach(el => el.onclick = async () => {
    const c = r.list[+el.dataset.i]; close();
    const nt = await lbx.setAlt(id, c.url).catch(e => { toast(errText(e), 'error'); return null; });
    if (!nt) return;
    L.tracks[id] = nt; patchRow(id);
    if (view.name === 'broken') render(); else renderSide();
    toast(`Теперь «${t.title}» играет с YouTube: ${c.title}`);
    reloadIfCurrent(id); // src/app/player.js: играть ли — как хотел слушатель
  });
}
lbx.on('dl:done', t => { if (L.tracks[t.id] && t.title) L.tracks[t.id] = t; dl.delete(t.id); patchRow(t.id); sideCounts(); });
lbx.on('net:status', ({ online }) => setOnline(online));
lbx.on('offline:status', st => { offSt = st; if (st.online !== netOnline) setOnline(st.online); renderOffStatus(); });
window.addEventListener('online', () => lbx.netStatus().then(x => setOnline(x.online)));
window.addEventListener('offline', () => lbx.netStatus().then(x => setOnline(x.online)));
async function setOnline(on) {
  const changed = on !== netOnline;
  netOnline = on;
  if (changed && on && !coverRaw && Q.idx >= 0) pickCoverColor(T(Q.ids[Q.idx])?.thumb); // обложка без сети не загрузилась
  document.body.classList.toggle('offline', !on);
  if (!on) cachedIds = new Set(await lbx.cacheIds().catch(() => []));
  renderOffStatus();
  if (changed) { toast(on ? 'Интернет появился' : 'Нет интернета — играют скачанные треки'); if (!['settings', 'spotify'].includes(view.name)) render(); }
}
let sideTimer = 0;
const sideCounts = () => { clearTimeout(sideTimer); sideTimer = setTimeout(renderSide, 400); };
function renderOffStatus() {
  const el = $('#offStatus'); if (!el) return;
  const st = offSt;
  let html = '';
  if (!netOnline) html = `${icon('cloud-off')}<span>Нет интернета${st ? ` · скачано ${st.have}` : ''}</span>`;
  else if (st && (st.queue || st.active) && !st.paused) html = `${icon('down')}<span>Скачиваю: осталось ${st.queue + st.active}</span>`;
  else if (st && st.paused && st.have < st.total) html = `${icon('down')}<span>Скачивание на паузе</span>`;
  el.hidden = !html; el.innerHTML = html;
  el.title = st ? `Скачано ${st.have} из ${st.total} треков библиотеки` : '';
  if (view.name === 'settings' && $('#offInfo')) $('#offInfo').textContent = offText();
}
const offText = () => offSt ? `Скачано ${offSt.have} из ${offSt.total}${offSt.queue + offSt.active ? ` · в очереди ${offSt.queue + offSt.active}` : ''}${offSt.paused ? ' · на паузе' : ''}${!netOnline ? ' · нет интернета' : ''}` : '…';
lbx.on('track:buffering', () => toast('Подкачиваю трек — пара секунд…'));
lbx.on('tracks:meta', list => {
  for (const x of list) {
    const t = L.tracks[x.id] || tmp.get(x.id); if (t) Object.assign(t, x);
    if (Object.keys(x).some(k => k !== 'id' && k !== 'lufs' && k !== 'year')) patchRow(x.id); // громкость и год в строке не видны
    if ('lufs' in x) loudChanged(x.id);
  }
});
const dlPaint = new Set();
lbx.on('dl:progress', ({ id, pct }) => {
  const first = !dl.has(id); dl.set(id, pct);
  if (first) return patchRow(id); // кнопка «Скачать» → кружок: тут строка меняется
  if (dlPaint.has(id)) return;
  dlPaint.add(id);
  requestAnimationFrame(() => {
    dlPaint.delete(id);
    const p = dl.get(id); if (p == null) return;
    const v = Math.round(p);
    document.querySelectorAll(`.tr[data-id="${id}"] .dl-ring`).forEach(r => { r.style.setProperty('--p', p); r.title = `Скачивание ${v}%`; const i = r.querySelector('i'); if (i && i.textContent !== String(v)) i.textContent = v; });
  });
});
