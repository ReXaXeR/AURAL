'use strict';
// Умные плейлисты на компьютере: раздел в «Библиотеке», экран списка (lists.js, view 'smart'), редактор условий.
// Условия и готовые плейлисты — src/smart.js (общий с телефоном), хранение — lib/library.js (saveSmart, deleteSmart).
const smartCtx = () => ({ tracks: L.tracks, order: L.order, isDl: t => !!t.file });
const smartAll = () => SMART.all(L.smart);
const smartDef = id => SMART.find(L.smart, id);
const smartIds = def => SMART.list(def, smartCtx());
function openSmart(id) { view = { name: 'smart', id }; filter = ''; sort = 'added'; SEL.ids.clear(); NAV.stack.length = 0; closeNow(); render(); $('#main').scrollTop = 0; }

// Обложка: четыре обложки треков, одна или значок
const smartThumbs = ids => { const out = []; for (const id of ids) { const u = L.tracks[id]?.thumb; if (u && !out.includes(u)) out.push(u); if (out.length >= 4) break; } return out; };
function smartCardCover(s, ids) {
  const th = smartThumbs(ids);
  if (th.length >= 4) return `<i class="mos">${th.map(u => `<b style="background-image:url('${thumb(u)}')"></b>`).join('')}</i>`;
  return th[0] ? `<i style="background-image:url('${thumb(th[0])}')"></i>` : `<i class="sm-empty">${icon(s.ic || 'smart')}</i>`;
}
function smartCoverTile(s, ids) {
  const th = smartThumbs(ids);
  if (th.length >= 4) return `<div class="v-cover mos">${th.map(u => `<b style="background-image:url('${thumb(u)}')"></b>`).join('')}</div>`;
  if (th[0]) return `<div class="v-cover" style="background-image:url('${thumb(th[0])}')"></div>`;
  return `<div class="v-cover tile-cov">${icon(s.ic || 'smart')}</div>`;
}

// Раздел в «Библиотеке»
function smartHubHtml() {
  const card = s => {
    const ids = smartIds(s);
    // значок в углу — когда на карточке обложки (без них значок и так крупно посередине)
    const badge = smartThumbs(ids).length ? `<span class="sm-badge">${icon(s.ic || 'smart')}</span>` : '';
    return `<div class="pcard smart" data-a="smartopen" data-sm="${esc(s.id)}" title="${esc(SMART.describe(s))}">${smartCardCover(s, ids)}${badge}
      <span class="pc-t"><b>${esc(s.name)}</b><small>${tracksWord(ids.length)}</small></span><button class="pp" data-a="smartplay" title="Слушать">${icon('play')}</button></div>`;
  };
  return `<section class="hs"><div class="hs-head"><div class="grow"><h2>Умные плейлисты</h2><small>Собираются сами по условиям и обновляются на ходу</small></div></div>
    <div class="pgrid smgrid">${smartAll().map(card).join('')}<button class="pcard pnew" data-a="smartnew"><span>${icon('plus')}</span>Свой умный плейлист</button></div></section>`;
}
// Кнопки на экране списка
function smartTools(s) {
  return `<button class="btn" data-a="smartedit" title="Какие треки сюда попадают">${icon('edit')}Изменить условия</button>`
    + (s.builtin ? (s.changed ? `<button class="btn" data-a="smartreset" title="Условия как у готового плейлиста">Вернуть как было</button>` : '') : `<button class="btn" data-a="smartdel">Удалить</button>`)
    + `<button class="btn" data-a="smartsave" title="Сохранить нынешний список обычным плейлистом — он больше не будет меняться сам">${icon('list')}Сохранить как плейлист</button>`;
}
function smartEmptyHtml(s) {
  if (filter) return `<div class="empty">Ничего не нашлось по «${esc(filter)}»</div>`;
  return `<div class="empty"><h2>Пока пусто</h2>${esc(s.empty || 'Сюда сами попадут треки, которые подходят под условия: ' + SMART.describe(s).toLowerCase())}</div>`;
}

ACT.smartopen = b => openSmart(b.dataset.sm);
ACT.smartplay = b => { const s = smartDef(b.closest('[data-sm]').dataset.sm), ids = s ? smartIds(s) : []; if (ids.length) playList(ids, 0); else toast('Здесь пока нет треков'); };
ACT.smartnew = () => smartEdit(null);
ACT.smartedit = () => { const s = smartDef(view.id); if (s) smartEdit(s); };
ACT.smartdel = async () => {
  const s = smartDef(view.id); if (!s || s.builtin) return;
  if (await choose(`Удалить умный плейлист «${s.name}»? Треки останутся в библиотеке.`, [['y', 'Удалить'], ['', 'Отмена']]) !== 'y') return;
  await lbx.deleteSmart(s.id); L.smart = (L.smart || []).filter(x => x.id !== s.id);
  goView('lib'); toast('Умный плейлист удалён');
};
ACT.smartreset = async () => {
  const s = smartDef(view.id); if (!s || !s.changed) return;
  await lbx.deleteSmart(s.id); L.smart = (L.smart || []).filter(x => x.id !== s.id);
  render(); toast('Условия — как у готового плейлиста');
};
ACT.smartsave = async () => {
  const s = smartDef(view.id); if (!s) return;
  const ids = viewAll(); if (!ids.length) return toast('Здесь пока нет треков');
  const name = await promptText('Название плейлиста', s.name); if (!name) return;
  const p = await lbx.createPlaylist(name, ids); L.playlists.push(p); renderSide();
  toast(`Плейлист «${p.name}» сохранён: ${tracksWord(ids.length)}`);
};

