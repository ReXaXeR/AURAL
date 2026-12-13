// Умные плейлисты: собираются сами по условиям и обновляются на ходу. Готовые — «Давно не слушал», «Самые частые»,
// «Новое за неделю», «Лайки без скачанных»; свои — из условий: исполнитель, название, год выхода, сколько раз слушали,
// когда добавлен, когда слушали последний раз, лайк, скачан, откуда, длительность.
// Свои хранятся в библиотеке (lib/library.js → data.smart, id «s…») и сводятся с телефоном (lib/sync.js). Готовые можно
// поправить: правка хранится там же под id готового («b-…»), «Вернуть как было» её удаляет.
// Общий файл: окно компьютера и страница телефона (<script>, глобальная SMART), библиотека и тесты (require).
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.SMART = api; })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DAY = 864e5;

  // Поля условий: название, способы сравнения [код, подпись в редакторе], какое значение вводится
  const FIELDS = {
    artist: { name: 'Исполнитель', ops: [['is', 'это'], ['has', 'содержит'], ['not', 'не']], val: 'text' },
    title: { name: 'Название', ops: [['has', 'содержит'], ['not', 'не содержит']], val: 'text' },
    year: { name: 'Год выхода', ops: [['from', 'с'], ['to', 'по'], ['is', 'ровно']], val: 'year' },
    plays: { name: 'Прослушиваний', ops: [['gte', 'не меньше'], ['lte', 'не больше']], val: 'num' },
    added: { name: 'Добавлен', ops: [['within', 'недавно'], ['older', 'давно']], val: 'days' },
    played: { name: 'Слушали', ops: [['within', 'недавно'], ['older', 'давно'], ['never', 'ни разу']], val: 'days' },
    liked: { name: 'Лайк', ops: [['yes', 'есть'], ['no', 'нет']], val: '' },
    dl: { name: 'Скачан', ops: [['yes', 'да'], ['no', 'нет']], val: '' },
    source: { name: 'Откуда', ops: [['is', 'это'], ['not', 'не']], val: 'source' },
    dur: { name: 'Длительность', ops: [['gte', 'от'], ['lte', 'до']], val: 'min' },
  };
  const FIELD_KEYS = Object.keys(FIELDS);
  // Сроки для «добавлен / слушали»: дней → «за …» и «дольше …»
  const PERIODS = [[1, 'день', 'дня'], [3, '3 дня', '3 дней'], [7, 'неделю', 'недели'], [14, '2 недели', '2 недель'], [30, 'месяц', 'месяца'],
    [60, '2 месяца', '2 месяцев'], [90, '3 месяца', '3 месяцев'], [180, 'полгода', 'полугода'], [365, 'год', 'года'], [730, '2 года', '2 лет']];
  const SORTS = [['added', 'Недавно добавленные'], ['plays', 'Чаще слушаю'], ['played', 'Недавно слушал'], ['forgot', 'Давно не слушал'],
    ['year', 'Год выхода: сначала новые'], ['yearOld', 'Год выхода: сначала старые'], ['old', 'Давно добавленные'],
    ['title', 'По названию'], ['artist', 'По исполнителю'], ['random', 'Вперемешку (каждый день по-новому)']];
  const SORT_KEYS = SORTS.map(s => s[0]);
  // Порядок в описании плейлиста
  const SORT_DESC = { plays: 'сверху — самые слушаемые', played: 'сверху — недавно слушал', forgot: 'сверху — давно не слушал', year: 'сверху — самые новые по году',
    yearOld: 'сверху — самые старые по году', old: 'сверху — давно добавленные', title: 'по названию', artist: 'по исполнителю', random: 'вперемешку, каждый день по-новому' };
  const LIMITS = [0, 25, 50, 100, 200, 500];
  const MAX_RULES = 12;

  // Готовые. ic — значок (общий набор значков окна и телефона), empty — что сказать, когда список пуст
  const BUILTIN = [
    { id: 'b-forgot', name: 'Давно не слушал', ic: 'clock', note: 'Что слушали не раз, но не включали больше месяца',
      match: 'all', rules: [{ f: 'plays', op: 'gte', v: 3 }, { f: 'played', op: 'older', v: 30 }], sort: 'plays', limit: 100,
      empty: 'Здесь появятся треки, которые вы слушали не раз, но не включали больше месяца' },
    { id: 'b-top', name: 'Самые частые', ic: 'repeat', note: 'Что вы включаете чаще всего',
      match: 'all', rules: [{ f: 'plays', op: 'gte', v: 2 }], sort: 'plays', limit: 100,
      empty: 'Слушайте музыку — здесь соберутся треки, которые вы включаете чаще всего' },
    { id: 'b-new', name: 'Новое за неделю', ic: 'plus', note: 'Что появилось в библиотеке за 7 дней',
      match: 'all', rules: [{ f: 'added', op: 'within', v: 7 }], sort: 'added', limit: 0,
      empty: 'За последнюю неделю в библиотеку ничего не добавляли' },
    { id: 'b-likednodl', name: 'Лайки без скачанных', ic: 'down', note: 'Любимые треки, которые ещё не скачаны',
      match: 'all', rules: [{ f: 'liked', op: 'yes' }, { f: 'dl', op: 'no' }], sort: 'added', limit: 0,
      empty: 'Все любимые треки уже скачаны' },
  ];
  const isBuiltin = id => BUILTIN.some(b => b.id === id);

  // ── Свойства трека ──
  const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  // «A, B feat. C & D» → [a, b, c, d]
  const artistParts = a => norm(a).split(/\s*[,;&+\/]\s*|\s+(?:feat\.?|ft\.?|featuring|x|х|и|vs\.?|with)\s+/).filter(Boolean);
  const yearOf = t => { const y = parseInt(t && t.year, 10); return y > 1800 && y < 2200 ? y : 0; };
  const addedAt = t => t.libAt || t.added || 0;
  const lastPlayed = t => t.lastPlayed || 0;
  const SOURCES = [[/youtu/i, 'YouTube'], [/soundcloud/i, 'SoundCloud'], [/spotify/i, 'Spotify'], [/tiktok/i, 'TikTok'], [/^vk|вконтакте/i, 'VK'],
    [/bandcamp/i, 'Bandcamp'], [/^(deezer|genius|каталог)$/i, 'Поиск по каталогу'], [/shazam/i, 'Shazam']];
  function sourceOf(t) {
    const s = String(t.source || '');
    for (const [re, name] of SOURCES) if (re.test(s)) return name;
    if (!/^https?:\/\//.test(t.url || '') && !t.search && !t.alt) return 'С диска';
    return s || 'Другое';
  }
  // Какие источники есть в библиотеке (для выбора в редакторе): самые частые — первыми
  function sources(tracks) {
    const n = new Map();
    for (const t of Object.values(tracks || {})) { if (!t) continue; const s = sourceOf(t); n.set(s, (n.get(s) || 0) + 1); }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  }

  // ── Проверка условия ── ctx: { now, isDl(t, id) }
  function test(r, t, id, ctx) {
    const v = r.v, now = ctx.now;
    switch (r.f) {
      case 'artist': {
        const q = norm(v); if (!q) return true;
        const a = norm(t.artist), same = a === q || artistParts(t.artist).includes(q);
        return r.op === 'has' ? a.includes(q) : r.op === 'not' ? !same : same;
      }
      case 'title': { const q = norm(v); if (!q) return true; const s = norm(t.title).includes(q); return r.op === 'not' ? !s : s; }
      case 'year': {
        const n = +v; if (!(n > 0)) return true; // год ещё не ввели — условие не мешает
        const y = yearOf(t); if (!y) return false;
        return r.op === 'from' ? y >= n : r.op === 'to' ? y <= n : y === n;
      }
      case 'plays': { const p = t.plays || 0, n = Math.max(0, +v || 0); return r.op === 'lte' ? p <= n : p >= n; }
      case 'added': {
        const n = +v; if (!(n > 0)) return true;
        const at = addedAt(t), lim = now - n * DAY;
        return r.op === 'older' ? at > 0 && at < lim : at >= lim;
      }
      case 'played': {
        const lp = lastPlayed(t), was = lp > 0 || (t.plays || 0) > 0;
        if (r.op === 'never') return !was;
        const n = +v; if (!(n > 0)) return true;
        const lim = now - n * DAY;
        // слушали раньше, чем стали записывать время (есть счёт, нет даты) — значит, давно
        return r.op === 'older' ? was && lp < lim : lp >= lim;
      }
      case 'liked': return r.op === 'no' ? !t.liked : !!t.liked;
      case 'dl': { const d = !!(ctx.isDl ? ctx.isDl(t, id) : t.file); return r.op === 'no' ? !d : d; }
      case 'source': { if (!v) return true; const s = sourceOf(t) === v; return r.op === 'not' ? !s : s; }
      case 'dur': {
        const n = +v; if (!(n > 0)) return true;
        const d = t.duration || 0; if (!d) return false;
        return r.op === 'lte' ? d <= n * 60 : d >= n * 60;
      }
    }
    return true;
  }

  // Перемешать «на сегодня»: одинаково весь день, завтра — по-другому
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  function sortIds(ids, k, tracks, now) {
    const T = id => tracks[id];
    const cmp = (a, b) => String(a || '').localeCompare(String(b || ''), 'ru', { sensitivity: 'base', numeric: true });
    if (k === 'old') return ids.slice().reverse();
    if (k === 'random') {
      const d = new Date(now), day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      return ids.map(id => [hash(id + '|' + day), id]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    }
    const by = {
      plays: (a, b) => (T(b).plays || 0) - (T(a).plays || 0) || lastPlayed(T(b)) - lastPlayed(T(a)),
      played: (a, b) => lastPlayed(T(b)) - lastPlayed(T(a)),
      forgot: (a, b) => lastPlayed(T(a)) - lastPlayed(T(b)) || (T(b).plays || 0) - (T(a).plays || 0),
      year: (a, b) => (yearOf(T(b)) || -1) - (yearOf(T(a)) || -1),
      yearOld: (a, b) => (yearOf(T(a)) || 1e4) - (yearOf(T(b)) || 1e4),
      title: (a, b) => cmp(T(a).title, T(b).title),
      artist: (a, b) => cmp(T(a).artist, T(b).artist) || cmp(T(a).title, T(b).title),
    }[k];
    return by ? ids.slice().sort(by) : ids; // added — порядок библиотеки: сверху новые
  }

  // Треки умного плейлиста. ctx: { tracks, order, now?, isDl?(t, id) } → id по порядку
  function list(def, ctx) {
    const tracks = ctx.tracks || {}, now = ctx.now || Date.now();
    const c = { ...ctx, now };
    const rules = ((def && def.rules) || []).filter(r => r && FIELDS[r.f]);
    const any = def && def.match === 'any';
    const seen = new Set(), ids = [];
    for (const id of ctx.order || []) {
      const t = tracks[id];
      if (!t || seen.has(id)) continue;
      seen.add(id);
      if (!rules.length || (any ? rules.some(r => test(r, t, id, c)) : rules.every(r => test(r, t, id, c)))) ids.push(id);
    }
    const out = sortIds(ids, def && def.sort, tracks, now);
    const lim = +(def && def.limit) || 0;
    return lim > 0 ? out.slice(0, lim) : out;
  }

  // Привести к порядку то, что пришло из редактора или с другого устройства
  function clean(d) {
    d = d || {};
    const rules = (Array.isArray(d.rules) ? d.rules : []).slice(0, MAX_RULES).map(r => {
      const F = r && FIELDS[r.f];
      if (!F) return null;
      const op = F.ops.some(o => o[0] === r.op) ? r.op : F.ops[0][0];
      const o = { f: r.f, op };
      if (F.val === 'text' || F.val === 'source') o.v = String(r.v == null ? '' : r.v).replace(/\s+/g, ' ').trim().slice(0, 100);
      else if (F.val) o.v = Math.max(0, Math.min(F.val === 'year' ? 2199 : 100000, Math.round(+r.v || 0)));
      return o;
    }).filter(Boolean);
    return { name: String(d.name || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Умный плейлист', match: d.match === 'any' ? 'any' : 'all',
      rules, sort: SORT_KEYS.includes(d.sort) ? d.sort : 'added', limit: LIMITS.includes(+d.limit) ? +d.limit : 0 };
  }

  // Все умные плейлисты: готовые (с поправками, если есть) и свои. saved — data.smart библиотеки
  function all(saved) {
    saved = (Array.isArray(saved) ? saved : []).filter(s => s && typeof s.id === 'string');
    const by = new Map(saved.map(s => [s.id, s]));
    const out = BUILTIN.map(b => (by.has(b.id) ? { ...b, ...clean(by.get(b.id)), id: b.id, empty: '', builtin: true, changed: true } : { ...b, builtin: true }));
    for (const s of saved) if (!isBuiltin(s.id)) out.push({ ...clean(s), id: s.id, ic: 'smart', created: s.created || 0, mt: s.mt || 0 });
    return out;
  }
  const find = (saved, id) => all(saved).find(s => s.id === id) || null;
  // Каким был готовый до поправок
  const original = id => BUILTIN.find(b => b.id === id) || null;

  // ── Подписи ──
  const word = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? b : c; };
  const plural = (n, a, b, c) => `${n} ${word(n, a, b, c)}`;
  // 7 → «неделю» (за …), «недели» (дольше …)
  function periodText(n, gen) {
    const p = PERIODS.find(x => x[0] === n);
    if (p) return gen ? p[2] : p[1];
    return gen ? (n === 1 ? 'дня' : `${n} ${word(n, 'дня', 'дней', 'дней')}`) : plural(n, 'день', 'дня', 'дней');
  }
  function ruleText(r) {
    const v = r.v;
    switch (r.f) {
      case 'artist': return !v ? 'любой исполнитель' : r.op === 'has' ? `в имени исполнителя «${v}»` : r.op === 'not' ? `исполнитель не ${v}` : `исполнитель — ${v}`;
      case 'title': return !v ? 'любое название' : r.op === 'not' ? `в названии нет «${v}»` : `в названии «${v}»`;
      case 'year': return !v ? 'любой год' : r.op === 'from' ? `вышли в ${v} году или позже` : r.op === 'to' ? `вышли в ${v} году или раньше` : `вышли в ${v} году`;
      case 'plays': return r.op === 'lte' ? (+v ? `слушали не больше ${plural(+v, 'раза', 'раз', 'раз')}` : 'ни разу не слушали') : (+v ? `слушали ${plural(+v, 'раз', 'раза', 'раз')} и больше` : 'сколько угодно прослушиваний');
      case 'added': return !(+v > 0) ? 'добавлены когда угодно' : r.op === 'older' ? `добавлены больше ${periodText(+v, true)} назад` : `добавлены за ${periodText(+v)}`;
      case 'played': return r.op === 'never' ? 'ни разу не слушали' : !(+v > 0) ? 'слушали когда угодно' : r.op === 'older' ? `не слушали больше ${periodText(+v, true)}` : `слушали за ${periodText(+v)}`;
      case 'liked': return r.op === 'no' ? 'без лайка' : 'с лайком';
      case 'dl': return r.op === 'no' ? 'не скачаны' : 'скачаны';
      case 'source': return !v ? 'откуда угодно' : r.op === 'not' ? `не из «${v}»` : `из «${v}»`;
      case 'dur': return !(+v > 0) ? 'любой длины' : r.op === 'lte' ? `до ${v} мин` : `от ${v} мин`;
    }
    return '';
  }
  // «Слушали 3 раза и больше · не слушали больше месяца · чаще слушаю сверху · до 100 треков»
  function describe(def) {
    const rules = (def.rules || []).filter(r => FIELDS[r.f]).map(ruleText).filter(Boolean);
    const cond = rules.length ? rules.join(def.match === 'any' ? ' или ' : ' · ') : 'все треки библиотеки';
    const sort = SORT_DESC[def.sort] || '';
    const lim = +def.limit > 0 ? `до ${plural(+def.limit, 'трека', 'треков', 'треков')}` : '';
    const s = [cond, sort, lim].filter(Boolean).join(' · ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  // Срок в редакторе: «за неделю» (недавно) или «больше недели назад» (давно)
  const periodLabel = (n, op) => (op === 'older' ? `больше ${periodText(n, true)} назад` : `за ${periodText(n)}`);
  // Новое условие для редактора
  const newRule = (f = 'artist') => clean({ rules: [{ f, op: FIELDS[f].ops[0][0], v: { year: new Date().getFullYear(), num: 5, days: 30, min: 3 }[FIELDS[f].val] }] }).rules[0];

  return { FIELDS, FIELD_KEYS, PERIODS, SORTS, LIMITS, MAX_RULES, BUILTIN, isBuiltin, list, test, clean, all, find, original, describe, ruleText, newRule, periodLabel,
    sources, sourceOf, yearOf, artistParts, norm };
});
