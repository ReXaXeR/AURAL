'use strict';
// Оформление: тема, акцент, шрифт, фон, цвет обложки.
// ── Цвета: те же темы и расчёт, что на телефоне (web/app.js — THEMES, lookColors; tests/unit/look.test.js следит, чтобы совпадали) ──
// Светлая / тёмная / чёрная тема и цвет. Для светлой — свои, более глубокие оттенки (на белом читаются)
const THEMES = [
  { id: 'neon', name: 'Неон', dark: ['#9b5cff', '#5b21b6'], light: ['#7c3aed', '#5b21b6'] },
  { id: 'ocean', name: 'Океан', dark: ['#4d8dff', '#1d4ed8'], light: ['#2563eb', '#1e3a8a'] },
  { id: 'mint', name: 'Мята', dark: ['#3ddc84', '#15803d'], light: ['#16a34a', '#14532d'] },
  { id: 'sun', name: 'Закат', dark: ['#ff8a3d', '#c2410c'], light: ['#ea580c', '#9a3412'] },
  { id: 'rose', name: 'Роза', dark: ['#ff5fa8', '#be185d'], light: ['#db2777', '#831843'] },
  { id: 'ruby', name: 'Рубин', dark: ['#ff4d5e', '#b91c1c'], light: ['#dc2626', '#7f1d1d'] },
  { id: 'mono', name: 'Графит', dark: ['#ececf1', '#55555f'], light: ['#1c1c22', '#3f3f46'] },
];
const MODES = { light: 'Светлая', dark: 'Тёмная', black: 'Чёрная' };
const hexRgb = h => { h = String(h || '').replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); const n = parseInt(h, 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgbHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => { const x = hexRgb(a), y = hexRgb(b); return rgbHex(x.map((v, i) => v + (y[i] - v) * t)); };
const rgba = (h, a) => `rgba(${hexRgb(h).join(', ')}, ${a})`;
const lumOf = h => { const [r, g, b] = hexRgb(h).map(v => v / 255); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const hslHex = (h, s, l) => { const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return rgbHex([f(0), f(8), f(4)].map(v => v * 255)); };
// Оттенок цвета (0–360) — для «Цвета от обложки» и своего цвета
const hueOf = h => { const [r, g, b] = hexRgb(h).map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 0; const x = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return Math.round((x * 60 + 360) % 360); };
// LOOK — как на телефоне: { mode, theme, hue, cover }. На ПК хранится в настройках (lookMode, lookTheme, lookHue, lookCover)
const lookOf = s => ({ mode: MODES[s.lookMode] ? s.lookMode : 'dark', theme: s.lookTheme || 'neon', hue: Number.isFinite(s.lookHue) ? s.lookHue : 265, cover: !!s.lookCover });
function lookColors(o) {
  const light = o.mode === 'light', th = THEMES.find(t => t.id === o.theme);
  const [a, d] = th ? th[light ? 'light' : 'dark'] : light ? [hslHex(o.hue, .72, .45), hslHex(o.hue, .7, .28)] : [hslHex(o.hue, .88, .65), hslHex(o.hue, .7, .32)];
  const v = { '--accent': a, '--accent2': d, '--acc': hexRgb(a).join(', '), '--on-accent': lumOf(a) > .55 ? '#121216' : '#ffffff' };
  if (light) {
    const bg = mixHex('#f6f6f9', a, .035);
    Object.assign(v, { '--bg': bg, '--panel': '#ffffff', '--card': '#ffffff', '--sheet': '#ffffff', '--pbg': mixHex('#0d0c12', a, .06),
      '--text': '#16151c', '--muted': mixHex('#6b6977', a, .1), '--faint': '#a5a3af',
      '--fill': 'rgba(22, 18, 40, .05)', '--fill2': 'rgba(22, 18, 40, .08)', '--hover': 'rgba(22, 18, 40, .06)', '--line': 'rgba(22, 18, 40, .08)', '--stroke': 'rgba(22, 18, 40, .07)',
      '--island': 'rgba(255, 255, 255, .94)', '--topbg': rgba(bg, .88), '--shadow': '0 10px 30px rgba(30, 20, 60, .14)',
      '--ph1': mixHex('#ecebf1', a, .06), '--ph2': mixHex('#dfdee7', a, .06), '--theme-tint': mixHex(bg, a, .11) });
  } else {
    const black = o.mode === 'black', bg = black ? '#000000' : mixHex('#09090d', a, .035), panel = mixHex(black ? '#0e0e12' : '#121219', a, .055);
    Object.assign(v, { '--bg': bg, '--panel': panel, '--card': mixHex(black ? '#141419' : '#191922', a, .07), '--sheet': mixHex(black ? '#111115' : '#16161e', a, .06), '--pbg': bg,
      '--text': '#f2f1f6', '--muted': mixHex('#94929f', a, .1), '--faint': '#5f5d6a',
      '--fill': 'rgba(255, 255, 255, .06)', '--fill2': 'rgba(255, 255, 255, .1)', '--hover': 'rgba(255, 255, 255, .08)', '--line': 'rgba(255, 255, 255, .07)', '--stroke': 'rgba(255, 255, 255, .06)',
      '--island': rgba(panel, .92), '--topbg': rgba(bg, .86), '--shadow': '0 14px 34px rgba(0, 0, 0, .55)',
      '--ph1': mixHex('#25242d', a, .05), '--ph2': black ? '#121216' : '#17161d', '--theme-tint': mixHex(bg, a, black ? .16 : .22) });
  }
  return v;
}
// Только для ПК: подложки поверх картинки фона, мягкая тень карточек, цвет текста-акцента (на белом — темнее)
function pcColors(v, light, black) {
  const a = v['--accent'];
  return { '--panel2': v['--fill'], '--side': light ? 'rgba(255, 255, 255, .55)' : rgba(v['--panel'], black ? .72 : .55),
    '--soft': light ? '0 4px 16px rgba(30, 20, 60, .07)' : 'none', '--acctext': light ? mixHex(a, '#000000', .12) : a,
    '--danger': light ? '#d93636' : '#ff6b6b', '--dl': light ? '#1f9d55' : '#3ddc84' };
}
// «Где акцент» (настройка accentWhere). Везде — как раньше. Только главное — цвет темы (и «Цвет от обложки») остаётся
// у play, полосы прогресса и выбранного пункта меню, а «включённые» значки, точки «включено», ползунки и кнопки
// у текста песни — цветом текста (на тёмном — белые). Монохром — совсем без цвета: оттенки «Графита», play белый
// с тёмным значком, прогресс белый, свечения нет — цвет на экране даёт только обложка.
// Переменные — в style.css (:root): по умолчанию те же цвета, что были, поэтому «Везде» выглядит как раньше
const ACCENT_WHERE = { all: 'Везде', main: 'Только главное', mono: 'Монохром' };
const accentWhereOf = s => (Object.prototype.hasOwnProperty.call(ACCENT_WHERE, s.accentWhere) ? s.accentWhere : 'all');
function accentVars(where, v) {
  const out = { '--icon-on': v['--acctext'], '--icon-acc': v['--accent'], '--play-bg': v['--accent'], '--play-fg': v['--on-accent'],
    '--prog': v['--accent'], '--range': v['--accent'], '--glow': v['--acc'] };
  if (where === 'main' || where === 'mono') Object.assign(out, { '--icon-on': v['--text'], '--icon-acc': v['--text'], '--range': v['--text'] });
  // свечение — цветом фона: на фоне его не видно
  if (where === 'mono') Object.assign(out, { '--play-bg': v['--text'], '--play-fg': v['--bg'], '--prog': v['--text'], '--glow': hexRgb(v['--bg']).join(', ') });
  return out;
}
// Все цвета окна: тема и цвет (как на телефоне), добавки ПК, «Где акцент», подсветка сверху (--tint).
// cover — цвет обложки того, что играет (pickCoverColor), или null
function pcPalette(s, cover) {
  const look = lookOf(s), where = accentWhereOf(s);
  // «Цвет от обложки»: цвет темы берётся из обложки (оттенок), остальное — как у выбранной темы; в монохроме — «Графит»
  const o = where === 'mono' ? { ...look, theme: 'mono' } : look.cover && cover ? { ...look, theme: 'cover', hue: hueOf(cover) } : look;
  const v = { ...lookColors(o) };
  Object.assign(v, pcColors(v, look.mode === 'light', look.mode === 'black'));
  Object.assign(v, accentVars(where, v));
  v['--tint'] = look.cover && cover ? (look.mode === 'light' ? mixHex(v['--bg'], cover, .22) : rgbHex(hexRgb(cover).map(x => x * .4))) : v['--theme-tint'];
  return v;
}
// ── Цвет обложки в подложках и логотипе: с проверкой читаемости (WCAG) ──
// Относительная яркость и контраст по WCAG 2: 21 — чёрное на белом, 4,5 — минимум для обычного текста
const srgbLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const relLum = c => 0.2126 * srgbLin(c[0]) + 0.7152 * srgbLin(c[1]) + 0.0722 * srgbLin(c[2]);
const contrastOf = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// Полупрозрачный цвет c (доля a) поверх непрозрачного base — то, что видно на экране
const overRgb = (c, a, base) => base.map((v, i) => v + (c[i] - v) * a);
// '#rrggbb' или 'rgba(r, g, b, a)' → { c: [r, g, b], a }
const colorOf = s => { const m = String(s).match(/rgba?\(([^)]+)\)/); if (!m) return { c: hexRgb(s), a: 1 }; const p = m[1].split(',').map(Number); return { c: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
function rgbHsl(c) {
  const [r, g, b] = c.map(v => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  return [hueOf(rgbHex(c)), d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
}
// Цвет обложки — не кислотный и не слишком тёмный/светлый: насыщенность ≤ 80 %, яркость 18–72 % (HSL)
function clampCover(hex) {
  const [h, s, l] = rgbHsl(hexRgb(hex));
  return hslHex(h, Math.min(s, .8), Math.min(.72, Math.max(.18, l)));
}
// Подложки «Цвета от обложки» (наведение, выбранное, нажатие): реальный цвет обложки долей 13 / 20 / 26 %. Текст на них
// должен читаться (контраст --text ≥ 4,5:1) — проверяем поверх панели и фона окна с самой заметной серой подложкой (--fill2);
// не выходит — долю уменьшаем (двоичный поиск), а если остаётся совсем мало — не красим вовсе (как раньше). null — окраски нет
const FILL_SHARES = { '--cv-hover': .13, '--cv-sel': .2, '--cv-press': .26 };
function coverFills(cover, v) {
  if (!cover) return null;
  const c = hexRgb(clampCover(cover)), text = hexRgb(v['--text']), f = colorOf(v['--fill2']);
  const bases = [v['--panel'], v['--bg']].map(h => overRgb(f.c, f.a, hexRgb(h)));
  const ok = a => bases.every(b => contrastOf(text, overRgb(c, a, b)) >= 4.5);
  const out = {};
  for (const [k, want] of Object.entries(FILL_SHARES)) {
    let a = want;
    if (!ok(a)) { let lo = 0, hi = want; for (let i = 0; i < 18; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; } a = lo; }
    if (a < .04) return null;
    out[k] = `rgba(${c.join(', ')}, ${Math.floor(a * 1000) / 1000})`;
  }
  return out;
}
// Логотип в цвет обложки — всегда, и без «Цвета от обложки»: те же ограничения цвета, а чтобы знак не тонул в меню,
// яркость сдвигается, пока контраст с панелью не станет ≥ 3:1 (как у значков по WCAG; на тёмном — светлее, на светлом —
// темнее, в пределах 18–72 %). Значок внутри — тёмный или светлый, что контрастнее. Нет цвета — сиреневый, как раньше
const LOGO = { bg: '#c2a4ff', fg: '#16131e' };
function logoColors(cover, v, light) {
  if (!cover) return { ...LOGO };
  const panel = hexRgb(v['--panel']);
  let [h, s, l] = rgbHsl(hexRgb(clampCover(cover)));
  const seen = x => contrastOf(hexRgb(hslHex(h, s, x)), panel) >= 3;
  if (!seen(l)) {
    // ищем ближайшую яркость, на которой знак виден: на тёмном — вверх до 72 %, на светлом — вниз до 18 %
    let near = l, far = light ? .18 : .72;
    if (!seen(far)) l = far;
    else { for (let i = 0; i < 18; i++) { const m = (near + far) / 2; if (seen(m)) far = m; else near = m; } l = far; }
  }
  const bg = hslHex(h, s, l), c = hexRgb(bg);
  return { bg, fg: contrastOf(c, hexRgb(LOGO.fg)) >= contrastOf(c, [255, 255, 255]) ? LOGO.fg : '#ffffff' };
}
let logoNow = '';
function paintLogo(cover, light) {
  const el = document.querySelector('.logo-mark'), c = logoColors(cover, LC, light);
  if (!el || logoNow === c.bg + c.fg) return;
  logoNow = c.bg + c.fg; el.style.backgroundColor = c.bg; el.style.color = c.fg;
  paintAppIcon(cover ? c : null);
}
// Значок окна (заголовок, панель задач, Alt+Tab) — в тех же цветах, что знак в меню: плитка и пять полосок, как
// src/icon.png (tools/make-icons.py). Ничего не играет или игровой режим — обычный значок (main/window.js win:icon)
const ICON_BARS = [[-2, 42], [-1, 116], [0, 170], [1, 116], [2, 42]];
function appIconSvg(bg, fg) {
  const bars = ICON_BARS.map(([i, h]) => `<rect x="${(128 + i * 33.75 - 10).toFixed(2)}" y="${(128 - h / 2).toFixed(2)}" width="20" height="${h}" rx="10" fill="${fg}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" rx="56" fill="${bg}"/>${bars}</svg>`;
}
async function appIconPng(bg, fg) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(appIconSvg(bg, fg));
  await img.decode();
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  cv.getContext('2d').drawImage(img, 0, 0, 256, 256);
  return cv.toDataURL('image/png');
}
let iconNow = '';
function paintAppIcon(c) {
  const key = c ? c.bg + c.fg : '';
  if (key === iconNow) return;
  iconNow = key;
  if (!c) return lbx.setIcon(null);
  appIconPng(c.bg, c.fg).then(png => { if (iconNow === key) lbx.setIcon(png); }).catch(() => { });
}
let coverAccent = null; // цвет обложки того, что играет (pickCoverColor), посветлее — для «Цвета от обложки»
let coverRaw = null;    // он же как есть — для подложек и логотипа
let LC = {};
function applySettings() {
  const s = L.settings, r = document.documentElement, st = r.style, look = lookOf(s), where = accentWhereOf(s);
  const was0 = LC; LC = pcPalette(s, coverAccent);
  // только то, что поменялось: при смене трека (новый цвет обложки) окну меньше пересчитывать
  for (const [k, x] of Object.entries(LC)) if (was0[k] !== x) st.setProperty(k, x);
  r.dataset.theme = look.mode; r.classList.toggle('light', look.mode === 'light');
  r.classList.toggle('accent-main', where === 'main'); r.classList.toggle('accent-mono', where === 'mono');
  // Подложки в цвет обложки — вместе с «Цветом от обложки» (в игровом режиме — нет): style.css :root.cover-fills
  const fills = look.cover && !s.gameMode ? coverFills(coverRaw, LC) : null;
  r.classList.toggle('cover-fills', !!fills);
  for (const k of Object.keys(FILL_SHARES)) if (fills) st.setProperty(k, fills[k]); else st.removeProperty(k);
  paintLogo(s.gameMode ? null : coverRaw, look.mode === 'light'); // логотип — в цвет обложки (в игровом режиме — сиреневый)
  st.setProperty('--fs', (s.fontSize || 14) + 'px');
  st.setProperty('--font', `'${s.font || 'Inter'}', system-ui, sans-serif`);
  st.setProperty('--bg-op', s.bgMode === 'none' || s.gameMode ? 0 : s.bgOpacity);
  // Игровой режим (main/game.js): без анимаций, теней, фона и визуалов — окну почти нечего перерисовывать
  const game = !!s.gameMode, was = document.body.classList.contains('game');
  document.body.classList.toggle('game', game);
  updateBg(); applySide();
  terminalThemes.publish();
  if (game !== was && typeof vizSync === 'function' && !$('#nowView').hidden) vizSync();
  if (game !== was && typeof paintProfile === 'function') paintProfile();
}
lbx.on('game', g => { L.settings.gameMode = g.on; applySettings(); paintProfile(); if (view.name === 'settings') renderSettings($('#view')); });
// Фон окна. «Размытая обложка» — маленькая картинка, размытая один раз (blurCover) и растянутая на окно:
// CSS-фильтр blur на всё окно пересчитывался на каждом кадре и тормозил (особенно на мониторе 144–180 Гц).
// Два слоя (#bg > i): новая картинка проявляется поверх старой за 0,5 с — меняется только прозрачность, это делает
// видеокарта без перерисовки окна. «Размытая обложка» затемнена под свою яркость (blurShade), и она же (--bg-blur) —
// подложка экрана «Сейчас играет»
let bgKey = '', bgImg = '', bgOn = -1, bgT = 0;
function updateBg() {
  const s = L.settings, t = T(Q.ids[Q.idx]);
  if (s.gameMode) { bgKey = ''; return showBg(null); }
  if (s.bgMode === 'image' && s.bgImage) { bgKey = ''; return showBg({ url: `lbx://app/img/?v=${encodeURIComponent(s.bgImage)}` }); }
  if (s.bgMode === 'blur' && t?.thumb) {
    const key = bgKey = t.thumb;
    blurCover(key).then(b => { if (bgKey === key) showBg(b ? { ...b, blur: true } : null); });
    return;
  }
  bgKey = ''; showBg(null);
}
// b: { url, blur, avg, hi, lo } или null — без картинки
function showBg(b) {
  const layers = document.querySelectorAll('#bg > i'), img = b ? `url("${b.url}")` : '';
  const shade = b && b.blur ? rgba(LC['--bg'], blurShade(b, LC, +L.settings.bgOpacity || .35, lookOf(L.settings).mode === 'light')) : 'transparent';
  document.documentElement.style.setProperty('--bg-blur', b && b.blur ? `linear-gradient(${shade}, ${shade}), ${img}` : 'none');
  // та же картинка — только затемнение (сменили тему или «Яркость фона»), без перехода
  if (img === bgImg) { if (layers[bgOn]) layers[bgOn].style.setProperty('--shade', shade); return; }
  bgImg = img;
  if (!b) { layers.forEach(l => l.classList.remove('on')); bgOn = -1; return; }
  const k = bgOn === 0 ? 1 : 0, next = layers[k], prev = layers[bgOn];
  // этот слой ещё виден (листают быстро) — гасим сразу, без перехода
  if (next.classList.contains('on')) { next.style.transition = 'none'; next.classList.remove('on'); void next.offsetWidth; next.style.transition = ''; }
  next.style.setProperty('--img', img); next.style.setProperty('--shade', shade);
  const show = () => {
    if (bgImg !== img) return;
    next.style.zIndex = 2; if (prev && prev !== next) prev.style.zIndex = 1;
    next.classList.add('on'); bgOn = k;
    clearTimeout(bgT); bgT = setTimeout(() => { if (prev && prev !== next && bgOn === k) prev.classList.remove('on'); }, 600);
  };
  // проявляем, когда картинка готова (своя может грузиться) — иначе мелькнул бы пустой слой
  const im = new Image(); im.src = b.url; im.decode().then(show, show);
}
// Яркость размытой картинки (пиксели canvas): средняя светлота (0–1, по L*) и самое светлое и тёмное место (95-й и 5-й
// перцентили по яркости) — для затемнения под обложку
const lstar = Y => (Y > 216 / 24389 ? 116 * Math.cbrt(Y) - 16 : Y * 24389 / 27) / 100;
function blurStats(d) {
  const n = d.length / 4, lum = new Float64Array(n); let sum = 0;
  for (let i = 0; i < n; i++) { lum[i] = relLum([d[4 * i], d[4 * i + 1], d[4 * i + 2]]); sum += lstar(lum[i]); }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => lum[a] - lum[b]);
  const px = q => { const i = order[Math.min(n - 1, Math.floor(q * (n - 1)))]; return [d[4 * i], d[4 * i + 1], d[4 * i + 2]]; };
  return { avg: sum / n, hi: px(.95), lo: px(.05) };
}
// Затемнение «Размытой обложки» — доля цвета фона окна поверх картинки: 45 % у тёмной обложки — 60 % у белой (в светлой
// теме — высветление, тем сильнее, чем темнее обложка). И сильнее, если мелкий текст (--muted) на самом светлом (тёмном)
// месте картинки читался бы хуже 4,5:1 при нынешней «Яркости фона» op — чтобы и на белой обложке текст читался
function blurShade(st, v, op, light) {
  const bg = hexRgb(v['--bg']), muted = hexRgb(v['--muted']), spot = light ? st.lo : st.hi;
  const ok = d => contrastOf(muted, overRgb(spot, op * (1 - d), bg)) >= 4.5;
  let d = .45 + .15 * (light ? 1 - st.avg : st.avg);
  if (!ok(d)) {
    let lo = d, hi = .95;
    if (!ok(hi)) d = hi;
    else { for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; } d = hi; }
  }
  return Math.ceil(d * 1000 - 1e-9) / 1000; // вверх: округление не должно съесть контраст
}
const blurCache = new Map();
function blurCover(url) {
  if (blurCache.has(url)) return blurCache.get(url);
  const p = new Promise(res => {
    const img = new Image();
    img.onload = () => {
      try {
        // 160×100, размытие 5px ≈ 60px на весь экран. Сначала рисуем с запасом по краям, иначе края размытия темнеют
        const W = 160, H = 100, M = 14, a = document.createElement('canvas'), c = document.createElement('canvas');
        a.width = W + 2 * M; a.height = H + 2 * M; c.width = W; c.height = H;
        const k = Math.max(a.width / img.width, a.height / img.height), w = img.width * k, h = img.height * k;
        a.getContext('2d').drawImage(img, (a.width - w) / 2, (a.height - h) / 2, w, h);
        const x = c.getContext('2d', { willReadFrequently: true }); x.filter = 'blur(5px) saturate(1.2)'; x.drawImage(a, -M, -M);
        res({ url: c.toDataURL('image/jpeg', 0.85), ...blurStats(x.getImageData(0, 0, W, H).data) });
      } catch { res(null); }
    };
    img.onerror = () => res(null);
    img.src = thumb(url);
  });
  blurCache.set(url, p);
  if (blurCache.size > 80) blurCache.delete(blurCache.keys().next().value);
  return p;
}
// ── Боковое меню: свернуть до значков (кнопка у названия, клавиша B) ──
const navText = a => [...a.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
// Вид меню (настройка sideStyle, классы #side.side-style-… в style.css): обычный — «островок»; лёгкий — без подложки,
// выбранное — полоской; плитки — разделы квадратами, плейлисты — крупными обложками в два ряда; капсула — узкая
// «таблетка» со значками и круглыми обложками, название — табличкой при наведении. Работает с меню слева, справа и сверху
const SIDE_STYLES = { normal: 'Обычный', light: 'Лёгкий', tiles: 'Плитки', capsule: 'Капсула' };
const sideStyleOf = s => (Object.prototype.hasOwnProperty.call(SIDE_STYLES, s.sideStyle) ? s.sideStyle : 'normal');
function applySide() {
  const style = sideStyleOf(L.settings), capsule = style === 'capsule', side = $('#side');
  const mini = !!L.settings.sideMini && !capsule; // у «Капсулы» сворачивать нечего — она и так узкая
  for (const k of Object.keys(SIDE_STYLES)) side.classList.toggle('side-style-' + k, k === style);
  $('#app').classList.toggle('mini', mini);
  $('#sideTg').title = mini ? 'Развернуть меню (B)' : 'Свернуть меню (B)';
  document.querySelectorAll('#side .side-nav a[data-view]').forEach(a => { a.title = mini ? navText(a) : ''; });
  $('#newPl').title = 'Новый плейлист';
  if (!capsule) { sideTipHide(); side.querySelectorAll('[data-tip]').forEach(a => { a.title = a.dataset.tip; delete a.dataset.tip; }); }
  if (typeof applyLayout === 'function') applyLayout(); // своя раскладка: ширина меню зависит от «свёрнуто» и «Капсулы» (src/app/layout.js)
}
// «Капсула»: название — табличкой сразу при наведении (без анимации). Подсказку системы (title) на это время прячем —
// она вылезла бы через секунду второй табличкой
const sideTip = document.createElement('div');
sideTip.id = 'sideTip'; sideTip.hidden = true; document.body.append(sideTip);
function sideTipHide() { sideTip.hidden = true; }
$('#side').addEventListener('pointerover', e => {
  const side = $('#side');
  if (!side.classList.contains('side-style-capsule')) return;
  const a = e.target.closest('a, button');
  if (!a || !side.contains(a)) return sideTipHide();
  if (a.title) { a.dataset.tip = a.title; a.removeAttribute('title'); }
  const text = a.classList.contains('me-link') ? ($('#meName')?.textContent || 'Профиль') : a.dataset.tip || navText(a);
  if (!text) return sideTipHide();
  // табличка — снаружи «капсулы», напротив пункта
  const r = a.getBoundingClientRect(), c = side.getBoundingClientRect(), app = $('#app');
  sideTip.textContent = text; sideTip.hidden = false;
  const where = app.classList.contains('lay-side-top') ? 'below' : app.classList.contains('lay-side-right') ? 'left' : 'right';
  sideTip.dataset.at = where;
  sideTip.style.left = `${where === 'right' ? c.right + 10 : where === 'left' ? c.left - 10 : r.left + r.width / 2}px`;
  sideTip.style.top = `${where === 'below' ? c.bottom + 8 : r.top + r.height / 2}px`;
});
$('#side').addEventListener('pointerleave', sideTipHide);
function toggleSide() {
  L.settings.sideMini = !L.settings.sideMini;
  lbx.setSettings({ sideMini: L.settings.sideMini });
  applySide(); requestAnimationFrame(markStuck);
}
$('#sideTg').onclick = toggleSide;
// Цвета обложки того, что играет: самый насыщенный из частых цветов — как есть (raw: подложки, логотип) и посветлее
// (accent: кнопки с «Цветом от обложки»). Считаются один раз на обложку (помним 80 последних); null — ярких цветов нет
const coverCache = new Map();
function coverColors(url) {
  if (coverCache.has(url)) return coverCache.get(url);
  const p = new Promise(res => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 32;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 32);
        const d = x.getImageData(0, 0, 32, 32).data; const bins = new Map();
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i], d[i + 1], d[i + 2]]; const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          const sat = mx ? (mx - mn) / mx : 0; if (mx < 60 || sat < .25) continue;
          const k = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5); const o = bins.get(k) || { n: 0, r: 0, g: 0, b: 0, s: 0 };
          o.n++; o.r += r; o.g += g; o.b += b; o.s += sat; bins.set(k, o);
        }
        let best = null; for (const o of bins.values()) { const sc = o.n * (o.s / o.n); if (!best || sc > best.sc) best = { ...o, sc }; }
        if (!best) return res(null);
        const raw = [best.r, best.g, best.b].map(v => v / best.n);
        let [r, g, b] = raw;
        const m = Math.max(r, g, b); if (m < 170) { const k = 170 / m; r *= k; g *= k; b *= k; } // посветлее, чтобы читалось на тёмном
        res({ raw: rgbHex(raw), accent: rgbHex([r, g, b]) });
      } catch { res(null); }
    };
    // не загрузилась (не было сети) — не запоминаем: в следующий раз (другой трек с этой обложкой, сеть вернулась —
    // src/app/core.js setOnline) пробуем снова. Раньше неудача помнилась до конца работы программы
    img.onerror = () => { if (coverCache.get(url) === p) coverCache.delete(url); res(null); };
    img.src = thumb(url);
  });
  coverCache.set(url, p);
  if (coverCache.size > 80) coverCache.delete(coverCache.keys().next().value);
  return p;
}
// Новый трек (или обложка): его цвета — в оформление. Пока считали, переключили трек — ответ старого не нужен
let coverWant = '';
function pickCoverColor(url) {
  coverWant = url || '';
  if (!url) { if (coverAccent || coverRaw) { coverAccent = coverRaw = null; applySettings(); } return; }
  coverColors(url).then(c => {
    if (coverWant !== url) return;
    const acc = c ? c.accent : null, raw = c ? c.raw : null;
    if (acc === coverAccent && raw === coverRaw) return;
    coverAccent = acc; coverRaw = raw; applySettings();
  });
}
