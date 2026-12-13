'use strict';
// Экран «Одинаковые треки»: одна и та же песня, добавленная по разным ссылкам (lib/dupes.js, main/dupes.js).
// В каждой группе отмечена копия, которая останется (клик по другой — оставить её); «Объединить» — по одной группе или все сразу.
const DUP = { list: null, keep: {} };
let dupCount = null; // сколько лишних копий — для подсказки в «Библиотеке» и в настройках

async function refreshDupCount() {
  try { const l = await lbx.dupes(); dupCount = l.reduce((s, g) => s + g.ids.length - 1, 0); } catch { dupCount = null; }
  return dupCount;
}
function dupHint() { // строчка под заголовком «Библиотеки»
  if (view.name !== 'library') return;
  refreshDupCount().then(n => {
    const sub = $('#view .v-head .sub'); if (!sub || view.name !== 'library' || !n || sub.querySelector('.dup-link')) return;
    sub.insertAdjacentHTML('beforeend', ` · <a class="dup-link" data-a="godupes">${plural(n, 'лишняя копия', 'лишние копии', 'лишних копий')} — объединить</a>`);
  });
}

function dupRow(g, t) {
  const keep = (DUP.keep[g.key] || g.keep) === t.id;
  const src = t.alt && t.altReason ? `${t.source} → YouTube` : t.source;
  const marks = [t.file ? 'скачан' : '', t.liked ? '♥' : '', t.playlists ? `в ${plural(t.playlists, 'плейлисте', 'плейлистах', 'плейлистах')}` : '', t.plays ? plural(t.plays, 'прослушивание', 'прослушивания', 'прослушиваний') : '', t.unavail && !t.alt ? 'недоступен' : ''].filter(Boolean).join(' · ');
  return `<div class="dr${keep ? ' keep' : ''}" data-key="${esc(g.key)}" data-id="${esc(t.id)}" title="${keep ? 'Эта копия останется' : 'Оставить эту копию'}">
    <i class="t-cover" style="background-image:url('${thumb(t.thumb)}')"></i>
    <div class="t-text"><div class="t-title">${esc(t.title)}</div><div class="t-artist">${esc(t.artist || '—')}</div></div>
    <span class="d-src">${esc(src)}${t.duration ? ' · ' + fmt(t.duration) : ''}</span>
    <span class="d-marks">${esc(marks)}</span>
    <span class="d-state">${keep ? `${icon('check')}останется` : 'уберётся'}</span></div>`;
}
async function renderDupes(v, reload = true) {
  if (reload || !DUP.list) {
    v.innerHTML = `<div class="v-head"><div class="grow"><h1>Одинаковые треки</h1><div class="sub">Ищу…</div></div></div>`;
    try { DUP.list = await lbx.dupes(); } catch (e) { DUP.list = []; toast(errText(e), 'error'); }
    if (view.name !== 'dupes') return;
  }
  const list = DUP.list, extra = list.reduce((s, g) => s + g.ids.length - 1, 0);
  dupCount = extra;
  v.innerHTML = `<div class="v-head"><div class="grow"><h1>Одинаковые треки</h1><div class="sub">${list.length ? `${plural(list.length, 'группа', 'группы', 'групп')} · ${plural(extra, 'лишняя копия', 'лишние копии', 'лишних копий')}` : 'Повторов нет'}</div></div></div>
    <div class="broken-note">Одна и та же песня, добавленная по разным ссылкам — например, из плейлиста Spotify и с SoundCloud.
      При объединении остаётся одна копия (отмечена «останется»): к ней переходят лайк, прослушивания и место в плейлистах, а лишние файлы
      из папки Linkbox удаляются. Разные версии — «Speed Up», «slowed», ремиксы, live — сюда не попадают. Нажмите на другую копию, чтобы оставить её.</div>
    ${list.length ? `<div class="v-tools"><button class="btn primary" data-a="dupall">${icon('check')}Объединить все (${list.length})</button></div>` : ''}
    <div class="dg-list">${list.map(g => `<div class="dg" data-key="${esc(g.key)}">${g.tracks.map(t => dupRow(g, t)).join('')}
      <div class="dg-act"><button class="btn" data-a="dupone">Объединить</button><button class="btn" data-a="dupign" title="Больше не предлагать эту группу">Это разные треки</button></div></div>`).join('')
      || '<div class="empty"><h2>Повторов нет</h2>Каждая песня в библиотеке — в одном экземпляре</div>'}</div>`;
}
async function dupMerge(groups) {
  if (!groups.length) return;
  const r = await lbx.dupesMerge(groups.map(g => ({ ids: g.ids, keep: DUP.keep[g.key] || g.keep }))).catch(e => { toast(errText(e), 'error'); return null; });
  if (!r) return;
  // Убранные копии в очереди заменяем оставленными
  Q.ids = Q.ids.map(id => r.map[id] || id); Q.base = Q.base.map(id => r.map[id] || id);
  L = await lbx.getLibrary();
  for (const id of Object.keys(r.map)) { SEL.ids.delete(id); tmp.delete(id); }
  const done = new Set(groups.map(g => g.key));
  DUP.list = DUP.list.filter(g => !done.has(g.key));
  toast(`Объединено: ${plural(r.merged, 'группа', 'группы', 'групп')}, убрано ${plural(r.removed, 'копия', 'копии', 'копий')}${r.deleted ? `, удалено ${plural(r.deleted, 'файл', 'файла', 'файлов')}` : ''}`);
  renderSide(); renderQueue(); saveQueue();
  if (view.name === 'dupes') renderDupes($('#view'), false);
}
document.addEventListener('click', async e => {
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a === 'godupes') { view = { name: 'dupes' }; filter = ''; SEL.ids.clear(); render(); $('#main').scrollTop = 0; return; }
  if (view.name !== 'dupes' || !DUP.list) return;
  const g = DUP.list.find(x => x.key === e.target.closest('.dg')?.dataset.key);
  if (a === 'dupall') {
    if (await choose(`Объединить ${plural(DUP.list.length, 'группу', 'группы', 'групп')}? Останется по одной копии каждого трека.`, [['y', 'Объединить'], ['', 'Отмена']]) === 'y') dupMerge(DUP.list);
    return;
  }
  if (!g) return;
  if (a === 'dupone') return dupMerge([g]);
  if (a === 'dupign') { await lbx.dupesIgnore(g.key); DUP.list = DUP.list.filter(x => x !== g); renderDupes($('#view'), false); toast('Больше не предлагаю эту группу'); return; }
  const row = e.target.closest('.dr');
  if (row && !a) { DUP.keep[g.key] = row.dataset.id; renderDupes($('#view'), false); }
});
