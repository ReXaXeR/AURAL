'use strict';
// «Вышло новое»: свежие альбомы, синглы и EP исполнителей, которых вы любите (каталог Deezer). Раз в сутки, по одному
// исполнителю с паузами. Здесь — кого проверять, что считать новым и сама лента; запросы — через переданный dz
// (lib/deezer.js), расписание — main/releases.js. Проверка — tests/unit/releases.test.js.
// Подписки (настройка follows — кнопка «Подписаться» на странице исполнителя): их проверяем всегда и первыми, а если
// подписки есть — уведомления только об их релизах (как в Spotify); лента — и о них, и о тех, кого вы слушаете.
const V = require('../src/versions');

const DAY = 864e5;
const MAX_ARTISTS = 60;        // сколько исполнителей проверять (самых любимых)
const FRESH_DAYS = 30;         // что вышло за последний месяц — новое
const KEEP_DAYS = 90;          // сколько держать в ленте
const KEEP_ITEMS = 150;
const RECHECK = 20 * 3600e3;   // исполнителя — не чаще раза в ~сутки
const FOLLOW_RECHECK = 8 * 3600e3; // подписку — чаще: новинка приходит в тот же день
const RETRY_ID = 14 * DAY;     // не нашли в каталоге — спросим снова через 2 недели
const MAX_FOLLOWS = 500;       // подписок — не больше

const keyOf = name => V.norm(name);
// Тот же исполнитель в каталоге: имя совпадает, можно без значков над буквами («Fousheé» в библиотеке — «Foushee» в Deezer)
const bare = s => keyOf(s).normalize('NFD').replace(/\p{M}/gu, '');
const sameName = (a, b) => keyOf(a) === keyOf(b) || bare(a) === bare(b);
const dayOf = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0; };

