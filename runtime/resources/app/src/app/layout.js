'use strict';
// Раскладка окна (настройка layout; расчёт — src/layout.js): применить к #app и режим «Изменить раскладку» —
// меню, очередь и плеер перетаскиваются за ручку к другому краю (у краёв — подсказка «сюда»), внутренний край тянется:
// шире или уже, у плеера — три высоты. «Готово» (Enter) — сохранить, «Отмена» (Esc) — как было до правки.
// Пока раскладка обычная (null), окно не трогаем: ни классов, ни стилей — всё как раньше.
let LAY = null; // идёт правка: { was, cur, queueHidden, drag }
const LAY_NAMES = { side: 'Меню', queue: 'Очередь', player: 'Плеер' };
const LAY_WHERE = { left: 'слева', right: 'справа', top: 'сверху', bottom: 'снизу' };
function applyLayout() {
  if (!L || !L.settings) return;
  const app = $('#app'), rs = document.documentElement.style;
  const g = LAYOUT.grid(LAY ? LAY.cur : L.settings.layout, layOpts());
  const want = g ? g.cls : [];
  for (const c of [...app.classList]) if ((c === 'lay' || c.startsWith('lay-')) && c !== 'lay-edit' && !want.includes(c)) app.classList.remove(c);
  if (!g) {
    app.style.gridTemplateColumns = app.style.gridTemplateRows = app.style.gridTemplateAreas = '';
    for (const k of ['--side-w', '--queue-w', '--player-h']) rs.removeProperty(k);
  } else {
    app.classList.add(...g.cls);
    app.style.gridTemplateColumns = g.cols; app.style.gridTemplateRows = g.rows; app.style.gridTemplateAreas = g.areas;
    for (const [k, v] of Object.entries(g.vars)) rs.setProperty(k, v);
  }
  if (LAY) requestAnimationFrame(layPaint);
}
function layOpts() {
  const capsule = sideStyleOf(L.settings) === 'capsule';
  return { width: innerWidth, queueOpen: !$('#queue').hidden, mini: !!L.settings.sideMini && !capsule, capsule };
}
// Окно сузили — меню и очередь ужимаются (src/layout.js grid), не чаще кадра
let layRaf = 0;
addEventListener('resize', () => { if (L && L.settings && (L.settings.layout || LAY)) { cancelAnimationFrame(layRaf); layRaf = requestAnimationFrame(applyLayout); } });

