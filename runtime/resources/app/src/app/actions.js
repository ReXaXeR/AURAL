'use strict';
// Действия с треками (лайк, скачать, плейлист, удалить), маленькие диалоги, меню «…», клики, перетаскивание.
// Обработчики кнопок data-a="…" из других файлов (search.js, artist.js, listen.js, edit.js): ACT[имя] = (кнопка, событие, id трека)
const ACT = {};
// ── Действия с треками ──
async function ensureInLib(id) {
  if (L.tracks[id]) return L.tracks[id];
  const t = tmp.get(id); if (!t) return null;
  await addToLibrary([t]); renderSide(); return L.tracks[id];
}
async function toggleLike(id) {
  const t = await ensureInLib(id); if (!t) return;
  // сердечко — сразу, сохранение — следом (раньше ждали записи на диск); не сохранилось — возвращаем как было
  const was = t.liked;
  t.liked = !was;
  patchRow(id); renderNow();
  try { await lbx.updateTrack(id, { liked: t.liked }); }
  catch (e) { t.liked = was; patchRow(id); renderNow(); toast(errText(e), 'error'); return; }
  renderSide(); if (view.name === 'liked' || view.name === 'smart') render();
}
async function downloadTracks(ids) {
  for (const id of ids) { if (!L.tracks[id]) await ensureInLib(id); }
  ids = ids.filter(id => !L.tracks[id].file && !dl.has(id));
  if (!ids.length) return;
  if (ids.length > 1) toast(`Скачиваю ${tracksWord(ids.length)}…`);
  let ok = 0, fail = 0;
  const work = async id => {
    dl.set(id, 0); patchRow(id);
    try { const t = await lbx.download(id); L.tracks[id] = t; ok++; }
    catch (e) { fail++; toast(`${L.tracks[id].title}: ${errText(e)}`, 'error'); }
    dl.delete(id); patchRow(id);
  };
  const queue = [...ids]; // по 3 одновременно
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
  renderSide();
  if (view.name === 'downloaded' || view.name === 'smart') render();
  toast(ids.length === 1 ? (ok ? 'Скачано' : 'Не скачалось') : `Скачано ${ok} из ${ids.length}${fail ? `, ошибок: ${fail}` : ''}`, fail && !ok ? 'error' : '');
}
async function addToPlaylist(plId, ids) {
  for (const id of ids) await ensureInLib(id);
  const p = await lbx.updatePlaylist(plId, { add: ids });
  const i = L.playlists.findIndex(x => x.id === plId); L.playlists[i] = p;
  renderSide(); toast(`Добавлено в «${p.name}»`);
}
async function newPlaylist(ids = []) {
  const name = await promptText('Название плейлиста', 'Новый плейлист'); if (!name) return null;
  for (const id of ids) await ensureInLib(id);
  const p = await lbx.createPlaylist(name, ids); L.playlists.push(p);
  view = { name: 'playlist', id: p.id }; filter = ''; render(); return p;
}
async function removeTrack(id) {
  const t = L.tracks[id]; if (!t) return;
  let withFile = false;
  if (t.file) {
    const r = await choose(`Удалить «${t.title}»?`, [['lib', 'Только из библиотеки'], ['file', 'И файл с диска'], ['', 'Отмена']]);
    if (!r) return; withFile = r === 'file';
  }
  await lbx.removeTrack(id, withFile);
  dropFromQueue([id]); // из очереди — тоже (играющий доиграет), src/app/player.js
  delete L.tracks[id]; L.order = L.order.filter(x => x !== id);
  L.playlists.forEach(p => { p.tracks = p.tracks.filter(x => x !== id); });
  render(); toast('Удалено');
}

