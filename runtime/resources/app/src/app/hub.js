'use strict';
// Экраны как на телефоне: «Библиотека» (плитки, плейлисты, исполнители), «Я» (статистика, телефон, оформление), «Оформление».
const lookName = () => { const l = lookOf(L.settings); return `${MODES[l.mode]} · ${(THEMES.find(t => t.id === l.theme) || { name: 'свой цвет' }).name}${l.cover ? ' · от обложки' : ''}${accentWhereOf(L.settings) !== 'all' ? ' · ' + ACCENT_WHERE[accentWhereOf(L.settings)].toLowerCase() : ''}`; };
// Обложка плейлиста: своя или первого трека с картинкой
const plThumb = p => p.cover || (p.tracks || []).map(id => L.tracks[id]?.thumb).find(Boolean) || '';
const goView = name => { view = { name }; filter = ''; sort = 'added'; SEL.ids.clear(); NAV.stack.length = 0; closeNow(); preview = null; renderPreview(); render(); $('#main').scrollTop = 0; };
ACT.hubgo = b => goView(b.dataset.v);
ACT.golook = () => goView('look');

// ── Библиотека ──
function renderLib(v) {
  const all = L.order.map(id => L.tracks[id]).filter(Boolean);
  const nLiked = all.filter(t => t.liked).length, nDl = all.filter(t => t.file).length;
  const nBad = all.filter(isBad).length, nAlt = all.filter(t => t.altReason).length;
  const total = all.reduce((s, t) => s + (t.duration || 0), 0);
  const tile = (go, ic, name, sub) => `<button class="tile" data-a="hubgo" data-v="${go}"><span class="tile-ic">${icon(ic)}</span><span class="tile-t"><b>${name}</b><small>${esc(sub)}</small></span>${icon('chev')}</button>`;
  const pcard = (attrs, cov, name, n, cls = '') => `<div class="pcard${cls}" ${attrs} title="${esc(name)}"><i${cov ? ` style="background-image:url('${thumb(cov)}')"` : ''}>${cov ? '' : icon(cls ? 'heart-f' : 'list')}</i>
    <span class="pc-t"><b>${esc(name)}</b><small>${tracksWord(n)}</small></span><button class="pp" data-a="hubplplay" title="Слушать">${icon('play')}</button></div>`;
  // Исполнители: у кого больше всего треков в библиотеке; картинка — обложка самого слушаемого
  const by = new Map();
  for (const t of all) {
    const name = (t.artist || '').trim(); if (!name || t.parent) continue;
    const o = by.get(name.toLowerCase()) || { name, n: 0, best: null };
    o.n++; if (t.thumb && (!o.best || (t.plays || 0) > (o.best.plays || 0))) o.best = t;
    by.set(name.toLowerCase(), o);
  }
  const arts = [...by.values()].filter(a => a.n >= 2).sort((a, b) => b.n - a.n).slice(0, 14);
  v.innerHTML = `<div class="hub">
    <div class="v-head"><div class="grow"><h1>Библиотека</h1><div class="sub">${tracksWord(all.length)}${total ? ' · ' + fmtLong(total) : ''}</div></div>
      <button class="btn" data-a="gospotify">${icon('import')}Импорт из Spotify</button>
      <button class="btn primary" data-a="hubnewpl">${icon('plus')}Новый плейлист</button></div>
    <div class="tiles">
      ${tile('library', 'list', 'Все треки', tracksWord(all.length))}
      ${tile('liked', 'heart', 'Любимые треки', tracksWord(nLiked))}
      ${tile('history', 'clock', 'История', 'что и сколько слушали')}
      ${tile('downloaded', 'down', 'Скачанные', `${nDl} из ${all.length}`)}
      ${nBad || nAlt ? tile('broken', 'warn', 'Недоступные', `${nBad} без замены · ${nAlt} заменено`) : ''}
    </div>
    ${smartHubHtml()}
    <section class="hs"><div class="hs-head"><div class="grow"><h2>Плейлисты</h2></div></div>
      <div class="pgrid">${pcard('data-a="hubgo" data-v="liked"', '', 'Любимые треки', nLiked, ' liked')}${L.playlists.map(p => pcard(`data-a="hubpl" data-pl="${esc(p.id)}"`, plThumb(p), p.name, p.tracks.length)).join('')}
        <button class="pcard pnew" data-a="hubnewpl"><span>${icon('plus')}</span>Новый плейлист</button></div></section>
    ${followsHubHtml()}
    ${arts.length ? `<section class="hs"><div class="hs-head"><div class="grow"><h2>Исполнители</h2></div></div>
      <div class="cards arts">${arts.map(a => `<div class="acard" data-a="hubart" data-name="${esc(a.name)}" title="${esc(a.name)}"><div class="c-cover round" style="background-image:url('${thumb(a.best?.thumb)}')"></div><div class="c-title">${esc(a.name)}</div><div class="c-artist">${tracksWord(a.n)}</div></div>`).join('')}</div></section>` : ''}
  </div>`;
}
ACT.hubpl = b => { view = { name: 'playlist', id: b.dataset.pl }; filter = ''; sort = 'added'; SEL.ids.clear(); render(); $('#main').scrollTop = 0; };
ACT.hubplplay = b => {
  const c = b.closest('.pcard'), pl = c.dataset.pl ? L.playlists.find(p => p.id === c.dataset.pl) : null;
  const ids = pl ? pl.tracks.filter(id => L.tracks[id]) : L.order.filter(id => L.tracks[id]?.liked);
  if (ids.length) playList(ids, 0); else toast('Здесь пока нет треков');
};
ACT.hubart = b => openArtist({ name: b.dataset.name });
ACT.hubnewpl = () => $('#newPl').click();

