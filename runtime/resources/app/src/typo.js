// Ошибки набора в поиске: не та раскладка («ьфвл1в» → «madk1d», «ghbdtn» → «привет»), транслит и «цифры вместо
// букв» («мадкид» ≈ «madk1d»). Общий файл: в окне (<script>, глобальная TYPO) и в главном процессе (require) — как versions.js.
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.TYPO = api; })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Клавиши в одном и том же месте: QWERTY ↔ ЙЦУКЕН (без Shift; заглавные — так же)
  const EN = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.";
  const RU = 'ёйцукенгшщзхъфывапролджэячсмитьбю';
  const EN_RU = new Map(), RU_EN = new Map();
  for (let i = 0; i < EN.length; i++) {
    EN_RU.set(EN[i], RU[i]); RU_EN.set(RU[i], EN[i]);
    if (EN[i].toUpperCase() !== EN[i]) { EN_RU.set(EN[i].toUpperCase(), RU[i].toUpperCase()); RU_EN.set(RU[i].toUpperCase(), EN[i].toUpperCase()); }
  }
  const CYR = /[а-яё]/i, LAT = /[a-z]/i;
  const count = (s, re) => [...s].filter(c => re.test(c)).length;
  // Набрано не в той раскладке: русских букв больше — переводим в латиницу, иначе — в кириллицу. Цифры, пробелы — как есть
  function swapLayout(s) {
    s = String(s || '');
    const toEn = count(s, CYR) > count(s, LAT), map = toEn ? RU_EN : EN_RU;
    return [...s].map(c => map.get(c) ?? c).join('');
  }
  const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  // Кириллица → латиница («мадкид» → «madkid»)
  const translit = s => [...String(s || '').toLowerCase()].map(c => TR[c] ?? c).join('');
  // «Цифры вместо букв» в никах: madk1d, t3ddy, s0da
  const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', $: 's', '@': 'a' };
  // Ключ для нечёткого сравнения: латиница, без цифр-букв, без знаков; созвучное — одной буквой (y/i, w/v, c/q → k, ph → f, kh → h)
  function fuzzyKey(s) {
    let k = translit(String(s || '').toLowerCase().replace(/ё/g, 'е'));
    k = k.replace(/[0134578$@]/g, c => (/[a-z]/i.test(k) ? LEET[c] ?? c : c)); // цифры — буквы, только если в строке есть буквы
    k = k.replace(/ph/g, 'f').replace(/kh/g, 'h').replace(/ck/g, 'k').replace(/[cq]/g, 'k').replace(/w/g, 'v').replace(/y/g, 'i').replace(/x/g, 'ks');
    return k.replace(/[^a-z0-9]+/g, '').replace(/(.)\1+/g, '$1');
  }
  // Варианты запроса — на случай, если по исходному ничего нет: другая раскладка и транслит.
  // Пробовать ли их, решает тот, кто спрашивает (lib/suggest.js — только когда по исходному пусто)
  function variants(q) {
    q = String(q || '').trim(); if (!q) return [];
    const out = [], add = v => { v = v.trim(); if (v && v.toLowerCase() !== q.toLowerCase() && !out.includes(v)) out.push(v); };
    if (CYR.test(q) || LAT.test(q)) add(swapLayout(q));
    if (CYR.test(q)) add(translit(q));
    return out;
  }
  return { swapLayout, translit, fuzzyKey, variants };
});