// ── Маленькие диалоги внутри окна ──
function promptText(label, value = '') {
  return new Promise(res => {
    menuStamp = performance.now();
    const m = $('#menu'); m.hidden = false; m.classList.remove('flip');
    m.innerHTML = `<form style="padding:10px;display:flex;flex-direction:column;gap:10px;min-width:300px"><b>${esc(label)}</b><input value="${esc(value)}"><div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn">Отмена</button><button class="btn primary">OK</button></div></form>`;
    Object.assign(m.style, { left: '50%', top: '30%', transform: 'translateX(-50%)' });
    const inp = m.querySelector('input'); inp.focus(); inp.select();
    const done = v => { closeMenuSilently(); res(v); };
    m.querySelector('form').onsubmit = e => { e.preventDefault(); done(inp.value.trim()); };
    m.querySelector('button[type=button]').onclick = () => done(null);
    menuCancel = () => res(null);
  });
}
function choose(label, opts) {
  return new Promise(res => {
    menuStamp = performance.now();
    const m = $('#menu'); m.hidden = false; m.classList.remove('flip');
    m.innerHTML = `<div style="padding:10px 10px 4px;font-weight:600;max-width:360px">${esc(label)}</div>` + opts.map(([k, n]) => `<div class="mi${k === 'file' ? ' danger' : ''}" data-k="${k}">${esc(n)}</div>`).join('');
    Object.assign(m.style, { left: '50%', top: '30%', transform: 'translateX(-50%)' });
    m.querySelectorAll('.mi').forEach(el => { el.onclick = () => { closeMenuSilently(); res(el.dataset.k); }; });
    menuCancel = () => res(null);
  });
}
let menuCancel = null, menuStamp = 0;
function closeMenu() { const m = $('#menu'); m.hidden = true; m.style.transform = ''; m.classList.remove('pick'); const c = menuCancel; menuCancel = null; if (c) c(); }
function closeMenuSilently() { menuCancel = null; closeMenu(); }

function trackMenu(id, x, y) {
  const t = T(id); if (!t) return;
  const inLib = !!L.tracks[id];
  const pls = L.playlists.map(p => `<div class="mi" data-m="pl" data-pl="${esc(p.id)}">${esc(p.name)}</div>`).join('');
  const m = $('#menu');
  m.innerHTML = `
    <div class="mi" data-m="next">${icon('next')}Сыграть следующим</div>
    <div class="mi" data-m="queue">${icon('queue')}В очередь</div>
    ${inLib ? `<div class="mi" data-m="like">${icon(t.liked ? 'heart-f' : 'heart')}${t.liked ? 'Убрать лайк' : 'Лайк'}</div>` : ''}
    ${t.artist ? VER.splitArtists(t.artist).slice(0, 4).map((p, i) => `<div class="mi" data-m="artist" data-ai="${i}">${icon('user')}<span class="mi-t">${esc(p.name)}</span><small>исполнитель</small></div>`).join('') : ''}
    <div class="mi" data-m="similar">${icon('wave')}Похожие треки</div>
    <div class="mi" data-m="shazam">${icon('ident')}Узнать трек (Shazam)</div>
    <div class="sep"></div>
    <div class="mi">${icon('list')}Добавить в плейлист<span class="arr">›</span><div class="sub"><div class="mi" data-m="newpl">${icon('plus')}Новый плейлист</div>${pls ? '<div class="sep"></div>' + pls : ''}</div></div>
    ${inLib ? '' : `<div class="mi" data-m="add">${icon('plus')}В библиотеку</div>`}
    ${fxIsNeutral(fxCur) ? '' : `<div class="mi" data-m="fxsave">${icon('fx')}Сохранить версию «${esc(fxLabel(fxCur))}»</div>`}
    ${t.file ? `<div class="mi" data-m="show">${icon('disk')}Показать файл</div>` : `<div class="mi" data-m="dl">${icon('down')}Скачать</div>`}
    ${inLib ? `<div class="mi" data-m="edit">${icon('edit')}Изменить название, обложку…</div>` : ''}
    ${t.url || t.search ? `<div class="mi" data-m="fix">${icon('search')}${isBad(t) ? 'Найти замену' : 'Другая версия с YouTube'}</div>` : ''}
    ${t.url ? `<div class="mi" data-m="src">${icon('link')}Открыть источник</div><div class="mi" data-m="copy">${icon('link')}Скопировать ссылку</div>` : ''}
    ${view.name === 'playlist' && inLib ? `<div class="sep"></div><div class="mi" data-m="unpl">${icon('x')}Убрать из плейлиста</div>` : ''}
    ${inLib ? `<div class="sep"></div><div class="mi danger" data-m="rm">${icon('x')}Удалить из библиотеки</div>` : ''}`;
  m.hidden = false; m.style.transform = ''; menuStamp = performance.now();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.min(x, innerWidth - w - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - h - 8) + 'px';
  m.classList.toggle('flip', x + w + 210 > innerWidth);
  m.onclick = async e => {
    const it = e.target.closest('[data-m]'); if (!it) return;
    closeMenuSilently();
    const a = it.dataset.m;
    if (a === 'next') playNext(id);
    else if (a === 'like') toggleLike(id);
    else if (a === 'queue') enqueue(id);
    else if (a === 'pl') addToPlaylist(it.dataset.pl, [id]);
    else if (a === 'newpl') newPlaylist([id]);
    else if (a === 'add') { await ensureInLib(id); patchRow(id); renderPreview(); render(); toast('Добавлено в библиотеку'); }
    else if (a === 'dl') downloadTracks([id]);
    else if (a === 'show' || a === 'src') lbx.show(id);
    else if (a === 'copy') { navigator.clipboard.writeText(t.url); toast('Ссылка скопирована'); }
    else if (a === 'unpl') { const p = await lbx.updatePlaylist(view.id, { removeTrack: id }); L.playlists[L.playlists.findIndex(x => x.id === p.id)] = p; render(); }
    else if (a === 'rm') removeTrack(id);
    else if (a === 'fxsave') saveFxVersion(id);
    else if (a === 'similar') showSimilar(id);
    else if (a === 'shazam') identifyTrack(id);
    else if (a === 'fix') pickReplacement(id);
    else if (a === 'artist') openArtistPart(t, it.dataset.ai || 0);
    else if (a === 'edit') editTrack(id);
  };
}

