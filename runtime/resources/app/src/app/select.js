'use strict';
// Выделение нескольких треков в списке: Ctrl+клик — добавить/убрать, Shift+клик — всё от прошлого до этого,
// Ctrl+A — все на экране, Esc или клик мимо — снять. Снизу появляется панель действий; меню «…» и правая кнопка
// на выделенном треке действуют на все выделенные; перетаскивание на плейлист слева — тоже все.
const SEL = { ids: new Set(), anchor: null };
const selOn = () => SEL.ids.size > 0;
const isListView = () => ['library', 'liked', 'downloaded', 'broken', 'playlist'].includes(view.name);
// Выделенные — в порядке экрана
const selIds = () => { const order = viewList(); const pos = new Map(order.map((id, i) => [id, i])); return [...SEL.ids].filter(id => L.tracks[id]).sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9)); };

function clearSel() { if (!selOn()) return; SEL.ids.clear(); SEL.anchor = null; paintSel(); }
function selectAll() { if (!isListView()) return; viewList().forEach(id => SEL.ids.add(id)); paintSel(); }
function selectClick(row, e) {
  const id = row.dataset.id, ids = viewList();
  if (e.shiftKey && SEL.anchor && ids.includes(SEL.anchor)) {
    const a = ids.indexOf(SEL.anchor), b = ids.indexOf(id), [lo, hi] = a < b ? [a, b] : [b, a];
    if (!(e.ctrlKey || e.metaKey)) SEL.ids.clear();
    ids.slice(lo, hi + 1).forEach(x => SEL.ids.add(x));
  } else {
    if (SEL.ids.has(id)) SEL.ids.delete(id); else SEL.ids.add(id);
    SEL.anchor = id;
  }
  paintSel();
}
// Отметить строки и показать панель (без перерисовки списка)
function paintSel() {
  for (const id of [...SEL.ids]) if (!L.tracks[id]) SEL.ids.delete(id);
  document.querySelectorAll('#view .tl .tr[data-id]').forEach(el => el.classList.toggle('sel', SEL.ids.has(el.dataset.id)));
  renderSelBar();
}
function renderSelBar() {
  let bar = $('#selBar');
  if (!selOn() || !isListView()) { if (bar) bar.hidden = true; return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'selBar'; $('#main').append(bar); }
  const ids = selIds(), n = ids.length;
  const allLiked = ids.every(id => L.tracks[id]?.liked), needDl = ids.filter(id => !L.tracks[id]?.file && !isBad(L.tracks[id])).length;
  bar.hidden = false;
  bar.innerHTML = `<b>Выбрано: ${tracksWord(n)}</b>
    <button class="btn primary" data-sel="play">${icon('play')}Слушать</button>
    <button class="btn" data-sel="next" title="Сыграть следующими">${icon('next')}<span>Следующими</span></button>
    <button class="btn" data-sel="queue" title="В конец очереди">${icon('queue')}<span>В очередь</span></button>
    <button class="btn" data-sel="like">${icon(allLiked ? 'heart-f' : 'heart')}${allLiked ? 'Убрать лайк' : 'Лайк'}</button>
    <button class="btn" data-sel="pl" title="Добавить в плейлист">${icon('list')}<span>В плейлист</span></button>
    ${needDl ? `<button class="btn" data-sel="dl" title="Скачать">${icon('down')}<span>Скачать</span>${needDl < n ? ` (${needDl})` : ''}</button>` : ''}
    ${view.name === 'playlist' ? `<button class="btn" data-sel="unpl">Убрать из плейлиста</button>` : ''}
    <button class="btn danger" data-sel="rm">${icon('x')}Удалить</button>
    <button class="ib" data-sel="clear" title="Снять выделение (Esc)">${icon('x')}</button>`;
}

