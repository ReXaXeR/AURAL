// Версии одной песни: «Timeless», «Timeless (Sped Up)», «Timeless - Slowed + Reverb», «Timeless (Imanbek Remix)» —
// это одна песня, а остальное — её версии. Здесь: понять по названию, что за версия (подпись), и сложить список
// треков в «папки»: главная версия + остальные с подписями. Повторы той же записи (альбом + сингл + сборник) — убрать.
// Общий файл: подключается в окне (<script>, глобальная VER) и в главном процессе (require).
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.VER = api; })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Что за версия — по словам в скобках или после тире. Порядок важен: сначала точные («Radio Edit»), потом общие («Edit»)
  const KINDS = [
    ['Speed Up', /\b(sped|speed|spead)\s*-?\s*up\b|\bspedup\b|ускорен/i],
    ['Nightcore', /\bnightcore\b/i],
    ['Daycore', /\bdaycore\b/i],
    ['Slowed', /\bslow(ed)?\b|замедлен/i],
    ['Reverb', /\breverb\b|реверб/i],
    ['8D', /\b8d\b/i],
    ['Bass Boost', /\bbass\s*-?\s*boost/i],
    ['Remix', /\bremix(ed)?\b|\brmx\b|ремикс|\bbootleg\b|\bflip\b|\brework\b/i],
    ['Mashup', /\bmash-?up\b/i],
    ['Acoustic', /\bacoustic\b|акустик/i],
    ['Live', /\blive\b|\bunplugged\b|концерт|вживую/i],
    ['Instrumental', /\binstrumental\b|минусовк|\bkaraoke\b|караоке|\bминус\b/i],
    ['Acapella', /\ba\s*cap+el+a\b/i],
    ['Radio Edit', /\bradio\s*(edit|version|mix)\b/i],
    ['Extended', /\bextended\b/i],
    ['Club Mix', /\bclub\s*(mix|version|edit)\b/i],
    ['Remaster', /\bremaster/i],
    ['Demo', /\bdemo\b/i],
    ['Cover', /\bcover\b|кавер/i],
    ['Orchestral', /\borchestral\b|\bsymphonic\b/i],
    ['Piano', /\bpiano\s*(version|ver)\b/i],
    ['Edit', /\bedit\b/i],
    ['VIP', /\bvip\b/i],
    ['Mix', /\bmix\b/i],
    ['Version', /\bversion\b|\bver\.|\bversión\b|версия/i],
  ];
  // Скобки, которые не делают трек другой версией: пометки ролика, соавторы, «из фильма»
  const NOISE = /^\s*(official|music\s*video|lyric|lyrics|audio|video|hd|hq|4k|visuali[sz]er|clip|клип|премьера|premiere|explicit|clean|feat\.?|ft\.?|featuring|with\s|prod\.?|produced|from\s|из\s|original\s*(mix|version)?\s*$|оригинал|bonus|album\s*version|single\s*version|текст|lyric\s*video|mv|m\/v|\d{4}\s*$)/i;
  // «sped up» без скобок в самом конце: «Timeless sped up»
  const TAIL = /\s+((?:super\s+)?(?:sped\s*up|speed\s*up|slowed(?:\s*(?:\+|and|&)\s*reverb)?|nightcore|8d(?:\s*audio)?|bass\s*boosted|reverb))\s*$/i;

  const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
  // Первый исполнитель: «A, B & C», «A feat. B», «A x B» → «A»
  const firstArtist = s => String(s || '').split(/\s*(?:,|&|\s[xх×]\s|\sfeat\.?\s|\sft\.?\s|\/|\swith\s)\s*/i)[0].replace(/\s*-\s*Topic$/i, '').trim();

  function kindsOf(s) {
    const out = [];
    for (const [name, re] of KINDS) if (re.test(s)) out.push(name);
    // общее убираем, если есть точное: «Radio Edit» — не ещё и «Edit», «Remix» — не ещё и «Mix»
    const drop = new Set();
    if (out.includes('Radio Edit') || out.includes('Club Mix')) ['Edit', 'Mix', 'Version'].forEach(k => drop.add(k));
    if (out.includes('Remix')) ['Mix', 'Edit', 'Version'].forEach(k => drop.add(k));
    if (out.length > 1) drop.add('Version');
    if (out.includes('Nightcore')) drop.add('Speed Up');
    return out.filter(k => !drop.has(k));
  }
  const EFFECTS = new Set(['Speed Up', 'Nightcore', 'Daycore', 'Slowed', 'Reverb', '8D', 'Bass Boost']);
  const rank = k => KINDS.findIndex(x => x[0] === k) + (EFFECTS.has(k) ? 100 : 0);
  // Кто сделал ремикс: «Imanbek Remix» → «Imanbek»
  const GENERIC_BY = /^(sped|speed|slowed|super|radio|club|extended|original|official|the|a|edm|tiktok|phonk|house|techno|dnb|trap|8d|bass)\b/i;
  function remixer(extras) {
    for (const x of extras) {
      const m = x.match(/^(.+?)\s+(remix|rmx|bootleg|flip|rework|edit)$/i);
      if (m && !GENERIC_BY.test(m[1]) && m[1].length <= 40) return m[1].trim();
    }
    return '';
  }

  // Название → { base: без пометок версии, key: для сравнения, label: подпись версии ('' — обычная) }
  function parse(title) {
    const src = String(title || '');
    let s = src;
    const kinds = [], extras = [];
    const take = (inner, whole) => {
      const k = kindsOf(inner);
      if (k.length) { kinds.push(...k); extras.push(inner.trim()); return ' '; }
      if (NOISE.test(inner)) return ' ';
      return whole; // своё: «Part 2», «Interlude» — это часть названия, другая песня
    };
    s = s.replace(/\s*[([{【]([^)\]}】]*)[)\]}】]/g, (m, inner) => take(inner, m));
    // хвост через тире: «Timeless - Sped Up», «Song – Live at Wembley» (несколько раз: «- Remastered 2011 - Live»)
    for (let i = 0; i < 3; i++) {
      const before = s;
      s = s.replace(/\s+[-–—|]\s+([^-–—|]+)$/, (m, tail) => (take(tail, m) === m ? m : ''));
      if (s === before) break;
    }
    s = s.replace(/\s+(feat\.?|ft\.?|featuring)\s.+$/i, '');
    s = s.replace(TAIL, (m, tail) => { kinds.push(...kindsOf(tail)); extras.push(tail.trim()); return ''; });
    const base = s.replace(/\s+/g, ' ').trim() || src.trim();
    // порядок подписи постоянный (не зависит от того, где в названии стоят пометки): сама запись (Remix, Live…),
    // потом обработка (Speed Up, Slowed…) — чтобы «(Live) [Remastered]» и «(Remastered) - Live» совпадали
    const uniq = [...new Set(kinds)].sort((a, b) => rank(a) - rank(b));
    // «Slowed + Reverb», «Remix · Imanbek»
    let label = uniq.slice(0, 3).join(' + ');
    if (uniq[0] === 'Remix') { const by = remixer(extras); if (by) label = `Remix · ${by}` + (uniq.length > 1 ? ' + ' + uniq.slice(1, 3).join(' + ') : ''); }
    return { base, key: norm(base) || norm(src), label };
  }

  // Песни списка → «папки». opts.sameArtist — все треки одного исполнителя (страница исполнителя): не сравниваем исполнителей.
  // → [{ key, base, main, mainLabel, versions: [{ t, label }], same: [повторы главной] }] в порядке первого появления
  function group(tracks, opts = {}) {
    const byKey = new Map(), out = [];
    for (const t of tracks) {
      if (!t) continue;
      const p = parse(t.title);
      const k = (opts.sameArtist ? '' : norm(firstArtist(t.artist))) + '|' + p.key;
      let g = byKey.get(k);
      if (!g) { g = { key: k, base: p.base, items: [] }; byKey.set(k, g); out.push(g); }
      g.items.push({ t, label: p.label });
    }
    const close = (a, b) => !a.duration || !b.duration || Math.abs(a.duration - b.duration) <= 3;
    return out.map(g => {
      const mi = Math.max(0, g.items.findIndex(x => !x.label));
      const main = g.items[mi];
      const versions = [], same = [];
      g.items.forEach((x, i) => {
        if (i === mi) return;
        // та же запись ещё раз — не версия, а повтор (альбом и сингл, перезалив с той же длительностью)
        if (x.label === main.label && close(x.t, main.t)) return same.push(x.t);
        if (versions.some(v => v.label === (x.label || 'Другая версия') && close(v.t, x.t))) return same.push(x.t);
        versions.push({ t: x.t, label: x.label || 'Другая версия' });
      });
      return { key: g.key, base: g.base, main: main.t, mainLabel: main.label, versions, same };
    });
  }

  // Ключ песни для поиска «уже есть в библиотеке»: исполнитель + название без пометок, версия — отдельно
  // Исполнители трека по одному, со знаками между ними: «Kai Angel, 9mice» → [{ name: 'Kai Angel', sep: ', ' },
  // { name: '9mice', sep: '' }]. pair — «A & B» целиком: это может быть дуэт («Rauf & Faik»), его проверяют по каталогу
  const ART_SEP = /(\s*(?:,|;|\s\/\s|\s[xх×]\s|\s(?:feat|ft)\.?\s|\sfeaturing\s|\swith\s|\s&\s|\sи\s|\sand\s)\s*)/i;
  function splitArtists(s) {
    const bits = String(s || '').replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim().split(ART_SEP);
    const out = [];
    for (let i = 0; i < bits.length; i += 2) {
      const name = bits[i].trim(), sep = bits[i + 1] || '';
      if (!name) { if (out.length) out[out.length - 1].sep += sep; continue; }
      out.push({ name, sep: sep.trim() === ',' ? ', ' : sep ? ` ${sep.trim()} ` : '' });
    }
    if (out.length) out[out.length - 1].sep = '';
    const amp = x => /^\s*(&|и|and)\s*$/i.test(x || '');
    out.forEach((p, i) => {
      if (amp(p.sep) && out[i + 1]) p.pair = `${p.name}${p.sep}${out[i + 1].name}`;
      else if (i && amp(out[i - 1].sep)) p.pair = `${out[i - 1].name}${out[i - 1].sep}${p.name}`;
    });
    return out;
  }
  const songKey = t => norm(firstArtist(t.artist)) + '|' + parse(t.title).key;
  const versionKey = t => songKey(t) + '|' + norm(parse(t.title).label);

  return { parse, group, songKey, versionKey, norm, firstArtist, kindsOf, splitArtists };
});