// Подписки из настроек — только правильные: { id (номер в каталоге Deezer), name, pic (https), at }, без повторов
function cleanFollows(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(), out = [];
  for (const f of list) {
    const id = f && Number.isSafeInteger(+f.id) && +f.id > 0 ? +f.id : 0;
    const name = f && typeof f.name === 'string' ? f.name.trim().slice(0, 120) : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, pic: typeof f.pic === 'string' && /^https:\/\/[^\s"'<>()\\]{1,500}$/.test(f.pic) ? f.pic : '', at: Number.isFinite(+f.at) && +f.at > 0 ? +f.at : 0 });
    if (out.length >= MAX_FOLLOWS) break;
  }
  return out;
}

// Кого проверять: подписки — все и первыми; дальше исполнители треков с лайком и часто слушаемых — каждый из
// «A, B feat. C» отдельно. Вес: лайк — 3, прослушивания — до 6; трек без лайка и меньше 5 прослушиваний не в счёт.
// Любимый, на которого подписаны, — один раз (как подписка)
function watchList(data, { max = MAX_ARTISTS, follows = [] } = {}) {
  const by = new Map();
  for (const id of data.order || []) {
    const t = data.tracks[id];
    if (!t || t.parent || !t.artist) continue;
    const w = (t.liked ? 3 : 0) + Math.min(t.plays || 0, 30) / 5;
    if (w < 1) continue;
    V.splitArtists(t.artist).forEach((p, i) => {
      const k = keyOf(p.name);
      if (!k) return;
      const o = by.get(k) || { key: k, name: p.name, w: 0, dz: 0 };
      o.w += w;
      if (i === 0 && t.dzArtist && !o.dz) o.dz = +t.dzArtist || 0; // номер в каталоге — только у главного исполнителя
      by.set(k, o);
    });
  }
  const fl = cleanFollows(follows).map(f => ({ key: keyOf(f.name), name: f.name, w: Infinity, dz: f.id, follow: true }));
  const keys = new Set(fl.map(f => f.key)), ids = new Set(fl.map(f => f.dz));
  return [...fl, ...[...by.values()].filter(a => !keys.has(a.key) && !(a.dz && ids.has(a.dz))).sort((a, b) => b.w - a.w).slice(0, max)];
}

// seen — когда ленту последний раз видели (найденное позже — с отметкой «новое»)
const freshState = () => ({ at: 0, seen: 0, artists: {}, items: [] });
function clean(st) {
  st = st && typeof st === 'object' ? st : {};
  return { at: +st.at || 0, seen: +st.seen || 0, artists: st.artists && typeof st.artists === 'object' ? st.artists : {}, items: Array.isArray(st.items) ? st.items.filter(x => x && x.id) : [] };
}

// Лента: сначала самое свежее; старше 3 месяцев — убираем
function prune(st, now = Date.now()) {
  st.items = st.items.filter(x => now - dayOf(x.date) < KEEP_DAYS * DAY)
    .sort((a, b) => dayOf(b.date) - dayOf(a.date) || (b.found || 0) - (a.found || 0)).slice(0, KEEP_ITEMS);
  return st;
}

// Новое у исполнителя: вышло за последний месяц (не в будущем), такого альбома в ленте ещё нет.
// Сборники и чужие альбомы (где он только гость: главный исполнитель альбома — другой) — пропускаем:
// «Вышло новое» — про его собственные релизы
function newOf(albums, artist, st, now) {
  const have = new Set(st.items.map(x => String(x.id)));
  const today = dayOf(new Date(now).toISOString());
  return albums.filter(al => {
    const d = al && dayOf(al.date);
    const guest = al && al.artistId && artist.dz && +al.artistId !== +artist.dz;
    return al && al.id && d && d <= today && now - d < FRESH_DAYS * DAY && al.type !== 'compile' && !guest && !have.has(String(al.id));
  }).map(al => ({ id: String(al.id), title: al.title, artist: al.artist || artist.name, artistId: artist.dz, type: al.type || 'album', date: al.date, cover: al.cover || '', found: now }));
}

// Проверка: по одному исполнителю, пауза gap между запросами. Кого проверяли меньше суток назад — пропускаем
// (так проверка продолжается после перезапуска). Пять ошибок подряд — стоп до следующего раза. Возвращает новое.
// Первая проверка — «тихая» (quiet): лента наполняется, но это не повод для уведомления; так же — первая проверка
// нового в списке исполнителя (иначе лайк трека или подписка сразу приносили бы уведомление о его релизах за месяц).
// onlyFollows — только подписки (сразу после «Подписаться»: его свежие релизы — в ленту за секунды, а не через часы)
async function check(st, data, { dz, now = () => Date.now(), gap = 2000, online = () => true, max = MAX_ARTISTS, follows = [], onlyFollows = false, save = () => { }, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const first = !st.at, found = [];
  let errors = 0, asked = 0;
  const list = watchList(data, { max, follows });
  for (const a of onlyFollows ? list.filter(x => x.follow) : list) {
    if (!online()) break;
    const t = now(), prev = st.artists[a.key] || {};
    // подписка — его номер в каталоге: тёзку, которого не нашли по имени (dz -1), сутки не ждём; проверяем чаще
    if (prev.at && t - prev.at < (a.follow ? FOLLOW_RECHECK : RECHECK) && (!a.follow || +prev.dz === +a.dz)) continue;
    let id = a.dz || (prev.dz > 0 ? prev.dz : 0);
    try {
      if (!id) {
        if (prev.dz === -1 && t - (prev.at || 0) < RETRY_ID) continue;
        if (asked++) await wait(gap);
        const f = await dz.artistByName(a.name);
        id = f && sameName(f.name, a.name) ? +f.id : -1;
      }
      if (id > 0) {
        if (asked++) await wait(gap);
        const items = newOf(await dz.latestAlbums(id), { ...a, dz: id }, st, t);
        if (first || !prev.at) items.forEach(x => { x.quiet = true; }); // и у только что полюбившегося исполнителя — без уведомления
        st.items.push(...items); found.push(...items);
      }
      st.artists[a.key] = { name: a.name, dz: id, at: t };
      errors = 0;
      save(st);
    } catch (e) {
      if (++errors >= 5) break;
    }
  }
  st.at = now();
  prune(st, now());
  save(st);
  return found;
}

// Что показать в уведомлении: «Вышло новое: Исполнитель» / «Вышло новое: 3 релиза».
// Есть подписки — только об их релизах (остальное — в ленте на главной, без уведомления)
const TYPE = { single: 'сингл', ep: 'EP', album: 'альбом' };
function note(items, { follows = [] } = {}) {
  const ids = new Set(cleanFollows(follows).map(f => f.id));
  const loud = items.filter(x => !x.quiet && (!ids.size || ids.has(+x.artistId)));
  if (!loud.length) return null;
  if (loud.length === 1) { const x = loud[0]; return { title: `Вышло новое: ${x.artist}`, text: `${x.title} · ${TYPE[x.type] || 'альбом'}` }; }
  const n = loud.length, w = n % 10 === 1 && n % 100 !== 11 ? 'релиз' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'релиза' : 'релизов';
  return { title: `Вышло новое: ${n} ${w}`, text: loud.slice(0, 4).map(x => `${x.artist} — ${x.title}`).join(', ') + (n > 4 ? '…' : '') };
}

module.exports = { DAY, MAX_ARTISTS, MAX_FOLLOWS, FRESH_DAYS, KEEP_DAYS, RECHECK, FOLLOW_RECHECK, RETRY_ID, TYPE, cleanFollows, watchList, freshState, clean, prune, newOf, check, note, dayOf };