// ── Профиль: своё имя и аватарка (слева внизу и на экране «Я»). У каждого, кто поставил Linkbox, — свои: хранятся
// в его настройках (profileName, profileAva — картинка 256×256, data:image/jpeg), регистрации нет ──
const profName = () => String(L.settings.profileName || '').trim() || 'Мой профиль';
const profLetter = () => (Array.from(profName())[0] || 'М').toLocaleUpperCase('ru');
const avaHtml = (cls = '') => L.settings.profileAva ? `<span class="me-ava img ${cls}" style="background-image:url('${L.settings.profileAva}')"></span>` : `<span class="me-ava ${cls}">${esc(profLetter())}</span>`;
function paintProfile() {
  const a = $('#meAva'); if (!a) return;
  const img = L.settings.profileAva || '';
  a.classList.toggle('img', !!img); a.style.backgroundImage = img ? `url('${img}')` : ''; a.textContent = img ? '' : profLetter();
  $('#meName').textContent = profName();
  $('#meSub').innerHTML = L.settings.gameMode ? '<span class="game-pill">Игровой режим</span>' : esc(tracksWord(L.order.length));
}
async function saveProfile(patch) {
  Object.assign(L.settings, patch); await lbx.setSettings(patch); paintProfile();
  if (view.name === 'me') renderMe($('#view'));
}
// Имя — прямо в заголовке: Enter — сохранить, Esc — отмена
ACT.profname = () => {
  const box = $('#profNameBox'); if (!box || box.querySelector('form')) return;
  box.innerHTML = `<form class="prof-form"><input id="profIn" maxlength="32" placeholder="Как тебя называть?" value="${esc(L.settings.profileName || '')}" spellcheck="false" aria-label="Имя в профиле"><button class="btn primary">Сохранить</button><button type="button" class="btn" data-a="profcancel">Отмена</button></form>`;
  const f = box.querySelector('form'), inp = $('#profIn');
  inp.focus(); inp.select();
  inp.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); renderMe($('#view')); } };
  f.onsubmit = e => { e.preventDefault(); saveProfile({ profileName: inp.value.trim().slice(0, 32) }); toast('Имя сохранено'); };
};
ACT.profcancel = () => renderMe($('#view'));
// Аватарка: своя картинка → квадрат 256×256 по центру (JPEG), хранится в настройках
function avatarFrom(src) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'), n = 256, s = Math.min(img.naturalWidth, img.naturalHeight);
      c.width = c.height = n;
      c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, n, n);
      saveProfile({ profileAva: c.toDataURL('image/jpeg', 0.86) }).then(ok, fail);
    };
    img.onerror = () => fail(new Error('Эту картинку открыть не получилось'));
    img.src = src;
  });
}
ACT.profava = async () => {
  try { const p = await lbx.pickAvatar(); if (!p) return; await avatarFrom(p); toast('Аватарка обновлена'); }
  catch (e) { toast(errText(e), 'error'); }
};
ACT.profavaoff = () => { saveProfile({ profileAva: '' }); toast('Фото убрано — вместо него первая буква имени'); };

