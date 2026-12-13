// Одинаковые треки в библиотеке: одна и та же песня, добавленная по разным ссылкам
// (чаще всего — из плейлиста Spotify и с SoundCloud). Находим их, выбираем, какую копию оставить,
// и переносим в неё лайк, прослушивания и место в плейлистах.
//
// Разные версии одной песни («Speed Up», «slowed», ремикс, live…) — разные треки: у них разные пометки,
// и они не объединяются. Если у двух копий-оригиналов сильно разная длительность — тоже не трогаем.
'use strict';

const low = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
// Буквы и цифры через пробел: «F*CK OFF» → «f ck off»
const words = s => low(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Пометки версии ищем по словам (с пробелами по краям — так работает и для русских слов)
const MARKS = [
  ['speed', / (speed ?up|sped ?up|spedup|speedup|ускорен\S*|спидап) /],
  ['slow', / (slowed|slow version|замедлен\S*) /],
  ['reverb', / (reverb|реверб) /],
  ['nightcore', / nightcore /],
  ['remix', / (remix|rmx|ремикс|flip|bootleg|vip mix|mashup|мэшап|мешап) /],
  ['acoustic', / (acoustic|акустик\S*) /],
  ['live', / (live|лайв) /],
  ['instr', / (instrumental|инструментал|минус|karaoke|караоке) /],
  ['8d', / 8d /],
  ['bass', / bass ?boost\S* /],
  ['extended', / (extended|club mix|radio edit) /],
  ['cover', / (cover|кавер) /],
  ['demo', / (demo|демо|snippet|сниппет) /],
  ['chopped', / (chopped|screwed) /],
];
function marks(title) {
  const s = ` ${words(title)} `;
  return MARKS.filter(([, re]) => re.test(s)).map(([k]) => k).sort();
}

// Название без скобок, «feat.» и «prod.»: «trytofriend (prod. cloudly006)» → «trytofriend»
function normTitle(title) {
  let s = low(title).replace(/[([{【][^)\]}】]*[)\]}】]/g, ' ');
  s = s.replace(/\s(feat|ft|featuring|prod|при уч)\.?\s.*$/, '');
  return words(s).replace(/ /g, '');
}
// Первый исполнитель без скобок и значков: «dabbackwood (tgc - @…)» → «dabbackwood», «Kai Angel, 9mice» → «kaiangel»
function normArtist(artist) {
  const s = low(artist).replace(/[([{【][^)\]}】]*[)\]}】]/g, ' ').replace(/\s*-\s*topic\s*$/, '');
  const first = s.split(/\s*(?:,|&|×|\/|;| x | feat\.? | ft\.? | и )\s*/)[0];
  return words(first).replace(/ /g, '');
}

// Ключ песни; пустой — сравнить не по чему (нет названия или исполнителя)
function dupKey(t) {
  if (!t || t.parent) return ''; // свои версии с эффектами — отдельные треки
  const a = normArtist(t.artist), ti = normTitle(t.title);
  if (!a || !ti) return '';
  return `${a}|${ti}|${marks(t.title).join(',')}`;
}

// Длительности копий-оригиналов слишком разные — возможно, это разные записи (например, полная версия и отрывок)
function durationsConflict(tracks) {
  const d = tracks.filter(t => !t.alt && t.duration > 0).map(t => t.duration);
  if (d.length < 2) return false;
  const hi = Math.max(...d), lo = Math.min(...d);
  return hi - lo > Math.max(20, hi * 0.25);
}

// Какую копию оставить: ту, что играет; скачанную; с настоящим источником (не заменой с YouTube); с лайком
function score(t, hasFile) {
  let v = 0;
  if (!(t.unavail && !t.alt)) v += 100;
  if (hasFile(t)) v += 20;
  if (!t.alt) v += 10;
  if (t.liked) v += 2;
  if (t.thumb) v += 1;
  return v;
}

