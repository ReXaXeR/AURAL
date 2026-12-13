'use strict';
// Изменить трек (название, исполнитель, альбом, обложка — с диска или из каталога; сама запись — main/edit.js)
// и плейлисты для друга: «Поделиться» — файл .linkbox, приём — перетащить файл в окно или кнопка у «Плейлисты».
function editTrack(id) {
  const t = L.tracks[id]; if (!t) return;
  menuStamp = performance.now();
  const m = $('#menu');
  m.onclick = null; m.hidden = false; m.classList.remove('flip'); m.classList.add('pick', 'edit');
  Object.assign(m.style, { left: '50%', top: '5vh', transform: 'translateX(-50%)' });
  const st = { coverFile: '', coverUrl: '', obj: '' };
  m.innerHTML = `<form class="ed" autocomplete="off">
    <div class="pk-head">Изменить трек</div>
    <div class="ed-top"><div class="ed-cover" style="background-image:url('${thumb(t.thumb)}')"></div>
      <div class="ed-cbtn"><label class="btn">${icon('import')}Картинка с диска…<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden></label>
        <button type="button" class="btn" data-e="find">${icon('search')}Найти в каталоге</button>
        <small>Каталог подскажет точное название, альбом и обложку</small></div></div>
    <label class="ed-f">Название<input name="title" value="${esc(t.title)}" required maxlength="300"></label>
    <label class="ed-f">Исполнитель<input name="artist" value="${esc(t.artist || '')}" maxlength="300"></label>
    <label class="ed-f">Альбом<input name="album" value="${esc(t.album || '')}" maxlength="300"></label>
    <div class="ed-found" hidden></div>
    ${t.file ? '<div class="ed-note">Скачанный файл тоже обновится: теги, обложка и имя «Исполнитель - Название»</div>' : ''}
    <div class="ed-act"><button type="button" class="btn" data-e="cancel">Отмена</button><button class="btn primary">Сохранить</button></div></form>`;
  const f = m.querySelector('form'), cov = m.querySelector('.ed-cover'), found = m.querySelector('.ed-found');
  const close = () => { if (st.obj) URL.revokeObjectURL(st.obj); m.classList.remove('pick', 'edit'); closeMenuSilently(); };
  menuCancel = () => { if (st.obj) URL.revokeObjectURL(st.obj); m.classList.remove('pick', 'edit'); };
  f.title.focus(); f.title.select();
  m.querySelector('input[type=file]').onchange = e => {
    const file = e.target.files[0]; if (!file) return;
    const p = lbx.pathOf(file);
    if (!p) return toast('Не получилось взять картинку', 'error');
    if (st.obj) URL.revokeObjectURL(st.obj);
    st.obj = URL.createObjectURL(file); st.coverFile = p; st.coverUrl = '';
    cov.style.backgroundImage = `url('${st.obj}')`;
  };
  m.querySelector('[data-e=cancel]').onclick = close;
  m.querySelector('[data-e=find]').onclick = async () => {
    const q = `${f.artist.value} ${f.title.value}`.trim();
    found.hidden = false; found.innerHTML = '<div class="pk-empty">Ищу в каталоге…</div>';
    let list = [];
    try { list = await lbx.searchSongs(q, 12); } catch (e) { found.innerHTML = `<div class="pk-empty">${esc(errText(e))}</div>`; return; }
    if (!list.length) { found.innerHTML = '<div class="pk-empty">Ничего не нашлось — поправьте название и нажмите ещё раз</div>'; return; }
    found.innerHTML = list.map((x, i) => `<div class="pk" data-i="${i}"><i style="background-image:url('${thumb(x.thumb)}')"></i><div><b>${esc(x.title)}</b><small>${esc(x.artist)}${x.album ? ' · ' + esc(x.album) : ''}${x.duration ? ' · ' + fmt(x.duration) : ''}${t.duration && x.duration && Math.abs(x.duration - t.duration) <= 3 ? ' · ✓ длительность совпадает' : ''}</small></div></div>`).join('');
    found.querySelectorAll('.pk').forEach(el => el.onclick = () => {
      const x = list[+el.dataset.i];
      f.title.value = x.title; f.artist.value = x.artist; f.album.value = x.album || '';
      if (x.thumb) { st.coverUrl = x.thumb.replace('/500x500-', '/1000x1000-'); st.coverFile = ''; cov.style.backgroundImage = `url('${thumb(x.thumb)}')`; }
      found.hidden = true;
    });
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const btn = f.querySelector('.primary'); btn.disabled = true;
    try {
      const r = await lbx.editTrack(id, { title: f.title.value, artist: f.artist.value, album: f.album.value, coverFile: st.coverFile, coverUrl: st.coverUrl });
      L.tracks[id] = r.track; close();
      patchRow(id); renderNow(); if (Q.ids[Q.idx] === id) { updateBg(); pushNow(); pickCoverColor(r.track.thumb); }
      toast(r.warn || 'Сохранено', r.warn ? 'error' : '');
    } catch (er) { btn.disabled = false; toast(errText(er), 'error'); }
  };
}

// ── Поделиться плейлистом ──
// Подарок .lbxshare (lib/playlist-share.js) — только для настоящего плейлиста: точный порядок, повторы, проверка у получателя
// строка — id плейлиста (подарок .lbxshare); { name, ids } — «Любимые» или умный список: у них подарка нет, файл .linkbox
async function sharePlaylist(id) {
  if (typeof id !== 'string') return exportLegacyPlaylist(id);
  try {
    const r = await lbx.sharePlaylist(id);
    if (r) toast(`Готово: ${r.file.split(/[\\/]/).pop()} (${tracksWord(r.count)}${r.skipped ? `, пропущено: ${r.skipped}` : ''}). Это файл .lbxshare для импорта получателем`);
  } catch (e) { toast(errText(e), 'error'); }
}
// Файл .linkbox (старый формат, его открывает и Linkbox 0.6.2): ref — { id } для плейлиста
// или { name, ids, cover } для «Любимых», умного плейлиста и выделения
async function exportLegacyPlaylist(ref) {
  try {
    const r = await lbx.exportPlaylist(typeof ref === 'string' ? { id: ref } : ref);
    if (r) toast(`Файл .linkbox сохранён: ${r.fallback ? r.file : r.file.split(/[\\/]/).pop()} (${tracksWord(r.count)}). Друг перетащит его в окно Linkbox`);
  } catch (e) { toast(errText(e), 'error'); }
}
async function importPlaylistFile(file) {
  if (file.size > 20 * 1048576) return toast(`${file.name}: файл слишком большой для плейлиста`, 'error');
  try { afterImport(await lbx.importPlaylistText(await file.text())); }
  catch (e) { toast(`${file.name}: ${errText(e)}`, 'error'); }
}
function afterImport(r) {
  if (!r) return;
  r.tracks.forEach(t => { L.tracks[t.id] = t; tmp.delete(t.id); });
  L.order = r.order;
  const i = L.playlists.findIndex(p => p.id === r.playlist.id); if (i >= 0) L.playlists[i] = r.playlist; else L.playlists.push(r.playlist);
  view = { name: 'playlist', id: r.playlist.id }; filter = ''; closeNow(); render(); $('#main').scrollTop = 0;
  toast(`Плейлист «${r.playlist.name}» добавлен: новых треков ${r.added}${r.had ? `, уже были у вас — ${r.had}` : ''}`);
}
lbx.on('playlist:imported', afterImport);
$('#impPl').onclick = async () => { try { afterImport(await lbx.importPlaylist()); } catch (e) { toast(errText(e), 'error'); } };