// ── Я ──
async function renderMe(v) {
  const all = L.order.map(id => L.tracks[id]).filter(Boolean);
  const nDl = all.filter(t => t.file).length;
  const row = (attrs, ic, name, val = '') => `<button class="lrow" ${attrs}>${icon(ic)}<span class="lr-t">${name}</span><span class="lr-v">${esc(val)}</span>${icon('chev')}</button>`;
  const fxName = fxIsNeutral(fxCur) ? 'Обычный' : fxLabel(fxCur);
  v.innerHTML = `<div class="me">
    <div class="me-head"><button class="me-ava-btn" data-a="profava" title="Сменить аватарку">${avaHtml('big')}<i>${icon('edit')}</i></button>
      <div class="grow"><div id="profNameBox"><h1>${esc(profName())}</h1></div><div class="sub" id="meSync2">&nbsp;</div>
        <div class="prof-acts"><button class="lnk" data-a="profname">${icon('edit')}Изменить имя</button>${L.settings.profileAva ? `<button class="lnk" data-a="profavaoff">${icon('x')}Убрать фото</button>` : ''}</div></div>
      <button class="btn" data-a="hubgo" data-v="settings">${icon('gear')}Настройки</button></div>
    <div class="me-stats">
      <div class="stat"><b>${all.length}</b><small>${tracksWord(all.length).replace(/^\d+ /, '')}</small></div>
      <div class="stat"><b>${L.playlists.length}</b><small>${plural(L.playlists.length, 'плейлист', 'плейлиста', 'плейлистов').replace(/^\d+ /, '')}</small></div>
      <div class="stat"><b>${nDl}</b><small>скачано</small></div>
      <div class="stat"><b id="meHours">…</b><small>звучала музыка</small></div>
    </div>
    <button class="me-sync" data-a="totransfer"><span class="ms-ic">${icon('sync')}</span><span class="grow"><b id="meSyncT">Телефон</b><small id="meSyncS">Проверяю…</small></span>${icon('chev')}</button>
    <div class="lcard">
      ${row('data-a="golook"', 'palette', 'Оформление', lookName())}
      ${row('data-a="mefx"', 'fx', 'Режим прослушивания', fxName)}
      ${row('data-a="hubgo" data-v="history"', 'clock', 'История прослушивания')}
      ${row('data-a="hubgo" data-v="downloaded"', 'down', 'Скачанное', `${nDl} из ${all.length}`)}
      ${row('data-a="gospotify"', 'import', 'Импорт из Spotify')}
      ${row('data-a="godupes"', 'list', 'Одинаковые треки')}
      ${row('data-a="hubgo" data-v="settings"', 'gear', 'Настройки')}
    </div></div>`;
  lbx.historyStats('all').then(st => { if ($('#meHours')) $('#meHours').textContent = st.total?.sec ? durText(st.total.sec).replace(/ \d+ мин$/, '') : '0'; }).catch(() => { if ($('#meHours')) $('#meHours').textContent = '—'; });
  const st = await lbx.phoneStatus().catch(() => null);
  if (view.name !== 'me' || !$('#meSyncT')) return;
  const when = ts => new Date(ts).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const dev = st && [...st.devices].sort((a, b) => (b.syncAt || b.seen || 0) - (a.syncAt || a.seen || 0))[0];
  const t = dev ? `Вместе с «${dev.name}»` : 'Linkbox на телефоне';
  const s = !st ? 'Не получилось проверить' : dev ? (dev.syncAt ? `Синхронизировано ${when(dev.syncAt)}` : dev.seen ? `Был на связи ${when(dev.seen)}` : 'Подключён')
    : 'Покажите QR-код — библиотека, лайки и плейлисты станут общими';
  $('#meSyncT').textContent = t; $('#meSyncS').textContent = s;
  $('#meSync2').textContent = dev ? `${t.replace('Вместе с', 'Телефон')} · ${s.toLowerCase()}` : 'Телефон не подключён';
}
ACT.mefx = () => $('#bFx').click();

