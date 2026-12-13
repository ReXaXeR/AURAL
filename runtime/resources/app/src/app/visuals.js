'use strict';
// Визуалы под музыку на экране «Сейчас играет» (рисует src/viz.js).
// ── Визуалы под музыку (src/viz.js) ──
// Обложка в плеере → экран «Сейчас играет» с визуалами. С текстом песни (T) визуалы — мягкий цветной фон
const VZ = { viz: null, mode: 'viz', palFor: null, scale: 1, idle: 0, fsLeft: 0 };
const VIZ_MODES = ['ring', 'aura', 'waves', 'off'];
const vizMode = () => VIZ_MODES.includes(L?.settings?.vizMode) ? L.settings.vizMode : 'ring';
function vizInit() {
  if (VZ.viz || !window.LbxViz) return VZ.viz;
  const nv = $('#nowView'), cover = $('#nvCover'), prog = $('#nvProg');
  VZ.viz = new LbxViz.Visualizer($('#nvViz'), {
    maxDpr: 1.5,
    paused: () => audio.paused,
    // Центр и размер обложки на холсте: лучи и свечение рисуются вокруг неё
    anchor: () => {
      if (!nv.classList.contains('viz-full')) return null;
      const r = cover.getBoundingClientRect(), c = VZ.viz.rect;
      return r.width && c ? { x: r.left + r.width / 2 - c.left, y: r.top + r.height / 2 - c.top, size: cover.offsetWidth * VZ.scale } : null;
    },
    // Обложка качается в такт басу, «Кольцо» ещё и медленно вращается, как пластинка
    onFrame: v => {
      if (!nv.classList.contains('viz-full')) return;
      VZ.scale = v.mode === 'ring' ? 1 + v.bass * 0.035 + v.glow * 0.012 : v.mode === 'aura' ? 1 + v.bass * 0.05 + v.glow * 0.015 : 1 + v.bass * 0.02;
      cover.style.scale = VZ.scale.toFixed(4);
      cover.style.rotate = v.mode === 'ring' ? v.spin.toFixed(2) + 'deg' : '';
      if (document.fullscreenElement) prog.style.transform = `scaleX(${audio.duration ? (audio.currentTime / audio.duration).toFixed(4) : 0})`;
    },
  });
  VZ.viz.setSource(LbxViz.analyserSource(FX.analyser, { lag: () => FX.lag() }));
  return VZ.viz;
}
// Запустить/остановить визуалы по тому, что сейчас на экране
function vizSync() {
  const nv = $('#nowView'), cover = $('#nvCover'), full = VZ.mode === 'viz', m = vizMode();
  nv.classList.toggle('viz-full', full);
  for (const x of VIZ_MODES) nv.classList.toggle('vz-' + x, x === m);
  $('#vizSeg').querySelectorAll('[data-viz]').forEach(b => b.classList.toggle('on', b.dataset.viz === m));
  const light = getComputedStyle(document.documentElement).colorScheme === 'light'; // на светлом фоне свечение не видно — фон за текстом не рисуем
  const v = vizInit(), run = v && !nv.hidden && m !== 'off' && (full || !light) && !L.settings.gameMode; // игровой режим — без визуалов
  if (run) { v.lite = !full; if (v.mode !== m) v.setMode(m); vizPaletteFor(T(Q.ids[Q.idx])); v.start(); }
  else if (v) v.stop();
  if (!run || !full) { cover.style.scale = ''; cover.style.rotate = ''; VZ.scale = 1; }
  if (full && !nv.hidden) vizWake();
}
// Цвета визуалов — из обложки трека
function vizPaletteFor(t) {
  const v = VZ.viz, key = t?.thumb || ''; if (!v || VZ.palFor === key) return;
  VZ.palFor = key;
  const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#7c8cff';
  const set = img => { if (VZ.palFor === key) v.setPalette(LbxViz.vizPalette(img, acc)); };
  if (!key) return set(null);
  const img = new Image(); img.onload = () => set(img); img.onerror = () => set(null); img.src = thumb(key);
}
// Текущая строка песни под названием (если у текста есть таймкоды)
function nvLine(i) {
  const el = $('#nvLine'), tx = i >= 0 && LY.lines[i] ? LY.lines[i][1] : '';
  if (el.textContent === tx) return;
  el.textContent = tx;
  if (tx && VZ.mode === 'viz' && !$('#nowView').hidden) el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' });
}
function vizFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
  else { if (VZ.mode !== 'viz' || $('#nowView').hidden) openNow('viz'); $('#nowView').requestFullscreen().catch(e => toast('Во весь экран не получилось: ' + e.message, 'error')); }
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) VZ.fsLeft = Date.now(); vizWake(); });
// Мышь не двигается 2,5 с — кнопки и курсор прячутся, остаются картинка и музыка
function vizWake() {
  const nv = $('#nowView'); nv.classList.remove('idle'); clearTimeout(VZ.idle);
  VZ.idle = setTimeout(() => { if (VZ.mode === 'viz' && !nv.querySelector('.nv-vtools:hover')) nv.classList.add('idle'); }, 2500);
}
$('#nowView').addEventListener('mousemove', vizWake);
$('#bLyrics').onclick = () => ($('#nowView').hidden || VZ.mode !== 'lyrics' ? openNow('lyrics') : closeNow());
$('#npCover').onclick = $('#npTitle').onclick = () => openNow('viz');
