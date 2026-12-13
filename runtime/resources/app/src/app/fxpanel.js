'use strict';
// Панель эффектов (сама обработка звука — src/fx.js) и сохранение версии с эффектами.
// ── Эффекты ──
let fxCur = fxFull();
const fxFmt = { speed: v => v.toFixed(2) + '×', reverb: v => Math.round(v * 100) + '%', bass: v => '+' + v + ' дБ', eightDRate: v => (1 / v).toFixed(0) + ' с', crossfade: v => v ? v + ' с' : 'выкл' };
function fxSet(next) {
  fxCur = fxFull(next); FX.apply(fxCur);
  L.settings.fx = fxCur; lbx.setSettings({ fx: fxCur });
  $('#bFx').classList.toggle('on', !fxIsNeutral(fxCur)); renderNow(); renderFx();
}
function renderFx() {
  const p = $('#fxPanel'); if (p.hidden) return;
  p.innerHTML = fxPanelHtml(fxCur, L.settings.fxPresets || []);
  p.querySelectorAll('input[type=range]').forEach(paint);
}
$('#bFx').onclick = () => { const p = $('#fxPanel'); p.hidden = !p.hidden; renderFx(); };
const fxp = $('#fxPanel');
fxp.addEventListener('input', e => {
  const r = e.target; if (r.type !== 'range') return;
  paint(r);
  if (r.dataset.fxr) { const k = r.dataset.fxr; fxCur[k] = +r.value; r.nextElementSibling.textContent = fxFmt[k](+r.value); }
  if (r.dataset.eq) { const v = +r.value; fxCur.eq[+r.dataset.eq] = v; r.previousElementSibling.textContent = (v > 0 ? '+' : '') + v; }
  FX.apply(fxCur);
});
fxp.addEventListener('change', e => {
  const r = e.target;
  if (r.dataset.fxr || r.dataset.eq) fxSet(fxCur);
  else if (r.dataset.fxc) fxSet({ ...fxCur, [r.dataset.fxc]: r.checked });
  else if (r.dataset.fx === 'eqp' && r.value) fxSet({ ...fxCur, eq: [...EQ_PRESETS[r.value]] });
});
fxp.addEventListener('dblclick', e => { // двойной клик по ползунку — вернуть ноль/норму
  const r = e.target; if (r.type !== 'range') return;
  if (r.dataset.eq) { fxCur.eq[+r.dataset.eq] = 0; fxSet(fxCur); }
  else if (r.dataset.fxr) fxSet({ ...fxCur, [r.dataset.fxr]: FX_DEFAULT[r.dataset.fxr] });
});
fxp.addEventListener('click', async e => {
  const keep = { crossfade: fxCur.crossfade, normalize: fxCur.normalize };
  const del = e.target.closest('[data-fxdel]');
  if (del) { L.settings.fxPresets.splice(+del.dataset.fxdel, 1); await lbx.setSettings({ fxPresets: L.settings.fxPresets }); return renderFx(); }
  const pr = e.target.closest('[data-fxp]');
  if (pr) { const k = pr.dataset.fxp, p = k[0] === 'b' ? FX_PRESETS[+k.slice(1)] : L.settings.fxPresets[+k.slice(1)]; return fxSet({ ...p.fx, ...keep }); }
  const a = e.target.closest('[data-fx]')?.dataset.fx;
  if (a === 'close') $('#bFx').click();
  else if (a === 'reset') fxSet(keep);
  else if (a === 'savep') {
    const name = await promptText('Название пресета', fxLabel(fxCur)); if (!name) return;
    const { crossfade, normalize, ...fx } = fxCur;
    L.settings.fxPresets = [...(L.settings.fxPresets || []), { name, fx }];
    await lbx.setSettings({ fxPresets: L.settings.fxPresets }); renderFx(); toast('Пресет сохранён');
  } else if (a === 'render') { const id = Q.ids[Q.idx]; if (!id) return toast('Сначала включите трек'); saveFxVersion(id); }
});
let rendering = null;
lbx.on('render:progress', ({ id, pct }) => {
  if (rendering !== id) return;
  const b = fxp.querySelector('[data-fx=render]'); if (b) { b.disabled = true; b.textContent = pct >= 100 ? 'Готово' : `Сохраняю… ${Math.round(pct)}%`; }
});
async function saveFxVersion(id) {
  if (rendering) return toast('Уже сохраняю другую версию — подождите');
  const t = T(id); if (!t) return;
  const label = fxLabel(fxCur);
  rendering = id; toast(`Сохраняю «${t.title}» (${label})…`); renderFx();
  try {
    const nt = await lbx.renderFx(id, fxCur, label);
    L.tracks[nt.id] = nt; if (!L.order.includes(nt.id)) L.order.unshift(nt.id);
    if (tmp.has(id)) { const p = await lbx.getLibrary(); L.tracks = p.tracks; L.order = p.order; tmp.delete(id); }
    toast(`Сохранено: ${nt.title}`); render();
  } catch (e) { toast(errText(e), 'error'); }
  finally { rendering = null; renderFx(); }
}