// ── Редактор условий ──
// def — что правим (null — новый). Готовый правится под своим id: правка заменит его условия на всех устройствах
function smartEdit(def) {
  const srcs = SMART.sources(L.tracks);
  const st = def ? { ...SMART.clean(def), id: def.id } : { ...SMART.clean({ name: 'Мой умный плейлист', rules: [SMART.newRule('artist')] }), id: '' };
  // Подсказки для «Исполнитель»: у кого больше треков — выше
  const byArt = new Map();
  for (const id of L.order) { const t = L.tracks[id]; if (!t || !t.artist) continue; for (const p of VER.splitArtists(t.artist)) { const k = p.name.toLowerCase(); const o = byArt.get(k) || { n: 0, name: p.name }; o.n++; byArt.set(k, o); } }
  const arts = [...byArt.values()].sort((a, b) => b.n - a.n).slice(0, 500);
  const opt = (v, n, on) => `<option value="${esc(String(v))}"${on ? ' selected' : ''}>${esc(n)}</option>`;
  const ruleHtml = (r, i) => {
    const F = SMART.FIELDS[r.f];
    let val = '';
    if (F.val === 'text') val = `<input data-r="v" value="${esc(r.v || '')}" maxlength="100" placeholder="${r.f === 'artist' ? 'Имя исполнителя' : 'Слово из названия'}"${r.f === 'artist' ? ' list="smArts"' : ''}>`;
    else if (F.val === 'year') val = `<input data-r="v" type="number" min="1900" max="2100" step="1" value="${esc(r.v || '')}" placeholder="${new Date().getFullYear()}"><span class="sm-unit">год</span>`;
    else if (F.val === 'num') val = `<input data-r="v" type="number" min="0" max="100000" step="1" value="${esc(r.v || 0)}"><span class="sm-unit">раз</span>`;
    else if (F.val === 'min') val = `<input data-r="v" type="number" min="0" max="600" step="1" value="${esc(r.v || '')}" placeholder="3"><span class="sm-unit">мин</span>`;
    else if (F.val === 'days' && r.op !== 'never') {
      const ns = SMART.PERIODS.map(p => p[0]); if (r.v && !ns.includes(r.v)) ns.push(r.v);
      val = `<select data-r="v">${ns.sort((a, b) => a - b).map(n => opt(n, SMART.periodLabel(n, r.op), n === r.v)).join('')}</select>`;
    } else if (F.val === 'source') val = `<select data-r="v">${[...new Set([...(r.v ? [r.v] : []), ...srcs])].map(s => opt(s, s, s === r.v)).join('')}</select>`;
    return `<div class="sm-rule" data-i="${i}"><select data-r="f">${SMART.FIELD_KEYS.map(k => opt(k, SMART.FIELDS[k].name, k === r.f)).join('')}</select>
      <select data-r="op">${F.ops.map(([k, n]) => opt(k, n, k === r.op)).join('')}</select><span class="sm-val">${val}</span>
      <button type="button" class="ib" data-e="rm" title="Убрать условие">${icon('x')}</button></div>`;
  };
  menuStamp = performance.now();
  const m = $('#menu');
  m.onclick = null; m.hidden = false; m.classList.remove('flip'); m.classList.add('pick', 'edit', 'smed');
  Object.assign(m.style, { left: '50%', top: '5vh', transform: 'translateX(-50%)' });
  m.innerHTML = `<form class="ed sm-ed" autocomplete="off">
    <div class="pk-head">${!def ? 'Новый умный плейлист' : def.builtin ? `Условия плейлиста «${esc(def.name)}»` : `Изменить «${esc(def.name)}»`}</div>
    <div class="pk-sub">Треки подбираются сами — список обновляется, когда вы слушаете, лайкаете или добавляете музыку${def && def.builtin ? '. Вернуть готовые условия можно кнопкой «Вернуть как было»' : ''}</div>
    <label class="ed-f">Название<input name="name" value="${esc(st.name)}" maxlength="80" required></label>
    <div class="sm-match">Подходят треки, где <select name="match">${opt('all', 'все условия', st.match === 'all')}${opt('any', 'хотя бы одно из условий', st.match === 'any')}</select></div>
    <div class="sm-rules"></div>
    <button type="button" class="btn sm-add" data-e="add">${icon('plus')}Добавить условие</button>
    <div class="sm-two"><label class="ed-f">Порядок<select name="sort">${SMART.SORTS.map(([k, n]) => opt(k, n, k === st.sort)).join('')}</select></label>
      <label class="ed-f">Сколько треков<select name="limit">${SMART.LIMITS.map(n => opt(n, n ? `не больше ${n}` : 'все подходящие', n === st.limit)).join('')}</select></label></div>
    <div class="sm-count" aria-live="polite"></div>
    <div class="ed-act"><button type="button" class="btn" data-e="cancel">Отмена</button><button class="btn primary">Сохранить</button></div>
    <datalist id="smArts">${arts.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist></form>`;
  const f = m.querySelector('form'), box = m.querySelector('.sm-rules'), cnt = m.querySelector('.sm-count'), add = m.querySelector('[data-e=add]');
  const count = () => {
    const d = SMART.clean(st), n = smartIds(d).length;
    let txt = `Подходит сейчас: ${tracksWord(n)}`;
    if (d.rules.some(r => r.f === 'year')) {
      const all = L.order.filter(id => L.tracks[id]), ny = all.filter(id => SMART.yearOf(L.tracks[id])).length;
      txt += ` · год выхода известен у ${ny} из ${all.length}${ny < all.length ? ' — остальные Linkbox узнаёт в фоне' : ''}`;
    }
    cnt.textContent = txt;
  };
  const paintRules = () => {
    box.innerHTML = st.rules.length ? st.rules.map(ruleHtml).join('') : '<div class="sm-none">Без условий — подходят все треки библиотеки</div>';
    add.disabled = st.rules.length >= SMART.MAX_RULES;
    count();
  };
  paintRules();
  const close = () => { m.classList.remove('pick', 'edit', 'smed'); closeMenuSilently(); };
  menuCancel = () => m.classList.remove('pick', 'edit', 'smed');
  const onVal = e => {
    const el = e.target, row = el.closest('.sm-rule');
    if (row && el.dataset.r === 'v') { const r = st.rules[+row.dataset.i], F = SMART.FIELDS[r.f]; r.v = F.val === 'text' || F.val === 'source' ? el.value : +el.value || 0; return count(); }
    if (el.name === 'name') st.name = el.value;
    else if (el.name === 'match') st.match = el.value;
    else if (el.name === 'sort') st.sort = el.value;
    else if (el.name === 'limit') st.limit = +el.value;
    else return;
    count();
  };
  f.addEventListener('input', onVal);
  f.addEventListener('change', e => {
    const el = e.target, row = el.closest('.sm-rule');
    if (!row || el.dataset.r === 'v') return onVal(e);
    const i = +row.dataset.i;
    if (el.dataset.r === 'f') { const r = SMART.newRule(el.value); if (r.f === 'source') r.v = srcs[0] || ''; st.rules[i] = r; }
    else if (el.dataset.r === 'op') { const r = st.rules[i]; r.op = el.value; if (SMART.FIELDS[r.f].val === 'days' && !(r.v > 0)) r.v = 30; }
    paintRules();
    box.querySelector(`.sm-rule[data-i="${i}"] [data-r="${el.dataset.r}"]`)?.focus();
  });
  f.addEventListener('click', e => {
    const b = e.target.closest('[data-e]'); if (!b) return;
    e.stopPropagation(); // кнопка «убрать» пропадает при перерисовке — общий обработчик решил бы, что нажали мимо окна
    if (b.dataset.e === 'cancel') close();
    else if (b.dataset.e === 'add') {
      // следующее условие — поле, которого ещё нет
      const used = new Set(st.rules.map(r => r.f)), k = ['artist', 'year', 'plays', 'added', 'liked', 'played', 'title', 'source', 'dl', 'dur'].find(x => !used.has(x)) || 'artist';
      const r = SMART.newRule(k); if (r.f === 'source') r.v = srcs[0] || '';
      st.rules.push(r); paintRules(); box.lastElementChild?.querySelector('[data-r="v"]')?.focus();
    } else if (b.dataset.e === 'rm') { st.rules.splice(+b.closest('.sm-rule').dataset.i, 1); paintRules(); }
  });
  f.onsubmit = async e => {
    e.preventDefault();
    try {
      const saved = await lbx.saveSmart({ ...SMART.clean(st), ...(st.id ? { id: st.id } : {}) });
      if (!saved) throw new Error('Не получилось сохранить');
      const i = (L.smart = L.smart || []).findIndex(x => x.id === saved.id);
      if (i >= 0) L.smart[i] = saved; else L.smart.push(saved);
      close(); openSmart(saved.id); toast(def ? 'Условия сохранены' : `Умный плейлист «${saved.name}» готов`);
    } catch (err) { toast(errText(err), 'error'); }
  };
  f.name.focus(); if (!def) f.name.select();
}