// ── Оформление ──
// Цвет, который сейчас на экране: с «Цветом от обложки» — оттенок обложки
// В «Монохроме» (accentWhere: mono) — оттенки «Графита», цвет темы не используется
const effLook = () => { const l = lookOf(L.settings); if (accentWhereOf(L.settings) === 'mono') return { ...l, theme: 'mono' }; return l.cover && coverAccent ? { ...l, theme: 'cover', hue: hueOf(coverAccent) } : l; };
const SIDE_NOTE = {
  normal: 'Меню — «островок» с названиями, как всегда',
  light: 'Без подложки и рамки, просторнее; выбранный пункт — полоской',
  tiles: 'Разделы — квадратными плитками, плейлисты — крупными обложками в два ряда',
  capsule: 'Узкая «капсула»: значки и круглые обложки, название — при наведении',
};
const ACCENT_NOTE = {
  all: 'Цвет темы — у всех кнопок, значков и ползунков, как раньше',
  main: 'Цвет — у кнопки play, полосы прогресса и выбранного пункта меню; остальные значки и ползунки — цветом текста',
  mono: 'Совсем без цвета: play и прогресс цветом текста, без свечения — цвет даёт только обложка',
};
function renderLook(v) {
  const s = L.settings, look = lookOf(s), light = look.mode === 'light', custom = !THEMES.some(t => t.id === look.theme), where = accentWhereOf(s);
  const mock = m => { const c = lookColors({ ...effLook(), mode: m }); return `<span class="mock" style="background:${c['--bg']}"><i class="h" style="background:${c['--text']}"></i><i class="c" style="background:linear-gradient(135deg, ${c['--accent2']}, ${c['--accent']})"></i><i style="background:${c['--panel']};box-shadow:inset 0 0 0 1px ${c['--line']}"></i><i class="s" style="background:${c['--panel']};box-shadow:inset 0 0 0 1px ${c['--line']}"></i></span>`; };
  const sws = THEMES.map(t => { const [a, d] = t[light ? 'light' : 'dark']; return `<button class="swc${look.theme === t.id ? ' on' : ''}" data-a="lkcolor" data-v="${t.id}" style="--sw:${a}"><i style="background:linear-gradient(135deg, ${a}, ${d})"></i>${t.name}</button>`; }).join('')
    + `<button class="swc rainbow${custom ? ' on' : ''}" data-a="lkcolor" data-v="custom" style="--sw:${hslHex(look.hue, .8, .55)}"><i>${icon('plus')}</i>Свой</button>`;
  const seg = (key, opts) => `<div class="seg" data-lk="${key}">${opts.map(([k, n]) => `<button data-v="${k}" class="${String(s[key]) === String(k) ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  v.innerHTML = `<div class="set look">
    <div class="v-head"><button class="ib back" data-a="hubgo" data-v="me" title="Назад">${icon('back')}</button><div class="grow"><h1>Оформление</h1><div class="sub">Как в Linkbox на телефоне: тема, цвет и «Цвет от обложки»</div></div></div>
    ${s.gameMode ? `<div class="row"><div class="lbl">Включён игровой режим<small>Пока он включён, фон окна, подложки в цвет обложки, тени и анимации выключены — окно почти не нагружает компьютер. Всё, что выбрано ниже, сохранено и вернётся, когда режим выключите</small></div>${seg('gameMode', [[true, 'Вкл'], [false, 'Выкл']])}</div>` : ''}
    <h2>Тема</h2>
    <div class="lk-modes">${Object.keys(MODES).map(m => `<button class="lk-mode${look.mode === m ? ' on' : ''}" data-a="lkmode" data-v="${m}">${mock(m)}<b>${MODES[m]}</b></button>`).join('')}</div>
    <h2>Цвет · ${where === 'mono' ? 'в монохроме не используется' : `оттенки для ${light ? 'светлой' : 'тёмной'} темы`}</h2>
    <div class="lk-sws">${sws}</div>
    ${custom ? `<div class="row"><div class="lbl">Свой оттенок</div><input type="range" class="hue" id="lkHue" min="0" max="359" step="1" value="${look.hue}"></div>` : ''}
    <div class="row lk-cover"><div class="lbl">Цвет от обложки<small>Цвет кнопок, свечение сверху и подложки (наведение, выбранное, кнопки) подстраиваются под обложку того, что играет — текст на них остаётся читаемым</small></div>${seg('lookCover', [[true, 'Да'], [false, 'Нет']])}</div>
    <h2>Вид</h2>
    <div class="row"><div class="lbl">Где акцент<small>${ACCENT_NOTE[where]}</small></div><div class="seg" data-lk="accentWhere">${Object.entries(ACCENT_WHERE).map(([k, n]) => `<button data-v="${k}" class="${where === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
    <div class="row"><div class="lbl">Вид меню<small>${SIDE_NOTE[sideStyleOf(s)]}</small></div><div class="seg" data-lk="sideStyle">${Object.entries(SIDE_STYLES).map(([k, n]) => `<button data-v="${k}" class="${sideStyleOf(s) === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
    <h2>Текст</h2>
    <div class="row"><div class="lbl">Шрифт</div><select id="lkFont">${['Inter', 'system-ui', 'Noto Sans', 'JetBrains Mono', 'Georgia'].map(f => `<option${(s.font || 'Inter') === f ? ' selected' : ''}>${f}</option>`).join('')}</select></div>
    <div class="row"><div class="lbl">Размер текста</div><input type="range" id="lkSize" min="12" max="18" step="1" value="${s.fontSize || 14}"><span class="val" id="lkSizeV">${s.fontSize || 14}px</span></div>
    <h2>Фон окна</h2>
    <div class="row"><div class="lbl">Картинка за окном<small>Размытая обложка того, что играет, или своя картинка — под меню и списками</small></div>${seg('bgMode', [['none', 'Нет'], ['blur', 'Размытая обложка'], ['image', 'Своя картинка']])}</div>
    ${s.bgMode === 'image' ? `<div class="row"><div class="lbl">Картинка<small class="path">${esc(s.bgImage || 'не выбрана')}</small></div><button class="btn" id="lkPickBg">Выбрать…</button></div>` : ''}
    ${s.bgMode !== 'none' ? `<div class="row"><div class="lbl">Яркость фона</div><input type="range" id="lkBgOp" min="0.05" max="1" step="0.05" value="${s.bgOpacity}"><span class="val" id="lkBgOpV">${s.bgOpacity}</span></div>` : ''}
  </div>`;
  v.querySelectorAll('.seg[data-lk]').forEach(g => g.onclick = e => { const b = e.target.closest('button'); if (!b) return; const val = b.dataset.v === 'true' ? true : b.dataset.v === 'false' ? false : b.dataset.v; setLook({ [g.dataset.lk]: val }); });
  $('#lkFont').onchange = e => setLook({ font: e.target.value }, false);
  const rng = (id, key, fmtV) => { const r = $(id); if (!r) return; paint(r); r.oninput = () => { paint(r); L.settings[key] = +r.value; $(id + 'V').textContent = fmtV(+r.value); applySettings(); }; r.onchange = () => lbx.setSettings({ [key]: +r.value }); };
  rng('#lkSize', 'fontSize', x => x + 'px'); rng('#lkBgOp', 'bgOpacity', x => x);
  const hue = $('#lkHue');
  if (hue) { hue.oninput = () => { L.settings.lookHue = +hue.value; applySettings(); paintLookPicks(); }; hue.onchange = () => lbx.setSettings({ lookHue: +hue.value }); }
  if ($('#lkPickBg')) $('#lkPickBg').onclick = async () => { const f = await lbx.pickImage(); if (f) setLook({ bgImage: f }); };
}
// Превью тем и кружки цветов зависят от выбранного цвета — перерисовываем без пересоздания ползунка
function paintLookPicks() {
  const look = lookOf(L.settings);
  document.querySelectorAll('.lk-mode').forEach(b => { const c = lookColors({ ...effLook(), mode: b.dataset.v }); const m = b.querySelector('.mock'); m.style.background = c['--bg']; m.querySelector('.c').style.background = `linear-gradient(135deg, ${c['--accent2']}, ${c['--accent']})`; });
  const r = document.querySelector('.swc.rainbow'); if (r) r.style.setProperty('--sw', hslHex(look.hue, .8, .55));
}
function setLook(patch, again = true) {
  Object.assign(L.settings, patch); lbx.setSettings(patch);
  if ('lookCover' in patch) { if (patch.lookCover) pickCoverColor(T(Q.ids[Q.idx])?.thumb); else coverAccent = null; }
  applySettings();
  if (again && view.name === 'look') { const y = $('#main').scrollTop; renderLook($('#view')); $('#main').scrollTop = y; }
}
ACT.lkmode = b => setLook({ lookMode: b.dataset.v });
ACT.lkcolor = b => setLook(b.dataset.v === 'custom' ? { lookTheme: 'custom', lookHue: lookOf(L.settings).hue } : { lookTheme: b.dataset.v });