// ── Клики в списках ──
function listContext(el) {
  if (el.closest('.shz-list')) return preview.shz.sim.map(t => t.id);
  if (el.closest('#preview')) return preview.res.tracks.map(t => t.id);
  const host = el.closest('[data-list]'); if (host) return LISTS[host.dataset.list] || [el.closest('[data-id]')?.dataset.id].filter(Boolean);
  return viewList();
}
document.addEventListener('click', async e => {
  if (!e.target.closest('#menu') && !$('#menu').hidden && performance.now() - menuStamp > 80) closeMenu();
  const a = e.target.closest('[data-a]')?.dataset.a;
  const row = e.target.closest('.tr');
  const nav = e.target.closest('#side a');
  if (nav) {
    if (nav.dataset.pl) view = { name: 'playlist', id: nav.dataset.pl };
    else if (nav.dataset.smart) view = { name: 'smart', id: nav.dataset.smart };
    else view = { name: nav.dataset.view };
    filter = ''; sort = 'added'; SEL.ids.clear(); NAV.stack.length = 0; closeNow(); render(); $('#main').scrollTop = 0;
    if (view.name === 'search') focusSearch(); // сразу печатать: буквы — в поле, а не в горячие клавиши (src/app/keys.js)
    if (nav.dataset.go === 'offline') setTimeout(() => $('#setOffline')?.scrollIntoView({ block: 'start' }), 50);
    return;
  }
  const card = e.target.closest('.card[data-id]');
  if (card && (!a || a === 'cardplay')) { const ids = homeRows[card.dataset.row] || [card.dataset.id]; return playList(ids, Math.max(0, ids.indexOf(card.dataset.id)), card.dataset.row.startsWith('sim') ? 'similar' : null); }
  if (!a) return;
  const id = row?.dataset.id || card?.dataset.id;
  if (ACT[a]) return ACT[a](e.target.closest('[data-a]'), e, id); // действия новых экранов (поиск, исполнитель, «что играет?»…)
  if (a === 'play' && id) {
    if (Q.ids[Q.idx] === id) return toggle();
    const ids = listContext(row); playList(ids, ids.indexOf(id));
  } else if (a === 'artist' && id) { const t = T(id); if (t) openArtistPart(t, e.target.closest('[data-ai]')?.dataset.ai || 0); }
  else if (a === 'vfold') { const g = e.target.closest('[data-g]').dataset.g, host = e.target.closest('[data-vhost]')?.dataset.vhost || 'lib'; (VFOLD[host] || VFOLD.lib)(g); }
  else if (a === 'plshare') { // плейлист — подарок .lbxshare; «Любимые» и умный список — файл .linkbox со всеми треками (без учёта фильтра)
    const sm = view.name === 'smart' ? smartDef(view.id) : null;
    sharePlaylist(view.name === 'playlist' ? view.id : { name: view.name === 'liked' ? 'Любимые треки' : (sm && sm.name) || 'Плейлист', ids: viewBase() });
  }
  else if (a === 'pllegacy') exportLegacyPlaylist({ id: view.id }); // плейлист файлом .linkbox (его откроет и Linkbox 0.6.2)
  else if (a === 'like') toggleLike(id);
  else if (a === 'dl') downloadTracks([id]);
  else if (a === 'more') { const r = e.target.closest('button').getBoundingClientRect(); trackMenu(id, r.left - 180, r.bottom + 4); }
  else if (a === 'qrm') removeFromQueue(+row.dataset.qi);
  else if (a === 'playall') playList(viewList(), 0);
  else if (a === 'shuffleall') { setShuffle(true); const ids = viewList(); playList(ids, Math.random() * ids.length | 0); }
  else if (a === 'dlall') downloadTracks(viewAll());
  else if (a === 'fix' && id) pickReplacement(id);
  else if (a === 'plrename') { const p = L.playlists.find(x => x.id === view.id); const n = await promptText('Новое название', p.name); if (n) { Object.assign(p, await lbx.updatePlaylist(p.id, { name: n })); render(); } }
  else if (a === 'pldelete') { const p = L.playlists.find(x => x.id === view.id); if (await choose(`Удалить плейлист «${p.name}»? Треки останутся в библиотеке.`, [['y', 'Удалить'], ['', 'Отмена']]) === 'y') { await lbx.deletePlaylist(p.id); L.playlists = L.playlists.filter(x => x.id !== p.id); view = { name: 'library' }; render(); } }
  else if (a === 'pvclose') { preview = null; renderPreview(); }
  else if (a === 'pvsrc') {
    const v = e.target.closest('[data-v]').dataset.v;
    if (!preview || preview.busy || preview.res.source === v) return;
    L.settings.searchSource = v; lbx.setSettings({ searchSource: v });
    submitLink(preview.input, v);
  }
  else if (a.startsWith('shz')) shzClick(a, e.target.closest('[data-a]'));
  else if (a === 'cardadd') { await ensureInLib(id); e.target.closest('.c-add')?.remove(); renderSide(); toast('Добавлено в библиотеку'); }
  else if (a === 'rowplay') { const ids = homeRows[e.target.closest('[data-row]').dataset.row] || []; if (ids.length) playList(ids, 0); }
  else if (a === 'rowmore') showSimilar(e.target.closest('[data-seed]').dataset.seed);
  else if (a === 'mywave') startMyWave();
  else if (a === 'offtoggle') {
    const pl = view.name === 'playlist' ? L.playlists.find(p => p.id === view.id) : null;
    if (pl) { const on = !pl.offline; Object.assign(pl, await lbx.updatePlaylist(pl.id, { offline: on })); pl.offline = on; toast(on ? `«${pl.name}» скачивается для офлайна` : 'Офлайн для плейлиста выключен'); }
    else { const on = L.settings.likedOffline === false; L.settings.likedOffline = on; await lbx.setSettings({ likedOffline: on }); toast(on ? 'Лайки скачиваются для офлайна' : 'Офлайн для лайков выключен'); }
    render();
  } else if (a === 'offpause') { offSt = offSt || {}; offSt.paused = await lbx.offlinePause(!L.settings.offlinePaused); L.settings.offlinePaused = offSt.paused; renderSettings($('#view')); }
  else if (a === 'offopen') lbx.offlineOpen();
  else if (a === 'gospotify') { view = { name: 'spotify' }; render(); $('#main').scrollTop = 0; }
  else if (a === 'homerefresh') renderHome($('#view'), true);
  else if (a === 'pvplay') { const ids = preview.res.tracks.map(t => t.id); playList(ids, 0, preview.res.kind === 'similar' ? 'similar' : null); }
  else if (a === 'pvadd' || a === 'pvaddpl') {
    const r = await addToLibrary(preview.res.tracks, { asPlaylist: a === 'pvaddpl' });
    if (r.playlist) { view = { name: 'playlist', id: r.playlist.id }; toast(`Плейлист «${r.playlist.name}» добавлен`); }
    else if (r.playlists?.length) toast(`Добавлено: ${plural(r.playlists.length, 'плейлист', 'плейлиста', 'плейлистов')}, ${tracksWord(r.tracks.length)}`);
    else toast(r.tracks.length > 1 ? `Добавлено: ${tracksWord(r.tracks.length)}` : 'Добавлено в библиотеку');
    preview = null; renderPreview(); render();
  } else if (a === 'pvdl') { const ids = preview.res.tracks.map(t => t.id); await addToLibrary(preview.res.tracks); render(); renderPreview(); downloadTracks(ids); }
});
document.addEventListener('dblclick', e => {
  const row = e.target.closest('.tr'); if (!row || e.target.closest('button')) return;
  if (row.dataset.qi != null) { Q.idx = +row.dataset.qi; return load(true); }
  const ids = listContext(row); playList(ids, ids.indexOf(row.dataset.id));
});
// Файл плейлиста от друга (.linkbox) — просто перетащить в окно
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); document.body.classList.add('drop-file'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop-file'); });
document.addEventListener('drop', e => {
  document.body.classList.remove('drop-file');
  if (!hasFiles(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  const pls = files.filter(f => /\.(linkbox|json)$/i.test(f.name));
  if (!pls.length) { if (files.length) toast('Сюда можно перетащить плейлист от друга — файл .linkbox', 'error'); return; }
  pls.forEach(f => importPlaylistFile(f));
});
document.addEventListener('contextmenu', e => {
  const row = e.target.closest('.tr[data-id], .card[data-id], .hr[data-id]'); if (!row || row.closest('#queue')) return;
  e.preventDefault(); trackMenu(row.dataset.id, e.clientX, e.clientY);
});
// Перетаскивание треков на плейлист слева
document.addEventListener('dragstart', e => { const r = e.target.closest('.tr, .card[data-id], .hr[data-id]'); if (r) e.dataTransfer.setData('text/x-track', r.dataset.id); if (r && r.dataset.qi != null) e.dataTransfer.setData('text/x-qi', r.dataset.qi); });
$('#plList').addEventListener('dragover', e => { const a = e.target.closest('a[data-pl]'); if (a && e.dataTransfer.types.includes('text/x-track')) { e.preventDefault(); a.classList.add('drop'); } });
$('#plList').addEventListener('dragleave', e => e.target.closest('a')?.classList.remove('drop'));
$('#plList').addEventListener('drop', e => {
  const a = e.target.closest('a[data-pl]'); if (!a) return; a.classList.remove('drop');
  let ids = []; try { ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]'); } catch { }
  addToPlaylist(a.dataset.pl, ids.length ? ids : [e.dataTransfer.getData('text/x-track')]);
});
// Порядок в очереди — перетаскиванием (только то, что дальше текущего)
const qList = $('#qList');
const qDropAt = e => { const r = e.target.closest('.tr[data-qi]'); if (!r) return null; const b = r.getBoundingClientRect(); return { r, i: +r.dataset.qi + (e.clientY > b.top + b.height / 2 ? 1 : 0) }; };
const qClear = () => qList.querySelectorAll('.drop-up, .drop-down').forEach(x => x.classList.remove('drop-up', 'drop-down'));
qList.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('text/x-qi')) return;
  const d = qDropAt(e); qClear(); if (!d || d.i <= Q.idx) return;
  e.preventDefault(); d.r.classList.add(d.i > +d.r.dataset.qi ? 'drop-down' : 'drop-up');
});
qList.addEventListener('dragleave', e => { if (!qList.contains(e.relatedTarget)) qClear(); });
qList.addEventListener('drop', e => {
  const from = e.dataTransfer.getData('text/x-qi'), d = qDropAt(e); qClear();
  if (from === '' || !d) return; e.preventDefault(); moveInQueue(+from, d.i);
});
$('#newPl').onclick = () => newPlaylist();
