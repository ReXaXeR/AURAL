'use strict';
// Списки треков: какие треки на экране, строка трека, боковое меню, отрисовка экранов, предпросмотр найденного по ссылке.
// ── Списки треков для экранов ──
// Все треки экрана — без фильтров
function viewBase() {
  if (view.name === 'liked') return L.order.filter(id => L.tracks[id]?.liked);
  if (view.name === 'downloaded') return L.order.filter(id => L.tracks[id]?.file);
  if (view.name === 'broken') return [...L.order.filter(id => isBad(L.tracks[id])), ...L.order.filter(id => L.tracks[id]?.altReason)];
  if (view.name === 'playlist') return (L.playlists.find(p => p.id === view.id)?.tracks || []).filter(id => L.tracks[id]);
  if (view.name === 'smart') { const s = smartDef(view.id); return s ? smartIds(s) : []; }
  return L.order.filter(id => L.tracks[id]);
}
function viewList() {
  let ids = viewBase();
  if (filter) {
    const f = filter.toLowerCase();
    ids = ids.filter(id => { const t = L.tracks[id]; return `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(f); });
  }
  const by = {
    title: (a, b) => a.title.localeCompare(b.title, 'ru'),
    artist: (a, b) => (a.artist || '').localeCompare(b.artist || '', 'ru') || a.title.localeCompare(b.title, 'ru'),
    duration: (a, b) => b.duration - a.duration,
    plays: (a, b) => (b.plays || 0) - (a.plays || 0),
  }[sort];
  if (by) ids = [...ids].sort((a, b) => by(L.tracks[a], L.tracks[b]));
  return foldVersions(ids);
}
// Версии одной песни (verOf — так их добавляет страница исполнителя): стоят под главной, в свёрнутой «папке».
// VG.kids — какие версии у главной в этом списке; VG.open — раскрытые папки
const VG = { open: new Set(), kids: new Map() };
function foldVersions(ids) {
  VG.kids = new Map();
  const inList = new Set(ids);
  for (const id of ids) { const m = L.tracks[id]?.verOf; if (m && m !== id && inList.has(m)) { if (!VG.kids.has(m)) VG.kids.set(m, []); VG.kids.get(m).push(id); } }
  if (!VG.kids.size) return ids;
  const out = [];
  for (const id of ids) {
    const m = L.tracks[id].verOf;
    if (m && m !== id && VG.kids.has(m)) continue;
    out.push(id);
    if (VG.open.has(id) && VG.kids.has(id)) out.push(...VG.kids.get(id));
  }
  return out;
}
// Весь список вместе с версиями из свёрнутых папок — для «Скачать всё»
function viewAll() { const ids = viewList(), kids = [...VG.kids.values()].flat(); return kids.length ? [...new Set([...ids, ...kids])] : ids; }
// Подпись и папка строки в списке библиотеки
function vgOpts(id) {
  const t = L.tracks[id], k = VG.kids.get(id);
  return { ver: t?.verOf && VG.kids.has(t.verOf) ? (t.verLabel || 'Версия') : '', fold: k ? { n: k.length, g: id, open: VG.open.has(id) } : null };
}
// Списки на экранах поиска и исполнителя: что играть по клику на строку (data-list у списка)
const LISTS = {};
// Нажали «N версий» — кто отвечает за этот список (data-vhost); без него — библиотека
const VFOLD = { lib: g => { if (VG.open.has(g)) VG.open.delete(g); else VG.open.add(g); const y = $('#main').scrollTop; render(); $('#main').scrollTop = y; } };
const versWord = n => plural(n, 'версия', 'версии', 'версий');
// Строки библиотеки: версии из раскрытой папки идут без номера
function libRowOpts(ids) { let n = 0; return ids.map(id => { const o = vgOpts(id); o.num = o.ver ? '' : ++n; return o; }); }
function libRowsHtml(ids, opts = libRowOpts(ids), from = 0, to = ids.length) { let s = ''; for (let i = from; i < to; i++) s += rowHtml(L.tracks[ids[i]], i, opts[i]); return s; }
// Длинный список (тысячи треков): сразу — строки, которые видно (и с запасом ниже), остальные дописываются следующими
// кадрами по 300. Раньше все строки строились одним куском: на 5000 треках окно замирало почти на полсекунды.
// Перерисовали на месте (лайк, изменения с телефона) — сразу строится до того места, где сейчас прокрутка
// Первым кадром — только то, что видно (с запасом в полэкрана): на 450 треках экран открывается за кадр-два, а не за 3–4
const TL = { gen: 0, rest: null, view: '', FIRST: 40, STEP: 120, ROW: 58 };
function tlFirst(n, inPlace) {
  const m = $('#main'), y = inPlace && m ? m.scrollTop : 0; // новый экран откроется сверху
  return Math.min(n, Math.max(TL.FIRST, Math.ceil((y + (m ? m.clientHeight * 1.5 : 1500)) / TL.ROW) + 10));
}
function tlFill(el, ids, opts, from) {
  const gen = ++TL.gen;
  const live = () => gen === TL.gen && el.isConnected; // перерисовали или ушли с экрана — старый список не дописываем
  const add = () => { const to = Math.min(ids.length, from + TL.STEP); el.insertAdjacentHTML('beforeend', libRowsHtml(ids, opts, from, to)); from = to; };
  const tick = () => { if (!live()) return; add(); if (from < ids.length) later(); else TL.rest = null; };
  const later = () => (document.hidden ? setTimeout(tick, 0) : requestAnimationFrame(tick));
  TL.rest = { all: () => { while (live() && from < ids.length) add(); } };
  later();
}
// Дописать всё сразу — перед тем как вернуть прокрутку глубоко в список («Назад»)
function tlAll() { if (TL.rest) TL.rest.all(); }

// num — номер на экране (по умолчанию i + 1); у версий в раскрытой папке номера нет: считаются только песни
function rowHtml(t, i, { inLib = true, ver = '', fold = null, num = i + 1, src: srcHtml = null, sub = '' } = {}) {
  const now = Q.ids[Q.idx] === t.id;
  const p = dl.get(t.id);
  const dlBtn = isBad(t) ? `<button class="ib fix" data-a="fix" title="Недоступен — найти замену на YouTube">${icon('search')}</button>` : t.file ? `<span class="ib hov done" title="Скачан">${icon('check')}</span>`
    : p != null ? `<span class="dl-ring" style="--p:${p}" title="Скачивание ${Math.round(p)}%"><i>${Math.round(p)}</i></span>`
      : `<button class="ib hov" data-a="dl" title="Скачать">${icon('down')}</button>`;
  const bad = isBad(t);
  // Подпись версии («Speed Up», «Remix · Imanbek») и кнопка папки с версиями
  const chips = ver || fold;
  const title = chips ? `<div class="t-title chips">${ver ? `<span class="vlabel" title="Версия песни">${esc(ver)}</span>` : ''}<span class="t-tt">${esc(t.title)}</span>${fold ? `<button class="vfold${fold.open ? ' open' : ''}" data-a="vfold" data-g="${esc(fold.g)}" title="${fold.open ? 'Свернуть версии' : 'Другие версии этой песни: speed up, remix, live…'}">${fold.n} ${versWord(fold.n).replace(/^\d+ /, '')}<i>›</i></button>` : ''}</div>`
    : `<div class="t-title">${esc(t.title)}</div>`;
  // Исполнитель — ссылка на его страницу
  const artist = t.artist ? artistLinks(t.artist) : '—';
  // Треки из каталога звучат с YouTube — вместо «Deezer» показываем альбом
  const src = /^(Deezer|Genius)$/.test(t.source || '') ? (t.album || 'YouTube') : /^youtube$/i.test(t.source || '') ? 'YouTube' : t.source;
  return `<div class="tr${now ? ' now' : ''}${!netOnline && !isAvail(t) ? ' na' : ''}${bad ? ' bad' : ''}${inLib && SEL.ids.has(t.id) ? ' sel' : ''}${ver ? ' vrow' : ''}" data-id="${esc(t.id)}" data-i="${i}" draggable="${inLib}"${ver ? ` data-ver="${esc(ver)}"` : ''}${fold ? ` data-fold="${fold.n}|${fold.open ? 1 : 0}|${esc(fold.g)}"` : ''}>
    <div class="n"><span class="num">${num}</span><button class="ib pi" data-a="play" data-ic="${now && !audio.paused ? 'pause' : 'play'}">${icon(now && !audio.paused ? 'pause' : 'play')}</button></div>
    <div class="t-main"><div class="t-cover" style="background-image:url('${thumb(t.thumb)}')"></div>
      <div class="t-text">${title}<div class="t-artist">${artist}${sub ? `<span class="t-when"> · ${esc(sub)}</span>` : ''}</div></div></div>
    <div class="t-src">${srcHtml != null ? srcHtml : t.alt && t.altReason ? `<span class="alt" title="Оригинал ${esc(REASON[t.altReason] || '')} — играет тот же трек с YouTube">${esc(t.source)} → YouTube</span>` : `<span>${esc(src)}</span>`}</div>
    <div class="t-dur">${t.duration ? fmt(t.duration) : ''}</div>
    <div class="t-act">
      <button class="ib hov${t.liked ? ' liked' : ''}" data-a="like" title="Лайк">${icon(t.liked ? 'heart-f' : 'heart')}</button>
      ${dlBtn}
      <button class="ib hov" data-a="more" title="Ещё">${icon('more')}</button>
    </div></div>`;
}
function patchRow(id) {
  const t = T(id); if (!t) return;
  document.querySelectorAll(`.tr[data-id="${id}"]`).forEach(el => {
    if (el.closest('#queue')) return;
    // подпись версии и папку берём со старой строки
    const f = (el.dataset.fold || '').split('|');
    const w = document.createElement('div'); w.innerHTML = rowHtml(t, +el.dataset.i, { inLib: !!L.tracks[id] && el.getAttribute('draggable') === 'true', ver: el.dataset.ver || '', fold: el.dataset.fold ? { n: +f[0], open: f[1] === '1', g: f.slice(2).join('|') } : null, num: el.querySelector('.num')?.textContent ?? +el.dataset.i + 1 });
    el.replaceWith(w.firstElementChild);
  });
}

// ── Отрисовка ──
function renderSide() {
  // «Библиотека» подсвечена и на её экранах: все треки, скачанные, история, недоступные
  const libViews = ['lib', 'library', 'downloaded', 'history', 'broken', 'dupes'];
  const libOn = libViews.includes(view.name) || (view.name === 'smart' && SMART.isBuiltin(view.id)); // готовые умные — в «Библиотеке», свои — слева
  document.querySelectorAll('#side .side-nav a[data-view]').forEach(a => a.classList.toggle('on', a.dataset.view === view.name || (a.dataset.view === 'lib' && libOn)));
  const libA = $('#side .side-nav a[data-view="lib"]');
  let c = libA.querySelector('.cnt'); if (!c) { c = document.createElement('span'); c.className = 'cnt'; libA.append(c); }
  c.textContent = L.order.length || '';
  const nLiked = L.order.filter(id => L.tracks[id]?.liked).length;
  const row = (attrs, on, cov, name, n, cls = '', ic = cls ? 'heart-f' : 'list') => `<a ${attrs} title="${esc(name)}" class="${on ? 'on' : ''}"><i class="pl-cov${cls}"${cov ? ` style="background-image:url('${thumb(cov)}')"` : ''}>${cov ? '' : icon(ic)}</i><span class="pl-t"><span>${esc(name)}</span><small>${tracksWord(n)}</small></span></a>`;
  // «Любимые треки» — первыми, как в Spotify; дальше плейлисты, потом свои умные плейлисты
  $('#plList').innerHTML = row('data-view="liked"', view.name === 'liked', '', 'Любимые треки', nLiked, ' liked')
    + L.playlists.map(p => row(`data-pl="${esc(p.id)}"`, view.name === 'playlist' && view.id === p.id, plThumb(p), p.name, p.tracks.length)).join('')
    + smartAll().filter(s => !s.builtin).map(s => row(`data-smart="${esc(s.id)}"`, view.name === 'smart' && view.id === s.id, '', s.name, smartIds(s).length, ' smart', 'smart')).join('');
  $('#meCard').classList.toggle('on', ['me', 'look'].includes(view.name));
  $('#meCard .me-gear').classList.toggle('on', view.name === 'settings');
  paintProfile();
}

function render() {
  renderSide();
  const v = $('#view');
  $('#topbar').hidden = !['home', 'search', 'artist', 'album'].includes(view.name); // поле поиска; Ctrl+V работает везде
  $('#topTitle').textContent = view.name === 'home' ? 'Главная' : '';
  requestAnimationFrame(markStuck);
  renderSelBar();
  TL.gen++; TL.rest = null; // недописанный длинный список прежнего экрана больше не нужен
  if (!['library', 'liked', 'downloaded', 'broken', 'playlist', 'smart'].includes(view.name)) TL.view = '';
  if (view.name === 'settings') return renderSettings(v);
  if (view.name === 'history') return renderHistory(v);
  if (view.name === 'dupes') return renderDupes(v);
  if (view.name === 'spotify') return renderSpotify(v);
  if (view.name === 'home') return renderHome(v);
  if (view.name === 'lib') return renderLib(v);
  if (view.name === 'me') return renderMe(v);
  if (view.name === 'look') return renderLook(v);
  if (view.name === 'search') return renderSearch(v);
  if (view.name === 'artist') return renderArtist(v);
  if (view.name === 'album') return renderAlbum(v);
  const pl = view.name === 'playlist' ? L.playlists.find(p => p.id === view.id) : null;
  if (view.name === 'playlist' && !pl) { view = { name: 'library' }; return render(); }
  const sm = view.name === 'smart' ? smartDef(view.id) : null; // умный плейлист (src/app/smart.js)
  if (view.name === 'smart' && !sm) { view = { name: 'lib' }; return render(); }
  const title = { library: 'Все треки', liked: 'Любимые треки', downloaded: 'Скачанные', broken: 'Недоступные' }[view.name] || (pl || sm).name;
  const ids = viewList();
  // В счёт и общую длительность — и версии из свёрнутых папок (их в ids нет)
  const kids = [...VG.kids.values()].flat(), every = kids.length ? [...new Set([...ids, ...kids])] : ids;
  const total = every.reduce((s, id) => s + (L.tracks[id].duration || 0), 0);
  const allDl = every.length && every.every(id => L.tracks[id].file);
  const vkey = view.name + '|' + (view.id || ''), inPlace = TL.view === vkey; TL.view = vkey;
  const opts = libRowOpts(ids), first = tlFirst(ids.length, inPlace);
  v.innerHTML = `
    <div class="v-head big">${sm ? smartCoverTile(sm, ids) : coverTile(pl)}<div class="grow"><div class="v-kind">${pl || view.name === 'liked' ? 'Плейлист' : sm ? 'Умный плейлист' : 'Библиотека'}</div><h1>${esc(title)}</h1><div class="sub">${view.name === 'broken' ? brokenSub() : tracksWord(every.length) + (kids.length ? ` (${plural(kids.length, 'версия', 'версии', 'версий')} — в папках под песнями)` : '') + (total ? ' · ' + fmtLong(total) : '')}</div>${sm ? `<div class="sm-desc">${esc(SMART.describe(sm))}</div>` : ''}</div></div>
    ${view.name === 'broken' ? `<div class="broken-note">Некоторые треки SoundCloud защищены от копирования, доступны только 30-секундным отрывком или удалены. Linkbox сам находит такие же на YouTube и играет их (в списке — «→ YouTube»). Если замена не нашлась или попалась не та версия — нажмите «Найти замену» или меню «…» у трека. Треки SoundCloud проверяются в фоне по одному, чтобы сайт не блокировал.</div>` : ''}
    <div class="v-tools sticky" id="vtools">
      <button class="rbtn play" data-a="playall" title="Слушать" ${ids.length ? '' : 'disabled'}>${icon('play')}</button>
      <button class="rbtn" data-a="shuffleall" title="Вперемешку" ${ids.length ? '' : 'disabled'}>${icon('shuffle')}</button>
      ${offBtn(pl)}
      ${!L.settings.autoDownload && !pl && view.name !== 'liked' && !allDl ? `<button class="btn" data-a="dlall" title="Скачать всё" ${ids.length ? '' : 'disabled'}>${icon('down')}Скачать всё</button>` : ''}
      ${sm ? smartTools(sm) : ''}
      ${pl ? `<button class="btn" data-a="plshare" title="Создать переносимый файл только этого плейлиста (.lbxshare)">${icon('share')}Поделиться плейлистом</button><button class="btn" data-a="pllegacy" title="Экспортировать старый файл .linkbox для Linkbox 0.6.2">Старый формат .linkbox</button>` : ''}
      ${view.name === 'liked' || sm ? `<button class="btn" data-a="plshare" title="Сохранить список файлом .linkbox — друг перетащит его в своё окно Linkbox">${icon('share')}Поделиться</button>` : ''}
      ${pl ? `<button class="btn" data-a="plrename">Переименовать</button><button class="btn" data-a="pldelete">Удалить плейлист</button>` : ''}
      <label class="filter">${icon('search')}<input id="filter" placeholder="Фильтр" value="${esc(filter)}"></label>
      <select id="sort">${[['added', pl ? 'Порядок' : sm ? 'Как в условиях' : 'Недавние'], ['title', 'Название'], ['artist', 'Исполнитель'], ['duration', 'Длительность'], ['plays', 'Прослушивания']]
      .map(([k, n]) => `<option value="${k}"${sort === k ? ' selected' : ''}>${n}</option>`).join('')}</select>
    </div>
    <div class="tl" id="tl">${libRowsHtml(ids, opts, 0, first) || (sm ? smartEmptyHtml(sm) : emptyHtml())}</div>`;
  if (first < ids.length) tlFill($('#tl'), ids, opts, first);
  const f = $('#filter');
  // Перерисовка — когда пауза в наборе, а не на каждую букву
  f.oninput = () => { clearTimeout(filterTimer); filterTimer = setTimeout(() => { if ($('#filter') !== f) return; filter = f.value; const pos = f.selectionStart; render(); const nf = $('#filter'); nf.focus(); nf.setSelectionRange(pos, pos); }, 160); };
  $('#sort').onchange = e => { sort = e.target.value; render(); };
  if (view.name === 'library' && !filter) dupHint();
}
// Большая обложка в заголовке списка: у плейлиста — своя или первого трека, у остальных — значок на цвете темы
function coverTile(pl) {
  const cov = pl ? plThumb(pl) : '';
  if (cov) return `<div class="v-cover" style="background-image:url('${thumb(cov)}')"></div>`;
  const ic = pl ? 'list' : { liked: 'heart-f', downloaded: 'down', broken: 'warn' }[view.name] || 'lib';
  return `<div class="v-cover tile-cov">${icon(ic)}</div>`;
}
// «Доступно офлайн» у плейлиста / лайков. При «всё на диск» скачивается и так
function offBtn(pl) {
  if (!pl && view.name !== 'liked') return '';
  const s = L.settings;
  if (s.autoDownload) return `<span class="off-note" title="Скачивается автоматически (Настройки → Офлайн)">${icon('check')}Скачивается автоматически</span>`;
  const on = pl ? !!pl.offline : s.likedOffline !== false;
  return `<button class="btn${on ? ' on' : ''}" data-a="offtoggle" title="${on ? 'Доступно офлайн' : 'Сделать доступным офлайн'}">${icon(on ? 'check' : 'down')}${on ? 'Доступно офлайн' : 'Сделать доступным офлайн'}</button>`;
}
function emptyHtml() {
  if (filter) return `<div class="empty">Ничего не нашлось по «${esc(filter)}»</div>`;
  if (view.name === 'liked') return `<div class="empty"><h2>Лайков пока нет</h2>Нажмите ♡ у трека или в плеере</div>`;
  if (view.name === 'broken') return `<div class="empty"><h2>Всё играет</h2>Недоступных треков нет</div>`;
  if (view.name === 'downloaded') return `<div class="empty"><h2>Скачанных нет</h2>Нажмите ↓ у трека — он сохранится в ${esc(L.settings.musicDir)}</div>`;
  if (view.name === 'playlist') return `<div class="empty"><h2>Плейлист пуст</h2>Перетащите сюда треки или добавьте через меню «…»</div>`;
  return `<div class="empty"><h2>Вставьте ссылку на трек или плейлист</h2>
    Скопируйте ссылку где угодно и нажмите <kbd>Ctrl</kbd>+<kbd>V</kbd> в окне — или напишите название в поле на главной
    <div class="hint"><span class="chip">YouTube</span><span class="chip">SoundCloud</span><span class="chip">TikTok</span><span class="chip">Spotify</span><span class="chip">VK</span><span class="chip">Bandcamp</span><span class="chip">и ещё ~1800 сайтов</span></div></div>`;
}

// ── Предпросмотр найденного ──
function renderPreview() {
  const el = $('#preview');
  if (!preview) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  if (preview.loading) {
    el.innerHTML = `<div class="pv-head"><div class="pv-info"><div class="pv-kind">Похожие</div><div class="pv-title">${esc(preview.res.name)}</div><div class="pv-sub">Подбираю похожие треки…</div></div><button class="ib" data-a="pvclose">${icon('x')}</button></div>`;
    return;
  }
  const { res } = preview; const t0 = res.tracks[0];
  // Где искать текст: YouTube или SoundCloud (выбор запоминается)
  const srcSeg = res.kind === 'search' ? `<div class="seg pv-src">${[['yt', 'YouTube'], ['sc', 'SoundCloud']].map(([k, n]) =>
    `<button data-a="pvsrc" data-v="${k}" class="${(res.source || 'yt') === k ? 'on' : ''}"${preview.busy ? ' disabled' : ''}>${n}</button>`).join('')}</div>` : '';
  if (!res.tracks.length) { el.innerHTML = `<div class="pv-head"><div class="pv-info"><div class="pv-title">Ничего не найдено</div><div class="pv-sub">${esc(res.name || '')}</div></div><button class="ib" data-a="pvclose">${icon('x')}</button></div>${srcSeg}`; return; }
  const single = res.kind === 'track';
  const inLib = res.tracks.filter(t => L.tracks[t.id]).length;
  const kind = { track: 'Трек', playlist: 'Плейлист', playlists: 'Плейлисты', search: 'Поиск', similar: 'Похожие', mix: 'Любимое, что давно не звучало, и новое — каждый день свой' }[res.kind];
  const head = single ? esc(t0.title) : esc(res.name);
  const sub = single ? `${esc(t0.artist || '')} · ${esc(t0.source)}${t0.duration ? ' · ' + fmt(t0.duration) : ''}`
    : `${res.playlists ? plural(res.playlists.length, 'плейлист', 'плейлиста', 'плейлистов') + ': ' + res.playlists.map(p => esc(p.name)).join(', ') + ' · ' : ''}${tracksWord(res.tracks.length)}${inLib ? ` · ${inLib} уже в библиотеке` : ''}`;
  el.innerHTML = `
    <div class="pv-head"><div class="pv-cover" style="background-image:url('${thumb((!single && res.cover) || t0.thumb)}')"></div>
      <div class="pv-info"><div class="pv-kind">${kind}${single && L.tracks[t0.id] ? ' · уже в библиотеке' : ''}</div><div class="pv-title">${head}</div><div class="pv-sub">${sub}</div></div>
      <button class="ib" data-a="pvclose" title="Закрыть (Esc)">${icon('x')}</button></div>
    ${res.kind === 'search' ? srcSeg : `<div class="pv-actions">
      <button class="btn primary" data-a="pvplay">${icon('play')}Слушать</button>
      ${res.kind === 'playlist' || res.kind === 'similar' || res.kind === 'mix' ? `<button class="btn" data-a="pvaddpl">${icon('list')}${res.kind === 'mix' ? 'Сохранить как плейлист' : 'Добавить как плейлист'}</button>` : ''}
      ${res.kind === 'playlists' ? `<button class="btn" data-a="pvaddpl">${icon('list')}Добавить все плейлисты</button>` : ''}
      <button class="btn" data-a="pvadd">${icon('plus')}В библиотеку</button>
      <button class="btn" data-a="pvdl">${icon('down')}${single ? 'Скачать' : 'Скачать всё'}</button>
      ${single && !preview.shz ? `<button class="btn" data-a="shzgo" title="Узнать, что за трек звучит (Shazam)">${icon('ident')}Узнать трек</button>` : ''}
    </div>`}
    ${single ? shzHtml() : `<div class="pv-list tl">${res.tracks.map((t, i) => rowHtml(t, i, { inLib: false })).join('')}</div>`}`;
}

// Номер запроса ссылки (как SR.seq у поиска): вставили вторую ссылку, пока искалась первая (2–7 с), — поздний ответ
// первой больше не подменяет предпросмотр второй (раньше можно было включить или добавить не то)
let linkSeq = 0;
async function submitLink(input, source) {
  input = (input || '').trim(); if (!input) return;
  const seq = ++linkSeq;
  const form = $('#linkForm'); form.classList.add('busy'); $('#linkGo').disabled = true;
  if ($('#topbar').hidden) toast('Ищу по ссылке…'); // поле ссылки видно только на главной
  const prevSrc = preview?.res?.source;
  if (source && preview?.res?.kind === 'search') { preview.busy = true; preview.res.source = source; renderPreview(); }
  try {
    const res = await lbx.resolve(input, { source: source || L.settings.searchSource || 'yt' });
    if (seq !== linkSeq) return;
    if (res.warning) toast(res.warning, 'error');
    res.tracks.forEach(t => { if (!L.tracks[t.id]) tmp.set(t.id, t); });
    preview = { input, res }; renderPreview();
    $('#main').scrollTop = 0;
    if (res.kind === 'track' && res.tracks[0] && L.settings.shazamAuto !== false && wantsShazam(res.tracks[0])) runShazam(res.tracks[0].id);
  } catch (e) { if (seq === linkSeq) toast(errText(e), 'error'); }
  finally {
    if (seq === linkSeq) { // иначе это уже чужой запрос — его «ищу…» и источник не трогаем
      form.classList.remove('busy'); $('#linkGo').disabled = false;
      if (preview?.busy) { preview.busy = false; preview.res.source = prevSrc; renderPreview(); } // поиск не удался — вернуть как было
    }
  }
}
const errText = e => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function addToLibrary(tracks, opts = {}) {
  const res = preview?.res, pl = opts.asPlaylist && res && !opts.name;
  const r = await lbx.add({ resolved: { name: opts.name || res?.name, tracks, ...(pl ? { cover: res.cover, url: res.url, playlists: res.playlists } : {}) }, asPlaylist: opts.asPlaylist });
  r.tracks.forEach(t => { L.tracks[t.id] = t; tmp.delete(t.id); });
  L.order = r.order; // порядок как на сайте: новые сверху
  for (const p of [r.playlist, ...(r.playlists || [])].filter(Boolean)) { const i = L.playlists.findIndex(x => x.id === p.id); if (i >= 0) L.playlists[i] = p; else L.playlists.push(p); }
  return r;
}