// ── «Изменить раскладку» ──
function layoutEdit() {
  if (LAY || !L || !L.settings) return;
  if (!$('#nowView').hidden) closeNow();
  LAY = { was: LAYOUT.clean(L.settings.layout), cur: LAYOUT.clean(L.settings.layout), queueHidden: $('#queue').hidden, drag: null };
  if (LAY.queueHidden) { $('#queue').hidden = false; $('#bQueue').classList.add('on'); renderQueue(); } // очередь — тоже на виду
  const ov = document.createElement('div');
  ov.id = 'layEdit';
  ov.innerHTML = `<div class="le-zones"></div>${['side', 'queue', 'player'].map(k => `<button class="le-grip" data-grip="${k}" title="Перетащите к другому краю окна"><i>⠿</i>${LAY_NAMES[k]}</button>
    <i class="le-size" data-size="${k}" title="${k === 'player' ? 'Потяните — выше или ниже' : 'Потяните — шире или уже'}"></i>`).join('')}
    <div class="le-bar"><b>Раскладка</b><span>Меню, очередь и плеер — тащите за ручку к другому краю, края — шире или уже</span>
      <button class="btn" data-le="reset">Вернуть как было</button><button class="btn" data-le="cancel">Отмена</button><button class="btn primary" data-le="done">Готово</button></div>`;
  document.body.append(ov);
  $('#app').classList.add('lay-edit');
  ov.addEventListener('pointerdown', layDown);
  ov.querySelector('.le-bar').addEventListener('click', e => {
    const b = e.target.closest('[data-le]');
    if (b) ({ reset: layReset, cancel: () => layExit(false), done: () => layExit(true) })[b.dataset.le]();
  });
  document.addEventListener('keydown', layKey, true);
  applyLayout();
}
// Какой край «островка» внутренний (за него тянут): у меню слева — правый, у плеера снизу — верхний и т. д.
function layEdge(k, f) {
  if (k === 'side') return f.side === 'left' ? 'right' : f.side === 'right' ? 'left' : '';
  if (k === 'queue') return f.queue === 'left' ? 'right' : 'left';
  return f.player === 'bottom' ? 'top' : 'bottom';
}
// Ручки — по местам «островков» (после каждой смены раскладки и размера окна)
function layPaint() {
  const ov = $('#layEdit');
  if (!ov || !LAY) return;
  const f = LAYOUT.full(LAY.cur);
  for (const k of ['side', 'queue', 'player']) {
    const el = $('#' + k), r = el.getBoundingClientRect(), vis = !el.hidden && r.width > 0;
    const grip = ov.querySelector(`[data-grip="${k}"]`), size = ov.querySelector(`[data-size="${k}"]`), edge = layEdge(k, f);
    grip.hidden = !vis; size.hidden = !vis || !edge || (k === 'side' && sideStyleOf(L.settings) === 'capsule'); // «Капсула» — своей ширины
    if (!vis) continue;
    if (!(LAY.drag && LAY.drag.grip === grip)) { grip.style.left = `${r.left + r.width / 2}px`; grip.style.top = `${r.top + r.height / 2}px`; }
    if (!edge) continue;
    const row = edge === 'top' || edge === 'bottom';
    size.classList.toggle('row', row);
    Object.assign(size.style, row
      ? { left: `${r.left + 16}px`, width: `${r.width - 32}px`, top: `${(edge === 'top' ? r.top : r.bottom) - 6}px`, height: '12px' }
      : { top: `${r.top + 16}px`, height: `${r.height - 32}px`, left: `${(edge === 'left' ? r.left : r.right) - 6}px`, width: '12px' });
  }
  const m = $('#main').getBoundingClientRect(), bar = ov.querySelector('.le-bar');
  bar.style.left = `${m.left + m.width / 2}px`; bar.style.top = `${m.top + 14}px`; bar.style.maxWidth = `${Math.max(320, m.width - 24)}px`;
}
function layZones(k) {
  const w = innerWidth, h = innerHeight, cur = LAYOUT.full(LAY.cur)[k];
  $('#layEdit .le-zones').innerHTML = LAYOUT.POS[k].map(p => {
    const r = LAYOUT.zoneRect(k, p, w, h);
    return `<div class="le-zone${p === cur ? ' cur' : ''}" data-zone="${p}" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px"><b>${LAY_NAMES[k]} ${LAY_WHERE[p]}</b></div>`;
  }).join('');
}
function layDown(e) {
  const grip = e.target.closest('[data-grip]'), size = e.target.closest('[data-size]');
  if ((!grip && !size) || e.button !== 0 || !LAY) return;
  e.preventDefault();
  const el = grip || size, f = LAYOUT.full(LAY.cur);
  try { el.setPointerCapture(e.pointerId); } catch { } // мышь «держится» за ручку, даже если ушла с неё
  if (grip) {
    LAY.drag = { kind: grip.dataset.grip, grip, x0: e.clientX, y0: e.clientY, zone: '' };
    grip.classList.add('drag'); layZones(LAY.drag.kind);
  } else {
    const k = size.dataset.size, g = LAYOUT.grid(LAY.cur, layOpts()) || { sideW: LAYOUT.DEF.sideW, queueW: LAYOUT.DEF.queueW };
    LAY.drag = { kind: k, size, x0: e.clientX, y0: e.clientY, w0: k === 'side' ? g.sideW : g.queueW, h0: LAYOUT.PLAYER_H[f.playerH], edge: layEdge(k, f) };
    size.classList.add('drag');
  }
  el.addEventListener('pointermove', layMove);
  el.addEventListener('pointerup', layUp);
  el.addEventListener('pointercancel', layUp);
}
function layMove(e) {
  const d = LAY && LAY.drag;
  if (!d) return;
  if (d.grip) {
    d.grip.style.translate = `${e.clientX - d.x0}px ${e.clientY - d.y0}px`;
    const z = LAYOUT.zoneAt(d.kind, e.clientX, e.clientY, innerWidth, innerHeight);
    if (z !== d.zone) { d.zone = z; document.querySelectorAll('#layEdit .le-zone').forEach(x => x.classList.toggle('on', x.dataset.zone === z)); }
    return;
  }
  const dy = e.clientY - d.y0;
  const patch = d.kind === 'player' ? { playerH: LAYOUT.snapPlayer(d.h0 + (d.edge === 'top' ? -dy : dy)) }
    : d.kind === 'side' && (L.settings.sideMini || sideStyleOf(L.settings) === 'capsule') ? {} // свёрнутое меню и «Капсула» — своей ширины
    : { [d.kind + 'W']: LAYOUT.dragWidth(d.kind, d.w0, e.clientX - d.x0, d.edge === 'right') };
  const next = LAYOUT.change(LAY.cur, patch);
  if (JSON.stringify(next) !== JSON.stringify(LAY.cur)) { LAY.cur = next; applyLayout(); }
}
function layUp(e) {
  const d = LAY && LAY.drag, el = e.currentTarget;
  el.removeEventListener('pointermove', layMove); el.removeEventListener('pointerup', layUp); el.removeEventListener('pointercancel', layUp);
  if (!d) return;
  LAY.drag = null;
  (d.grip || d.size).classList.remove('drag');
  if (d.grip) {
    d.grip.style.translate = '';
    $('#layEdit .le-zones').innerHTML = '';
    if (d.zone && e.type === 'pointerup') LAY.cur = LAYOUT.change(LAY.cur, { [d.kind]: d.zone });
  }
  applyLayout();
}
function layKey(e) {
  if (!LAY) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); layExit(false); }
  else if (e.key === 'Enter' && !e.target.closest?.('input, textarea')) { e.preventDefault(); e.stopImmediatePropagation(); layExit(true); }
}
function layReset() { if (LAY) { LAY.cur = null; applyLayout(); } }
async function layExit(save) {
  if (!LAY) return;
  const st = LAY;
  LAY = null;
  $('#layEdit')?.remove();
  $('#app').classList.remove('lay-edit');
  document.removeEventListener('keydown', layKey, true);
  // Очередь на время правки была открыта. Её саму передвинули или изменили ширину и сохранили — оставляем открытой,
  // чтобы было видно, что получилось (и так же после перезапуска); иначе — как было до правки
  const a = LAYOUT.full(st.cur), b = LAYOUT.full(st.was), qMoved = save && (a.queue !== b.queue || a.queueW !== b.queueW);
  if (st.queueHidden && !$('#queue').hidden && !qMoved) { $('#queue').hidden = true; $('#bQueue').classList.remove('on'); }
  if (qMoved && !L.settings.queueOpen) { L.settings.queueOpen = true; lbx.setSettings({ queueOpen: true }).catch(() => { }); }
  if (save) {
    const v = LAYOUT.clean(st.cur);
    L.settings.layout = v; applyLayout();
    await lbx.setSettings({ layout: v }).catch(er => toast(errText(er), 'error'));
    toast(v ? 'Раскладка сохранена' : 'Раскладка — как всегда');
  } else applyLayout();
  if (view.name === 'settings') renderSettings($('#view'));
}
ACT.layedit = () => layoutEdit();
ACT.layreset = async () => {
  if (LAY) return layReset();
  L.settings.layout = null; applyLayout();
  await lbx.setSettings({ layout: null }).catch(er => toast(errText(er), 'error'));
  toast('Раскладка — как всегда');
  if (view.name === 'settings') renderSettings($('#view'));
};