async function selAction(a, at) {
  const ids = selIds(); if (!ids.length) return;
  if (a === 'clear') return clearSel();
  if (a === 'play') return playList(ids, 0);
  if (a === 'next') return playNext(ids);
  if (a === 'queue') return enqueue(ids);
  if (a === 'dl') return downloadTracks(ids.filter(id => !isBad(L.tracks[id])));
  if (a === 'like') {
    const on = !ids.every(id => L.tracks[id]?.liked);
    const list = await lbx.updateTracks(ids, { liked: on });
    list.forEach(t => { L.tracks[t.id] = t; patchRow(t.id); });
    renderNow(); renderSide(); toast(on ? `Лайк: ${tracksWord(ids.length)}` : `Лайк убран: ${tracksWord(ids.length)}`);
    if (view.name === 'liked') { render(); } else paintSel();
    return;
  }
  if (a === 'pl') return plPicker(ids, at);
  if (a === 'unpl') {
    const p = L.playlists.find(x => x.id === view.id); if (!p) return;
    const drop = new Set(ids);
    Object.assign(p, await lbx.updatePlaylist(p.id, { tracks: p.tracks.filter(x => !drop.has(x)) }));
    SEL.ids.clear(); render(); toast(`Убрано из «${p.name}»: ${tracksWord(ids.length)}`);
    return;
  }
  if (a === 'rm') {
    const files = ids.filter(id => L.tracks[id]?.file).length;
    const r = await choose(`Удалить ${tracksWord(ids.length)} из библиотеки?`, files
      ? [['lib', 'Только из библиотеки'], ['file', `И файлы с диска (${files})`], ['', 'Отмена']]
      : [['lib', 'Удалить'], ['', 'Отмена']]);
    if (!r) return;
    await lbx.removeTracks(ids, r === 'file');
    dropFromQueue(ids); // из очереди — тоже (играющий доиграет), src/app/player.js
    const gone = new Set(ids);
    ids.forEach(id => delete L.tracks[id]);
    L.order = L.order.filter(x => !gone.has(x));
    L.playlists.forEach(p => { p.tracks = p.tracks.filter(x => !gone.has(x)); });
    SEL.ids.clear(); render(); toast(`Удалено: ${tracksWord(ids.length)}`);
  }
}
// Выбор плейлиста для выделенных: меню у кнопки
function plPicker(ids, at) {
  const m = $('#menu');
  m.innerHTML = `<div class="mi" data-np="1">${icon('plus')}Новый плейлист</div>${L.playlists.length ? '<div class="sep"></div>' : ''}`
    + L.playlists.map(p => `<div class="mi" data-pl="${esc(p.id)}">${esc(p.name)}</div>`).join('');
  m.hidden = false; m.style.transform = ''; m.classList.remove('flip'); menuStamp = performance.now();
  const r = at ? at.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2 };
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.max(8, r.top - m.offsetHeight - 6) + 'px';
  m.onclick = e => {
    const it = e.target.closest('.mi'); if (!it) return;
    closeMenuSilently();
    if (it.dataset.np) newPlaylist(ids); else addToPlaylist(it.dataset.pl, ids);
  };
}
// Меню «…» / правая кнопка на выделенном треке — для всех выделенных
function selMenu(x, y) {
  const ids = selIds(), m = $('#menu');
  const allLiked = ids.every(id => L.tracks[id]?.liked);
  const pls = L.playlists.map(p => `<div class="mi" data-m="pl" data-pl="${esc(p.id)}">${esc(p.name)}</div>`).join('');
  m.innerHTML = `<div class="mi" style="pointer-events:none;color:var(--muted)">Выбрано: ${tracksWord(ids.length)}</div><div class="sep"></div>
    <div class="mi" data-m="play">${icon('play')}Слушать</div>
    <div class="mi" data-m="next">${icon('next')}Сыграть следующими</div>
    <div class="mi" data-m="queue">${icon('queue')}В очередь</div>
    <div class="mi" data-m="like">${icon(allLiked ? 'heart-f' : 'heart')}${allLiked ? 'Убрать лайк' : 'Лайк'}</div>
    <div class="mi">${icon('list')}Добавить в плейлист<span class="arr">›</span><div class="sub"><div class="mi" data-m="newpl">${icon('plus')}Новый плейлист</div>${pls ? '<div class="sep"></div>' + pls : ''}</div></div>
    <div class="mi" data-m="dl">${icon('down')}Скачать</div>
    ${view.name === 'playlist' ? `<div class="sep"></div><div class="mi" data-m="unpl">${icon('x')}Убрать из плейлиста</div>` : ''}
    <div class="sep"></div><div class="mi danger" data-m="rm">${icon('x')}Удалить из библиотеки</div>`;
  m.hidden = false; m.style.transform = ''; menuStamp = performance.now();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.min(x, innerWidth - w - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - h - 8) + 'px';
  m.classList.toggle('flip', x + w + 210 > innerWidth);
  m.onclick = e => {
    const it = e.target.closest('[data-m]'); if (!it) return;
    closeMenuSilently();
    const a = it.dataset.m;
    if (a === 'pl') addToPlaylist(it.dataset.pl, selIds());
    else if (a === 'newpl') newPlaylist(selIds());
    else selAction(a);
  };
}

// Клики: раньше остальных обработчиков (фаза захвата), чтобы Ctrl/Shift+клик не включал трек и не открывал меню
document.addEventListener('click', e => {
  const sb = e.target.closest('#selBar [data-sel]');
  if (sb) { e.stopPropagation(); return selAction(sb.dataset.sel, sb); }
  const row = e.target.closest('#view .tl .tr[data-id]');
  if (row && isListView() && (e.ctrlKey || e.metaKey || e.shiftKey) && !e.target.closest('input, a')) {
    e.preventDefault(); e.stopPropagation();
    if (!$('#menu').hidden) closeMenu();
    return selectClick(row, e);
  }
  if (!selOn()) return;
  // «…» у выделенного трека — меню для всех выделенных
  const more = e.target.closest('[data-a="more"]');
  if (more && row && SEL.ids.has(row.dataset.id) && SEL.ids.size > 1) {
    e.stopPropagation(); const r = more.getBoundingClientRect(); return selMenu(r.left - 180, r.bottom + 4);
  }
  // Клик по строке (не по кнопке) или мимо списка — снять выделение
  if (e.target.closest('#menu, #selBar, button, input, select')) return;
  if (row || e.target.closest('#view')) clearSel();
}, true);
document.addEventListener('contextmenu', e => {
  const row = e.target.closest('#view .tl .tr[data-id]');
  if (!row || !SEL.ids.has(row.dataset.id) || SEL.ids.size < 2) return;
  e.preventDefault(); e.stopPropagation(); selMenu(e.clientX, e.clientY);
}, true);
// Перетаскивание выделенных — все сразу
document.addEventListener('dragstart', e => {
  const r = e.target.closest('#view .tl .tr[data-id]');
  if (r && SEL.ids.has(r.dataset.id) && SEL.ids.size > 1) e.dataTransfer.setData('text/x-tracks', JSON.stringify(selIds()));
});
