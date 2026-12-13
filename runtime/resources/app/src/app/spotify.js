'use strict';
// Экран «Импорт из Spotify».
// ── Spotify: вход и импорт ──
const sp = { status: null, list: null, loading: false, err: '', liked: true, sel: new Set(), busy: false, prog: null, waiting: false };
async function renderSpotify(v, reload = false) {
  if (!sp.status || reload) sp.status = await lbx.spotifyStatus().catch(() => ({ clientId: false, loggedIn: false, redirect: 'http://127.0.0.1:8888/callback' }));
  if (view.name !== 'spotify') return;
  const st = sp.status, s = L.settings;
  if (st.loggedIn && !sp.list && !sp.loading && !sp.err) loadSpotifyList();
  const copy = t => `<button class="btn sm" data-copy="${esc(t)}">Скопировать</button>`;
  const archive = `<h2>Без Premium — из архива данных Spotify</h2>
    <ol class="sp-steps">
      <li>Откройте <a href="https://www.spotify.com/account/privacy/" target="_blank">spotify.com → Аккаунт → Конфиденциальность</a>.</li>
      <li>Внизу, в «Скачать свои данные», отметьте <b>Account data</b> (данные аккаунта) и нажмите «Запросить». Подтвердите письмо на почте.</li>
      <li>Через несколько дней придёт письмо со ссылкой на <code>my_spotify_data.zip</code> — скачайте его.</li>
      <li>Нажмите кнопку ниже и выберите этот архив (распаковывать не нужно). Любимые станут лайками, плейлисты — плейлистами, все треки целиком. Обложки подтянутся сами.</li>
    </ol>
    <div class="row"><div class="lbl">Архив Spotify${sp.prog ? `<small>${esc(sp.prog.text)}</small>` : ''}</div><button class="btn primary" data-sp="archive" ${sp.busy ? 'disabled' : ''}>${icon('import')}${sp.busy ? 'Импортирую…' : 'Выбрать архив…'}</button></div>`;
  const connect = `<h2>С Premium — вход в аккаунт</h2>
    <ol class="sp-steps">
      <li>Откройте <a href="https://developer.spotify.com/dashboard" target="_blank">developer.spotify.com/dashboard</a> и войдите своим аккаунтом Spotify. <b>Нужен Spotify Premium</b> — с 2026 года без него Spotify не даёт подключать свои приложения.</li>
      <li>Нажмите <b>Create app</b>. Название — <code>Linkbox</code>, описание — любое.</li>
      <li>В поле <b>Redirect URIs</b> вставьте <code>${esc(st.redirect)}</code> ${copy(st.redirect)} и нажмите <b>Add</b>.</li>
      <li>В вопросе «Which API/SDKs are you planning to use?» отметьте <b>Web API</b>, поставьте галочку согласия и нажмите <b>Save</b>.</li>
      <li>На странице приложения скопируйте <b>Client ID</b> и вставьте ниже. «Client secret» не нужен.</li>
    </ol>
    <div class="row"><div class="lbl">Client ID</div><input id="spClient" value="${esc(s.spotifyClientId || '')}" placeholder="32 символа из Spotify" spellcheck="false" style="width:320px"></div>
    <div class="row"><div class="lbl">Вход<small>${sp.waiting ? 'Жду, пока вы войдёте в браузере и нажмёте «Agree»…' : 'Откроется браузер — войдите в Spotify и нажмите «Agree», потом вернитесь сюда'}</small></div>
      <button class="btn primary" data-sp="login" ${st.clientId && !sp.waiting ? '' : 'disabled'}>${sp.waiting ? 'Жду входа…' : 'Войти через Spotify'}</button></div>`;
  v.innerHTML = `<div class="set sp">
    <div class="v-head"><div class="grow"><h1>Импорт из Spotify</h1><div class="sub">Любимые треки станут лайками, плейлисты — плейлистами. Звук Spotify не отдаёт: каждый трек при первом включении находится на YouTube.</div></div></div>
    ${st.loggedIn ? `<div class="row"><div class="lbl">Вы вошли как <b>${esc(st.user)}</b></div><button class="btn" data-sp="logout" ${sp.busy ? 'disabled' : ''}>Выйти</button></div>${spListHtml()}` : archive + connect}
  </div>`;
  const ci = $('#spClient');
  if (ci) ci.onchange = async () => { const id = ci.value.trim(); L.settings.spotifyClientId = id; await lbx.setSettings({ spotifyClientId: id }); renderSpotify(v, true); };
}
function spListHtml() {
  if (sp.err) return `<div class="empty">${esc(sp.err)}<div class="hint"><button class="btn" data-sp="reload">Ещё раз</button></div></div>`;
  if (!sp.list) return '<div class="empty">Загружаю ваши плейлисты…</div>';
  const { likedTotal, likedAt, playlists } = sp.list;
  const n = (sp.liked ? 1 : 0) + sp.sel.size;
  const prog = sp.prog ? `<div class="sp-prog"><div>${esc(sp.prog.text)}${sp.prog.total ? ` — ${sp.prog.done} из ${sp.prog.total}` : '…'}</div><div class="shz-bar"><i id="spBar" style="width:${sp.prog.total ? sp.prog.done / sp.prog.total * 100 : 3}%"></i></div></div>` : '';
  return `<div class="v-tools">
      <button class="btn primary" data-sp="import" ${sp.busy || !n ? 'disabled' : ''}>${icon('import')}${sp.busy ? 'Импортирую…' : `Импортировать${n ? ` (${n})` : ''}`}</button>
      <button class="btn" data-sp="all" ${sp.busy ? 'disabled' : ''}>Выбрать все</button><button class="btn" data-sp="none" ${sp.busy ? 'disabled' : ''}>Снять все</button>
    </div>${prog}
    <div class="sp-list">
      <label class="sp-item"><input type="checkbox" data-spl="liked" ${sp.liked ? 'checked' : ''} ${sp.busy ? 'disabled' : ''}><div class="sp-cover liked">${icon('heart-f')}</div>
        <div class="grow"><div class="sp-t">Любимые треки</div><div class="sp-s">${tracksWord(likedTotal)} · станут лайками в Linkbox${likedAt ? ' · уже импортировались — повтор добавит только новые' : ''}</div></div></label>
      ${playlists.map(p => `<label class="sp-item"><input type="checkbox" data-spl="${esc(p.id)}" ${sp.sel.has(p.id) ? 'checked' : ''} ${sp.busy ? 'disabled' : ''}><div class="sp-cover" style="background-image:url('${thumb(p.image)}')"></div>
        <div class="grow"><div class="sp-t">${esc(p.name)}</div><div class="sp-s">${tracksWord(p.total)} · ${p.own ? 'ваш' : 'от ' + esc(p.owner) + ' · доступ зависит от Spotify'}${p.imported ? ' · уже в Linkbox — обновится' : ''}</div></div></label>`).join('')}
      ${playlists.length ? '' : '<div class="empty">Плейлистов нет</div>'}
    </div>`;
}
async function loadSpotifyList() {
  sp.loading = true; sp.err = '';
  try { sp.list = await lbx.spotifyList(); }
  catch (e) { sp.err = errText(e); if (/войдите/i.test(sp.err)) sp.status = null; }
  sp.loading = false;
  if (view.name === 'spotify') renderSpotify($('#view'), !sp.status);
}
lbx.on('spotify:progress', d => {
  sp.prog = d;
  if (view.name !== 'spotify') return;
  const bar = $('#spBar'), box = $('.sp-prog > div');
  if (bar && box) { box.textContent = `${d.text}${d.total ? ` — ${d.done} из ${d.total}` : '…'}`; bar.style.width = (d.total ? d.done / d.total * 100 : 3) + '%'; }
  else renderSpotify($('#view'));
});
document.addEventListener('change', e => {
  const c = e.target.closest('[data-spl]'); if (!c) return;
  if (c.dataset.spl === 'liked') sp.liked = c.checked; else c.checked ? sp.sel.add(c.dataset.spl) : sp.sel.delete(c.dataset.spl);
  renderSpotify($('#view'));
});
document.addEventListener('click', async e => {
  const a = e.target.closest('[data-sp]')?.dataset.sp; if (!a) return;
  const v = $('#view');
  if (a === 'login') {
    sp.waiting = true; renderSpotify(v);
    try { sp.status = await lbx.spotifyLogin(); sp.list = null; sp.err = ''; toast(`Spotify подключён: ${sp.status.user}`); }
    catch (err) { toast(errText(err), 'error'); }
    sp.waiting = false; renderSpotify(v);
  } else if (a === 'logout') { sp.status = await lbx.spotifyLogout(); sp.list = null; renderSpotify(v); }
  else if (a === 'archive') {
    sp.busy = true; sp.prog = { text: 'Читаю архив…' }; renderSpotify(v);
    try {
      const r = await lbx.spotifyImportExport();
      if (r) {
        L = await lbx.getLibrary(); renderSide();
        toast(`Импорт готов: любимых — ${r.liked}${r.liked !== r.likedNew ? ` (новых ${r.likedNew})` : ''}${r.playlists.length ? ', ' + plural(r.playlists.length, 'плейлист', 'плейлиста', 'плейлистов') : ''}. Обложки подтягиваются…`);
      }
    } catch (err) { toast(errText(err), 'error'); }
    sp.busy = false; sp.prog = null;
    if (view.name === 'spotify') renderSpotify(v);
  } else if (a === 'reload') { sp.err = ''; sp.list = null; renderSpotify(v, true); }
  else if (a === 'all') { sp.liked = true; sp.list?.playlists.forEach(p => sp.sel.add(p.id)); renderSpotify(v); }
  else if (a === 'none') { sp.liked = false; sp.sel.clear(); renderSpotify(v); }
  else if (a === 'import') {
    sp.busy = true; sp.prog = { text: 'Начинаю', done: 0, total: 0 }; renderSpotify(v);
    try {
      const r = await lbx.spotifyImport({ liked: sp.liked, playlists: [...sp.sel] });
      L = await lbx.getLibrary(); renderSide();
      const parts = [];
      if (sp.liked) parts.push(`любимых — ${r.liked}${r.liked !== r.likedNew ? ` (новых ${r.likedNew})` : ''}`);
      if (r.playlists.length) parts.push(`${plural(r.playlists.length, 'плейлист', 'плейлиста', 'плейлистов')}`);
      toast('Импорт готов: ' + parts.join(', '));
      r.errors.forEach(x => toast(x, 'error'));
      sp.sel.clear(); sp.list = null;
    } catch (err) { toast(errText(err), 'error'); }
    sp.busy = false; sp.prog = null;
    if (view.name === 'spotify') renderSpotify(v);
  }
});
