// Раскладка окна (настройка layout): где меню, очередь и плеер и какого они размера. null — как всегда: меню слева
// (260 px), очередь справа (320 px), плеер внизу (84 px), — тогда окно не трогаем вовсе. Здесь только расчёт (его
// проверяют тесты): сетка #app, ширины с учётом ширины окна, куда «пристыковать» при перетаскивании, размеры за край.
// Применяет и правит — src/app/layout.js. Общий файл: в окне — глобальная LAYOUT, в главном процессе и тестах — require.
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.LAYOUT = api; })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DEF = Object.freeze({ side: 'left', queue: 'right', player: 'bottom', sideW: 260, queueW: 320, playerH: 'normal' });
  const POS = { side: ['left', 'right', 'top'], queue: ['left', 'right'], player: ['bottom', 'top'] };
  const LIM = { sideW: [200, 360], queueW: [260, 480] };
  const PLAYER_H = { compact: 68, normal: 84, tall: 104 };
  const MINI_W = 88;   // свёрнутое меню (#app.mini)
  const CAPSULE_W = 96; // меню-«Капсула» (68 px) с зазорами 16 и 12
  const EDGE = 12;     // зазор «островка» до края окна
  const MAIN_MIN = 300; // середине — хотя бы столько, пока меню и очередь могут ужаться
  const clamp = (v, [a, b]) => Math.round(Math.min(b, Math.max(a, v)));
  const num = (v, lim, d) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lim) : d);
  // Из настроек (или после правки): всё проверено и в пределах. Как по умолчанию — null («как всегда»)
  function clean(x) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = {
      side: POS.side.includes(x.side) ? x.side : DEF.side,
      queue: POS.queue.includes(x.queue) ? x.queue : DEF.queue,
      player: POS.player.includes(x.player) ? x.player : DEF.player,
      sideW: num(x.sideW, LIM.sideW, DEF.sideW),
      queueW: num(x.queueW, LIM.queueW, DEF.queueW),
      playerH: Object.prototype.hasOwnProperty.call(PLAYER_H, x.playerH) ? x.playerH : DEF.playerH,
    };
    return Object.keys(DEF).every(k => o[k] === DEF[k]) ? null : o;
  }
  const full = x => clean(x) || { ...DEF };
  const change = (x, patch) => clean({ ...full(x), ...patch });
  // Сетка #app для раскладки: столбцы, строки, области, классы и переменные (--side-w, --queue-w, --player-h).
  // width — ширина окна, queueOpen — очередь показана, mini — меню свёрнуто до значков, capsule — меню-«Капсула»
  // (своей ширины, её не меняем). null — раскладка обычная
  function grid(x, { width = 1280, queueOpen = false, mini = false, capsule = false } = {}) {
    const L = clean(x);
    if (!L) return null;
    let s = L.side === 'top' ? 0 : capsule ? CAPSULE_W : mini ? MINI_W : L.sideW, q = queueOpen ? L.queueW : 0;
    // окно узкое — сначала уже очередь, потом меню (не меньше их наименьшей ширины), чтобы середине осталось место
    const room = () => width - (s ? s + EDGE : 0) - (q ? q + EDGE : 0);
    if (q && room() < MAIN_MIN) q = Math.max(LIM.queueW[0], q - (MAIN_MIN - room()));
    if (s && !mini && !capsule && room() < MAIN_MIN) s = Math.max(LIM.sideW[0], s - (MAIN_MIN - room()));
    const cols = [];
    if (L.side === 'left') cols.push(['side', `${s}px`]);
    if (L.queue === 'left') cols.push(['queue', 'auto']);
    cols.push(['main', 'minmax(0, 1fr)']);
    if (L.queue === 'right') cols.push(['queue', 'auto']);
    if (L.side === 'right') cols.push(['side', `${s}px`]);
    const names = cols.map(c => c[0]), line = n => `"${names.map(() => n).join(' ')}"`;
    const rows = [], areas = [];
    if (L.side === 'top') { rows.push('auto'); areas.push(line('side')); }
    if (L.player === 'top') { rows.push('auto'); areas.push(line('player')); }
    rows.push('minmax(0, 1fr)'); areas.push(`"${names.join(' ')}"`);
    if (L.player === 'bottom') { rows.push('auto'); areas.push(line('player')); }
    return {
      layout: L, sideW: s, queueW: q || L.queueW, playerH: PLAYER_H[L.playerH],
      cols: cols.map(c => c[1]).join(' '), rows: rows.join(' '), areas: areas.join(' '),
      cls: ['lay', `lay-side-${L.side}`, `lay-queue-${L.queue}`, `lay-player-${L.player}`, `lay-ph-${L.playerH}`],
      vars: { '--side-w': `${s}px`, '--queue-w': `${q || L.queueW}px`, '--player-h': `${PLAYER_H[L.playerH]}px` },
    };
  }
  // Перетаскивание: к какому краю окна (w × h) ближе точка x, y — из тех, куда можно этот «островок»; далеко от краёв — ''
  const EDGES = { left: (x, y, w) => x / w, right: (x, y, w) => (w - x) / w, top: (x, y, w, h) => y / h, bottom: (x, y, w, h) => (h - y) / h };
  function zoneAt(kind, x, y, w, h) {
    const can = POS[kind] || [];
    if (kind === 'queue') return x < w / 2 ? 'left' : 'right';
    if (kind === 'player') return y < h / 2 ? 'top' : 'bottom';
    let best = '', d = .3;
    for (const p of can) { const v = EDGES[p](x, y, w, h); if (v < d) { d = v; best = p; } }
    return best;
  }
  // Где рисовать подсказку «сюда» для края p (у меню — полосы у краёв; у очереди и плеера — половины окна)
  function zoneRect(kind, p, w, h) {
    const half = kind !== 'side';
    if (p === 'left') return { x: 0, y: 0, w: half ? w / 2 : w * .3, h };
    if (p === 'right') return { x: half ? w / 2 : w * .7, y: 0, w: half ? w / 2 : w * .3, h };
    if (p === 'top') return { x: 0, y: 0, w, h: half ? h / 2 : h * .3 };
    return { x: 0, y: half ? h / 2 : h * .7, w, h: half ? h / 2 : h * .3 };
  }
  // Тянут за внутренний край: новая ширина. edgeRight — край справа от «островка» (меню слева, очередь слева)
  const dragWidth = (kind, start, dx, edgeRight) => clamp(start + (edgeRight ? dx : -dx), LIM[kind === 'side' ? 'sideW' : 'queueW']);
  // Высота плеера — одна из трёх, ближайшая
  const snapPlayer = px => Object.keys(PLAYER_H).reduce((a, k) => (Math.abs(PLAYER_H[k] - px) < Math.abs(PLAYER_H[a] - px) ? k : a), 'normal');
  // Для «Оформления»: как сейчас
  const WHERE = { left: 'слева', right: 'справа', top: 'сверху', bottom: 'снизу' };
  const PH_NAME = { compact: 'низкий', normal: '', tall: 'высокий' };
  function describe(x) {
    const L = clean(x);
    if (!L) return 'Как всегда: меню слева, очередь справа, плеер снизу';
    const parts = [`меню ${WHERE[L.side]}${L.side !== 'top' && L.sideW !== DEF.sideW ? ` (${L.sideW} px)` : ''}`, `очередь ${WHERE[L.queue]}${L.queueW !== DEF.queueW ? ` (${L.queueW} px)` : ''}`,
      `плеер ${WHERE[L.player]}${PH_NAME[L.playerH] ? `, ${PH_NAME[L.playerH]}` : ''}`];
    return 'Своя: ' + parts.join(', ');
  }
  return { DEF, POS, LIM, PLAYER_H, MINI_W, CAPSULE_W, MAIN_MIN, EDGE, clean, full, change, grid, zoneAt, zoneRect, dragWidth, snapPlayer, describe };
});