// → [{ key, ids, keep }], ids — в порядке библиотеки
function findGroups(data, { ignore = [], hasFile = t => !!t.file } = {}) {
  const skip = new Set(ignore), by = new Map();
  for (const id of data.order) {
    const t = data.tracks[id], k = dupKey(t);
    if (!k || skip.has(k)) continue;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(id);
  }
  const out = [];
  for (const [key, ids] of by) {
    if (ids.length < 2) continue;
    const tracks = ids.map(id => data.tracks[id]);
    if (durationsConflict(tracks)) continue;
    const pos = new Map(ids.map((id, i) => [id, i]));
    const keep = [...tracks].sort((a, b) => score(b, hasFile) - score(a, hasFile) || pos.get(a.id) - pos.get(b.id))[0].id;
    out.push({ key, ids, keep });
  }
  return out;
}

// Слить группу в копию keep (меняет data). → { removed: [id], files: [лишние файлы], map: { убранный id → keep } }
function merge(data, ids, keep, { hasFile = t => !!t.file } = {}) {
  const k = data.tracks[keep];
  if (!k || !ids.includes(keep)) throw new Error('Нет копии, которую надо оставить');
  const others = ids.filter(id => id !== keep && data.tracks[id]);
  const res = { removed: [], files: [], map: {} };
  for (const id of others) {
    const o = data.tracks[id];
    k.liked = !!(k.liked || o.liked);
    k.plays = (k.plays || 0) + (o.plays || 0);
    if (k.pd) k.p0 = Math.max(0, k.plays - require('./plays').sum(k.pd)); // счётчики устройств (lib/plays.js): plays = p0 + сумма
    if ((o.lastPlayed || 0) > (k.lastPlayed || 0)) k.lastPlayed = o.lastPlayed;
    if (o.added && (!k.added || o.added < k.added)) k.added = o.added;
    if (!k.thumb && o.thumb) k.thumb = o.thumb;
    if (!k.album && o.album) k.album = o.album;
    if (!k.duration && !k.alt && o.duration && !o.alt) k.duration = o.duration;
    if (!k.shazam && o.shazam) k.shazam = o.shazam;
    // Свой текст песни (вставили или поправили) убранной копии — оставленной, если у неё своего нет или он старше.
    // Раньше он пропадал вместе с копией. Стёртый позже на оставленной (myLyricsDel) не возвращаем — как при синхронизации
    const om = o.myLyrics, km = k.myLyrics;
    if (om && typeof om.text === 'string' && om.text && (om.at || 0) >= (k.myLyricsDel || 0) && (!km || (om.at || 0) > (km.at || 0))) {
      k.myLyrics = { text: om.text, at: om.at || Date.now() }; delete k.myLyricsDel;
    }
    if (o.file) {
      if (!hasFile(k) && hasFile(o)) k.file = o.file; // у оставленной файла нет — забирает этот
      else if (o.file !== k.file) res.files.push(o.file);
    }
    res.removed.push(id); res.map[id] = keep;
  }
  // Место в библиотеке — самое верхнее из копий
  const gone = new Set(res.removed);
  const top = Math.min(...ids.map(id => data.order.indexOf(id)).filter(i => i >= 0));
  const order = data.order.filter(id => !gone.has(id) && id !== keep);
  const before = data.order.slice(0, top).filter(id => !gone.has(id) && id !== keep).length;
  order.splice(before, 0, keep);
  data.order = order;
  // Совмещаем только вхождения разных копий одной группы; намеренные повторы одной записи остаются.
  for (const p of data.playlists) {
    if (p.tracks.some(id => gone.has(id))) {
      const counts = new Map(); let kept = 0;
      p.tracks = p.tracks.flatMap(id => {
        if (id !== keep && !gone.has(id)) return [id];
        const n = (counts.get(id) || 0) + 1; counts.set(id, n);
        if (n <= kept) return [];
        kept = n; return [keep];
      });
      p.mt = Date.now();
    }
  }
  if (!data.removed || typeof data.removed !== 'object') data.removed = {};
  for (const id of res.removed) { delete data.tracks[id]; data.removed[id] = Date.now(); } // и на телефоне (синхронизация)
  k.mt = Date.now();
  return res;
}

module.exports = { dupKey, findGroups, merge, normTitle, normArtist, marks };
