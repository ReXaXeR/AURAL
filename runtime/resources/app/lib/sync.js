// Одна библиотека на телефоне и компьютере. Сводит компьютер (lib/phone.js → /api/sync): берёт свою библиотеку
// и пришедшую с телефона, сводит, применяет у себя и отдаёт итог телефону — тот применяет его у себя
// (android/js/sync.js). Правила:
//  • трек: правки (название, исполнитель, версия, свой текст песни…) — у кого новее (mt); лайк — у кого новее (lt);
//    прослушивания — сумма по устройствам (lib/plays.js); равные правки — пустое заполняется с другой стороны;
//  • удалённый на одной стороне удаляется и на другой — если с тех пор его там не добавляли и не трогали;
//  • плейлист — целиком у кого новее (mt); одинаково старые (до синхронизации) — объединяются;
//  • умный плейлист (src/smart.js) — целиком у кого новее (mt); удалённые отмечаются в removedPl, как плейлисты;
//  • порядок библиотеки — компьютера; новые с телефона встают по времени добавления.
// Только то, что играет по ссылке: песни только с диска компьютера телефону не нужны — и у компьютера остаются.
//
// Что общее, а что своё у каждого устройства (решено здесь; view — общая часть, apply — своё не трогает):
//  • общее: трек (название, исполнитель, ссылки, обложка по ссылке, замена, свой текст…), лайк и его время (liked, lt),
//    прослушивания (plays, pd, p0, lastPlayed), когда добавлен (libAt), когда правили (mt); плейлист — название, состав
//    и порядок, обложка по ссылке, откуда он (src), created, mt; умные плейлисты; отметки об удалении (removed, removedPl);
//  • своё — наружу не уходит, пришедшим не затирается: скачанный файл и ошибки скачивания (LOCAL_ONLY), обложка и адрес
//    с диска, песни только с диска (не уходят вовсе), свой id плейлиста, pcId и «скачивать для офлайна» (PL_LOCAL),
//    все настройки (громкость, эффекты, оформление, devId, связь с компьютером — settings в обмен не входят), очередь
//    и место в треке (компьютер — localStorage окна, Android — queue.json), скачанное на Android (downloads.json), кэш.
//
// Ниже, после дельты, — прототип для нескольких устройств через общее хранилище (joinF; по умолчанию выключен).
'use strict';
const crypto = require('crypto');
const { isId: validId, str, LOCAL_FIELDS } = require('./util');
const {sharedTrack,trackSharedKey,webLink}=require('./direct-metadata');
const isId=id=>validId(id) && !(id in Object.prototype);
const PL = require('./plays');

const LOCAL_ONLY = LOCAL_FIELDS; // имеет смысл только на этом устройстве (lib/util.js: file, dlError, dlFailAt, dlFails)
const NOT_META = new Set(['liked', 'lt', 'mt', 'plays', 'pd', 'p0', 'lastPlayed', 'libAt']); // сводятся отдельно
const PL_LOCAL = new Set(['id', 'pcId', 'offline']); // exported legacy API
const isWeb = webLink;
const playable = t => !!t && !!(isWeb(t.url) || t.alt || t.search || (t.exactSource && t.needsSource));
const gidOf = p => p.pcId || p.id;
const bornAt = t => (t ? Math.max(t.libAt || t.added || 0, t.mt || 0, t.lt || 0) : 0);
const empty = v => v == null || v === '' || v === 0;

// Что отправить другой стороне
function view(data) {
  const tracks = {}, order = [];
  for (const id of data.order || []) {
    if (!isId(id) || tracks[id]) continue;
    const raw = data.tracks[id], t = sharedTrack(raw);
    if (!playable(t) || t.id !== id) continue;
    // своя обложка с диска наружу не уходит — вместо неё последняя известная по ссылке (apply → thumbWeb)
    if (!t.thumb && raw.thumb && !isWeb(raw.thumb) && isWeb(raw.thumbWeb)) t.thumb = raw.thumbWeb;
    order.push(id); tracks[id] = t;
  }
  const playlists = (data.playlists || []).filter(p=>p && isId(gidOf(p))).map(p => {
    const o=sharedPlaylist(p,gidOf(p));o.tracks=o.tracks.filter(id=>tracks[id]);
    if(o.e)for(const [id,x] of Object.entries(o.e))if(!tracks[id] && x[0]>=0)delete o.e[id];
    return o;
  });
  return {v:1,order,tracks,playlists,smart:sharedSmart(data.smart||[]),removed:stamps(data.removed),removedPl:stamps(data.removedPl)};
}

// Пришедшее с другой стороны — только в проверенном виде (lib/util.js cleanTrack): id без «../» и кавычек, ссылки только
// http(s), без путей к файлам; плейлисты и умные плейлисты — только свои поля. Своё (view) проходит без изменений
const SMART_ID = /^(s[a-z0-9]{4,24}|b-[a-z]{1,20})$/;
const num = v => (Number.isFinite(v) && v >= 0 ? v : 0);
function stamps(m) {
  const out = {};
  if (m && typeof m === 'object') for (const [k, v] of Object.entries(m)) if (isId(k) && Number.isFinite(v)) out[k] = v;
  return out;
}
function clean(v) {
  v = v && typeof v === 'object' ? v : {};
  const tracks = {}, src = v.tracks && typeof v.tracks === 'object' ? v.tracks : {};
  for (const id of Object.keys(src)) { const t = isId(id) && sharedTrack(src[id]); if (t && t.id === id) tracks[id] = t; }
  const order = [...new Set((Array.isArray(v.order) ? v.order : []).filter(id => isId(id) && tracks[id]))];
  const playlists = (Array.isArray(v.playlists) ? v.playlists : []).filter(p => p && typeof p === 'object' && isId(p.gid)).map(p=>sharedPlaylist(p,p.gid));
  return { v: 1, order, tracks, playlists, ...(Array.isArray(v.smart) ? { smart:sharedSmart(v.smart) } : {}), removed: stamps(v.removed), removedPl: stamps(v.removedPl) };
}
function sharedPlaylist(p,gid){
    const o = { gid, name: (typeof p.name==='string' && str(p.name, 120)) || 'Плейлист', tracks: (Array.isArray(p.tracks) ? p.tracks : []).filter(isId) };
    if (Number.isFinite(p.mt)) o.mt = p.mt;
    if (Number.isFinite(p.created)) o.created = p.created;
    if (isWeb(p.cover)) o.cover = str(p.cover, 2000);
    if (isWeb(p.src)) o.src = str(p.src, 2000);
    if (Number.isFinite(p.nt) && p.nt > 0) o.nt = p.nt; // прототип «по полям»: когда переименовали
    const e = entries(p.e); if (e) o.e = e;                // и отметки состава
    return o;
}
function sharedSmart(items){
    const SMART = require('../src/smart');
    return items.filter(x => x && typeof x === 'object' && typeof x.id === 'string' && SMART_ID.test(x.id) && (!x.id.startsWith('b-') || SMART.isBuiltin(x.id)))
      .map(x => ({ id: x.id, ...SMART.clean(x), ...(Number.isFinite(x.created) ? { created: x.created } : {}), ...(Number.isFinite(x.mt) ? { mt: x.mt } : {}) }));
}

// Победила более новая правка (mt), но в ней нет того, что другая сторона уже знает: компьютер дозаполняет
// длительность, год, жанр, исполнителя в фоне (main/meta.js, lib/years.js — иногда без mt), а телефон, ещё не синхронизировавшись,
// в это время узнаёт длительность при игре или пишет свой текст. Раньше его карточка побеждала целиком и стирала
// это у обоих. Теперь пустое у победителя берётся с другой стороны. Исполнителя и альбом человек может стереть
// сам («Изменить», main/edit.js → edited) — их не возвращаем, если победителя правили руками не раньше правки другой стороны.
// Состояния (недоступен, замена, свой текст, ссылки) сюда не входят: их снимают намеренно, и вернуть их было бы ошибкой
const FILL_AUTO = new Set(['title', 'duration', 'year', 'genre', 'genreAt', 'genreRaw', 'genreSrc', 'albumId', 'dzAlbum', 'dz', 'dzArtist',
  'ytId', 'spotify', 'shazam', 'explicit', 'rank', 'thumb', 'cover', 'source', 'added']);
const FILL_EDIT = new Set(['artist', 'album']);
const stamp = v => (Number.isFinite(v) && v > 0 ? v : 0);
function mergeTrack(x, y) {
  const mx = x.mt || 0, my = y.mt || 0;
  const t = my > mx ? { ...y } : { ...x };
  if (mx === my) { const o = my > mx ? x : y; for (const [k, v] of Object.entries(o)) if (!NOT_META.has(k) && empty(t[k]) && !empty(v)) t[k] = v; }
  else {
    const w = my > mx ? y : x, o = my > mx ? x : y;
    const byHand = stamp(w.edited) > 0 && stamp(w.edited) >= (o.mt || 0);
    for (const [k, v] of Object.entries(o)) if ((FILL_AUTO.has(k) || (FILL_EDIT.has(k) && !byHand)) && empty(t[k]) && !empty(v)) t[k] = v;
  }
  const ed = Math.max(stamp(x.edited), stamp(y.edited)); if (ed) t.edited = ed; else delete t.edited; // когда правили руками — не теряется, чья бы карточка ни победила
  const lx = x.lt || 0, ly = y.lt || 0;
  t.liked = ly > lx ? !!y.liked : lx > ly ? !!x.liked : !!(x.liked || y.liked);
  if (Math.max(lx, ly)) t.lt = Math.max(lx, ly); else delete t.lt;
  delete t.pd; delete t.p0;
  Object.assign(t, PL.merge(x, y)); // у каждого устройства свой счётчик (lib/plays.js): 10 + 2 + 3 = 15, а не 13
  const lp = Math.max(x.lastPlayed || 0, y.lastPlayed || 0); if (lp) t.lastPlayed = lp;
  const la = [x.libAt, y.libAt].filter(Boolean); if (la.length) t.libAt = Math.min(...la);
  mergeMyLyrics(t, x, y);
  return t;
}
// Свой текст песни сводится отдельно от карточки: у него своё время (at), удаление оставляет отметку myLyricsDel.
// Побеждает самое позднее событие; просто отсутствие текста ничего не стирает — до 0.6.3 свой текст не ездил между
// устройствами, и карточка без него (с более новым mt) иначе стирала бы текст, написанный на другом устройстве
function mergeMyLyrics(t, x, y) {
  let text = null, del = 0;
  for (const s of [x, y]) {
    const m = s.myLyrics;
    if (m && typeof m.text === 'string' && m.text && Number.isFinite(m.at) && (!text || m.at > text.at)) text = m;
    if (Number.isFinite(s.myLyricsDel) && s.myLyricsDel > del) del = s.myLyricsDel;
  }
  delete t.myLyrics; delete t.myLyricsDel;
  if (text && text.at >= del) t.myLyrics = { text: text.text, at: text.at };
  else if (del) t.myLyricsDel = del;
}
const maxInto = (to, from) => { for (const [k, v] of Object.entries(from || {})) if (!(to[k] >= v)) to[k] = v; return to; };

// a — своя библиотека (компьютер), b — пришедшая; итог — одинаковый для обеих сторон
// Equal timestamps: keep the first sequence intact and append only excess occurrences.
function unionPositions(first, second) {
  const counts = new Map(), out = first.slice();
  for (const id of first) counts.set(id, (counts.get(id) || 0) + 1);
  for (const id of second) { const n = counts.get(id) || 0; if (n) counts.set(id, n - 1); else out.push(id); }
  return out;
}
function merge(a, b) {
  b = clean(b);
  const removed = maxInto({ ...a.removed }, b.removed), removedPl = maxInto({ ...a.removedPl }, b.removedPl);
  const tracks = {};
  for (const id of new Set([...Object.keys(a.tracks), ...Object.keys(b.tracks)])) {
    const x = a.tracks[id], y = b.tracks[id], dead = removed[id] || 0;
    if (dead && Math.max(bornAt(x), bornAt(y)) <= dead) continue; // удалили — и с тех пор не добавляли заново
    tracks[id] = x && y ? mergeTrack(x, y) : { ...(x || y) };
    delete removed[id];
  }
  // Порядок: как у a; новые с b — по времени добавления (свежие — выше)
  const at = id => tracks[id].libAt || tracks[id].added || 0;
  const order = [], seen = new Set();
  for (const id of a.order || []) if (tracks[id] && !seen.has(id)) { order.push(id); seen.add(id); }
  for (const id of b.order || []) {
    if (!tracks[id] || seen.has(id)) continue;
    const t0 = at(id); let i = t0 ? order.findIndex(x => at(x) < t0) : -1;
    if (i < 0) i = order.length;
    order.splice(i, 0, id); seen.add(id);
  }
  for (const id of Object.keys(tracks)) if (!seen.has(id)) order.push(id);
  // Плейлисты
  const by = new Map();
  for (const p of a.playlists || []) by.set(p.gid, { x: p });
  for (const p of b.playlists || []) { const e = by.get(p.gid) || {}; e.y = p; by.set(p.gid, e); }
  const playlists = [];
  const plBorn = p => (p ? Math.max(p.mt || 0, p.created || 0) : 0);
  for (const [gid, { x, y }] of by) {
    const dead = removedPl[gid] || 0;
    if (dead && Math.max(plBorn(x), plBorn(y)) <= dead) continue;
    delete removedPl[gid];
    let p;
    if (x && y) {
      const mx = x.mt || 0, my = y.mt || 0;
      p = my > mx ? { ...y } : mx > my ? { ...x } : { ...x, tracks: unionPositions(x.tracks, y.tracks), cover: x.cover || y.cover };
      if (!p.cover) delete p.cover;
    } else p = { ...(x || y) };
    p.tracks = p.tracks.filter(id => tracks[id]);
    playlists.push(p);
  }
  // Умные плейлисты. Старая версия Linkbox на другой стороне о них не знает (smart нет) — свои просто остаются
  let smart;
  if (a.smart || b.smart) {
    const bs = new Map();
    for (const x of a.smart || []) bs.set(x.id, { x });
    for (const y of b.smart || []) { const e = bs.get(y.id) || {}; e.y = y; bs.set(y.id, e); }
    smart = [];
    for (const [id, { x, y }] of bs) {
      const dead = removedPl[id] || 0;
      if (dead && Math.max(plBorn(x), plBorn(y)) <= dead) continue;
      delete removedPl[id];
      smart.push(x && y ? ((y.mt || 0) > (x.mt || 0) ? { ...y } : { ...x }) : { ...(x || y) });
    }
  }
  // Старые отметки об удалении больше не нужны
  const old = Date.now() - 180 * 864e5;
  for (const m of [removed, removedPl]) for (const k of Object.keys(m)) if (m[k] < old) delete m[k];
  return { v: 1, order, tracks, playlists, ...(smart ? { smart } : {}), removed, removedPl };
}

// Вставить свои, не отправлявшиеся, элементы (песни только с диска) обратно — примерно на прежние места
function keepLocal(list, old, isLocal) {
  const out = list.slice();
  old.forEach((id, i) => { if (isLocal(id)) out.splice(Math.min(i, out.length), 0, id); });
  return out;
}

// Применить итог к своей библиотеке (lib — lib/library.js). → { added, removed, changed, playlists }
function apply(lib, m) {
  m = clean(m); // на телефоне это итог с компьютера, на компьютере — уже сведённое: проверяем и то и другое
  const d = lib.data, res = { added: 0, removed: 0, changed: 0, playlists: 0 };
  const isLocal = id => !!d.tracks[id] && !playable(sharedTrack(d.tracks[id]));
  const notSent = id => !!d.tracks[id] && !m.tracks[id]; // песни только с диска или добавленные, пока шла синхронизация
  // Две копии одной песни свели в одну (прототип, lib/sync-preview.js — «оставить эту»; was — id убранных): скачанный
  // здесь файл убранной копии переходит оставленной, если у той здесь файла нет, — уже скачанное не качается заново
  const heir = {}, inherit = {};
  for (const id of m.order) { const w = m.tracks[id].was; if (Array.isArray(w)) for (const x of w) if (isId(x) && x !== id) heir[x] = id; }
  for (const id of Object.keys(m.removed || {})) {
    if (!d.tracks[id] || m.tracks[id] || isLocal(id)) continue;
    if (heir[id] && d.tracks[id].file) inherit[heir[id]] = { file: d.tracks[id].file };
    delete d.tracks[id]; res.removed++;
  }
  for (const id of m.order) {
    const t = m.tracks[id], cur = d.tracks[id];
    if (!cur) { d.tracks[id] = { liked: false, plays: 0, file: '', ...t, ...(inherit[id] || {}) }; res.added++; continue; }
    const keep = {};
    for (const [k,v] of Object.entries(cur)) if (!trackSharedKey(k)) Object.defineProperty(keep,k,{value:v,enumerable:true});
    if (!cur.file && inherit[id]) Object.assign(keep, inherit[id]);
    // Своя обложка с диска (file:, «Изменить») наружу не уходит, и другая сторона присылает свою обложку по ссылке.
    // Раньше ею затиралась выбранная вручную; теперь своя держится, пока трек не правили руками позже где-то ещё (edited).
    // Присланная по ссылке запоминается рядом (thumbWeb, только здесь) — её и видит другая сторона (view): без этого
    // отпечаток своей библиотеки (hash) не совпадал бы с итогом, и телефон синхронизировался бы каждую минуту
    let thumbWeb = '';
    if (cur.thumb && !isWeb(cur.thumb)) {
      if (!t.thumb) keep.thumb = cur.thumb;
      else if (/^file:/i.test(cur.thumb) && stamp(t.edited) <= stamp(cur.edited)) { keep.thumb = cur.thumb; thumbWeb = t.thumb; }
    }
    if (cur.url && !isWeb(cur.url) && !t.url) keep.url = cur.url;
    const next = { ...t, ...keep };
    if (thumbWeb) next.thumbWeb = thumbWeb; // keep собран из неизменяемых свойств — пишем уже в next
    // Отметка «правили руками» до 0.6.5 была только своей: итог от старого Linkbox приходит без неё — свою не теряем
    if (stamp(cur.edited) > stamp(next.edited)) next.edited = cur.edited;
    // Прослушивания — не меньше, чем уже есть здесь (lib/plays.js; с новым Linkbox на той стороне итог и так их включает):
    // Linkbox до 0.5.9 сводил счётчики устройств как обычные поля и мог вернуть устаревшие — свои не уменьшаем,
    // иначе потом, встретив устройство, видевшее верные, прослушивания посчитались бы дважды
    delete next.pd; delete next.p0; Object.assign(next, PL.merge(cur, t));
    const keys = new Set([...Object.keys(cur), ...Object.keys(next)]);
    if ([...keys].some(k => JSON.stringify(cur[k]) !== JSON.stringify(next[k]))) {
      for (const k of Object.keys(cur)) if (!(k in next)) delete cur[k];
      Object.assign(cur, next); res.changed++;
    }
  }
  const order = keepLocal(m.order, d.order, notSent).filter(id => d.tracks[id]);
  if (order.join() !== d.order.join()) { d.order = order; res.changed++; }
  // Плейлисты
  const plOut = [];
  const gone = new Set(Object.keys(m.removedPl || {}));
  const mine = new Map(d.playlists.map(p => [gidOf(p), p]));
  for (const p of m.playlists) {
    const cur = mine.get(p.gid);
    const ids = keepLocal(p.tracks, cur ? cur.tracks : [], notSent);
    const next = { name: p.name, tracks: ids, created: p.created || (cur && cur.created) || Date.now() };
    for (const k of ['cover', 'src', 'mt', 'nt']) if (p[k] != null) next[k] = p[k];
    // Прототип «по полям»: отметки состава — как пришли; свои треки, которые не отправлялись (только с диска), — со своими.
    // Пришло без отметок (с той стороны Linkbox без них) — свои убираем: они больше не про этот состав
    if (p.e) { next.e = { ...p.e }; if (cur && cur.e) for (const id of ids) if (notSent(id) && cur.e[id]) next.e[id] = cur.e[id]; }
    if (!cur) { plOut.push({ id: p.gid, ...next }); res.playlists++; continue; }
    if (['name', 'tracks', 'cover', 'src', 'mt', 'nt', 'e'].some(k => JSON.stringify(cur[k] ?? null) !== JSON.stringify(next[k] ?? null))) {
      Object.assign(cur, next);
      for (const k of ['nt', 'e']) if (!(k in next)) delete cur[k];
      res.playlists++;
    }
    mine.delete(p.gid);
    plOut.push(cur);
  }
  // Не пришедшие: удалённые на другой стороне — убираем, остальные (только свои) оставляем
  for (const [gid, p] of mine) { if (gone.has(gid)) res.playlists++; else plOut.push(p); }
  // Свои — в своём порядке, новые — в конце
  const pos = new Map(d.playlists.map((p, i) => [p, i]));
  plOut.sort((p, q) => (pos.has(p) ? pos.get(p) : 1e9) - (pos.has(q) ? pos.get(q) : 1e9));
  d.playlists = plOut;
  // Умные плейлисты: пришедшие — как пришли; своих, которых там нет, не трогаем, если их не удалили на другой стороне
  if (Array.isArray(m.smart)) {
    const had = new Map((d.smart || []).map(x => [x.id, x])), out = [];
    for (const x of m.smart) {
      const cur = had.get(x.id);
      if (!cur || JSON.stringify(cur) !== JSON.stringify(x)) res.playlists++;
      // Only public keys came over the wire. Retain any local-only extension alongside them.
      const next={...cur,...x};out.push(next); had.delete(x.id);
    }
    for (const [id, x] of had) { if (gone.has(id)) res.playlists++; else out.push(x); }
    d.smart = out;
  }
  d.removed = { ...m.removed }; d.removedPl = { ...m.removedPl };
  lib.save();
  return res;
}

// Отпечаток: одинаковый — сводить нечего (телефон спрашивает раз в минуту)
function hash(v) {
  const h = crypto.createHash('sha1');
  h.update(v.order.join(','));
  // Плюс само содержимое карточки: компьютер дозаполняет исполнителя, длительность и обложку БЕЗ изменения mt,
  // и телефон об этом иначе не узнал бы (отпечаток не менялся — синхронизация не запускалась)
  for (const id of v.order) {
    const t = v.tracks[id];
    h.update(`|${id}:${t.mt || 0}:${t.lt || 0}:${t.liked ? 1 : 0}:${t.lastPlayed || 0}:${t.title || ''}:${t.artist || ''}:${t.album || ''}:${Math.round(t.duration || 0)}:${t.year || ''}:${t.thumb ? 1 : 0}`);
  }
  h.update(JSON.stringify(v.playlists.map(p => [p.gid, p.mt || 0, p.name, p.tracks])));
  h.update(JSON.stringify([Object.keys(v.removed).sort(), Object.keys(v.removedPl).sort()]));
  if (v.smart && v.smart.length) h.update(JSON.stringify(v.smart.map(x => [x.id, x.mt || 0])));
  return h.digest('hex');
}

// ── Дельта-синхронизация (0.5.9) ──
// Раньше при каждом лайке и прослушивании библиотека целиком (~300 КБ на 450 треков) ездила с телефона на компьютер
// и обратно. Теперь после каждой синхронизации обе стороны помнят «базу» — итог, о котором договорились: компьютер —
// сам итог (в памяти, последние два на каждый телефон), телефон — отпечатки своих треков после применения. Дальше телефон
// шлёт только треки, изменённые с базы (и порядок — если менялся), компьютер отвечает тоже только изменёнными; плейлисты,
// умные плейлисты и отметки об удалении — целиком, они маленькие. Итог сверяется по отпечатку всего содержимого
// (fullHash): не сошлось, база потерялась (перезапуск компьютера) или компьютер старый — обычная полная синхронизация.
const canon = v => (Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
    : JSON.stringify(v === undefined ? null : v));
const blank = v => v == null || v === false || v === 0 || v === '';
// Быстрый отпечаток строки — cyrb53 (53 бита), два прохода с разными «зёрнами» (~106 бит: случайное совпадение
// на практике невозможно). Не sha1: на телефоне sha1 считается на JS, и на 5000 треках синхронизация стояла бы секундами
function h53(str, seed) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507); h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507); h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
// Отпечаток трека: всё содержимое, кроме своего у каждого устройства и пустых полей («plays: 0» и «нет plays» — одно и то же)
// (строка собирается вручную, без JSON на каждое поле, — так вдвое быстрее; тип значения — первой буквой)
// edited («правили руками», с 0.6.5) в отпечаток не входит: Linkbox до 0.6.5 этого поля не передаёт, и с ним в отпечатке
// итог дельты у старого и нового никогда не сходился бы (каждый раз — полная синхронизация). Меняется оно вместе с mt
const NO_PRINT = new Set(['edited']);
function trackPrint(t) {
  const ks = Object.keys(t || {}).sort();
  let s = '';
  for (const k of ks) {
    const v = t[k];
    if (blank(v) || LOCAL_ONLY.has(k) || NO_PRINT.has(k)) continue;
    s += k + '\u0001' + (typeof v === 'string' ? 's' + v : typeof v === 'number' ? 'n' + v : typeof v === 'boolean' ? 'b' + v : 'o' + canon(v)) + '\u0002';
  }
  return h53(s, 1).toString(36) + '.' + h53(s, 7).toString(36);
}
// Отпечаток всего итога: порядок, все треки целиком, плейлисты, умные плейлисты, отметки об удалении.
// prints — Map, куда сложить отпечатки треков (телефон берёт их базой — не считать второй раз)
function fullHash(v, prints) {
  const h = crypto.createHash('sha1');
  h.update(canon(v.order));
  for (const id of v.order) { const p = trackPrint(v.tracks[id]); if (prints) prints.set(id, p); h.update('|' + id + ':' + p); }
  h.update(canon([v.playlists || [], v.smart || [], v.removed || {}, v.removedPl || {}]));
  return h.digest('hex');
}
const orderKey = order => crypto.createHash('sha1').update(order.join(',')).digest('hex');
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

// Телефон: база после применения итога — отпечатки своих треков, как они теперь лежат (v — view(свои данные))
function baseOf(v, full) {
  return { full, prints: new Map(v.order.map(id => [id, trackPrint(v.tracks[id])])), orderKey: orderKey(v.order) };
}
// Телефон: новая база после ответа x (из ask) и применения; after — view своих данных после apply.
// После дельты отпечатки итога уже посчитаны при сверке — это и есть то, что компьютер считает «у телефона есть»
function nextBase(x, after) {
  if (!x.r.full) return null; // Linkbox на компьютере старше 0.5.9 — без базы, всегда полная
  return x.prints ? { full: x.r.full, prints: x.prints, orderKey: orderKey(after.order) } : baseOf(after, x.r.full);
}
// Телефон: что отправить — только изменённое с базы
function makeDelta(mine, base) {
  const tracks = {};
  for (const id of mine.order) if (base.prints.get(id) !== trackPrint(mine.tracks[id])) tracks[id] = mine.tracks[id];
  return { v: 1, base: base.full, ...(orderKey(mine.order) !== base.orderKey ? { order: mine.order } : {}), tracks,
    playlists: mine.playlists, smart: mine.smart || [], removed: mine.removed, removedPl: mine.removedPl };
}
// Компьютер: полный вид телефона из базы и дельты → вид или null (не та база, чего-то не хватает — пусть пришлёт всё)
function fromDelta(d, base) {
  if (!d || d.v !== 1 || !base || d.base !== base.full || !d.tracks || typeof d.tracks !== 'object') return null;
  const order = d.order === undefined ? base.view.order : d.order;
  if (!Array.isArray(order)) return null;
  const tracks = {};
  for (const id of order) {
    if (!isId(id)) return null;
    const t = own(d.tracks, id) ? d.tracks[id] : base.view.tracks[id];
    if (!t) return null;
    tracks[id] = t;
  }
  return { v: 1, order, tracks, playlists: Array.isArray(d.playlists) ? d.playlists : [], ...(Array.isArray(d.smart) ? { smart: d.smart } : {}),
    removed: d.removed || {}, removedPl: d.removedPl || {} };
}
// Компьютер: ответ относительно той же базы — изменённые треки и все, что прислал телефон (его версия могла проиграть)
function toDelta(sent, base, d) {
  const tracks = {};
  for (const id of sent.order) {
    const was = base.view.tracks[id];
    if (!was || own(d.tracks, id) || trackPrint(was) !== trackPrint(sent.tracks[id])) tracks[id] = sent.tracks[id];
  }
  return { v: 1, order: sent.order, tracks, playlists: sent.playlists, ...(sent.smart ? { smart: sent.smart } : {}), removed: sent.removed, removedPl: sent.removedPl };
}
// Телефон: итог из ответа и своего вида (чего нет в ответе — у телефона уже такое же) → вид или null
function rebuild(d, mine) {
  if (!d || !Array.isArray(d.order) || !d.tracks || typeof d.tracks !== 'object') return null;
  const tracks = {};
  for (const id of d.order) { const t = own(d.tracks, id) ? d.tracks[id] : mine.tracks[id]; if (!t) return null; tracks[id] = t; }
  return { v: 1, order: d.order, tracks, playlists: d.playlists || [], ...(d.smart ? { smart: d.smart } : {}), removed: d.removed || {}, removedPl: d.removedPl || {} };
}
const keepBase = (bases, full, v) => { const i = bases.findIndex(b => b.full === full); if (i >= 0) bases.splice(i, 1); bases.unshift({ full, view: v }); bases.length = Math.min(bases.length, 2); };

// Компьютер: ответить телефону на { view } (всё) или { delta }. bases — базы этого телефона (меняются на месте);
// mergeApply(вид телефона) — свести со своей библиотекой и применить у себя, → итог. → ответ или null (нужна полная)
function serve(body, bases, mergeApply) {
  if (body && body.delta) {
    const base = bases.find(b => b.full === body.delta.base);
    const pv = base && fromDelta(body.delta, base);
    if (!pv) return null;
    const sent = clean(mergeApply(pv)), full = fullHash(sent);
    keepBase(bases, full, sent);
    return { delta: toDelta(sent, base, body.delta), hash: hash(sent), full };
  }
  const sent = clean(mergeApply(body.view)), full = fullHash(sent);
  keepBase(bases, full, sent);
  return { view: sent, hash: hash(sent), full };
}
// Телефон: спросить компьютер. post(тело) → ответ (ошибка — с .status). → { m: итог для apply, r: ответ, delta, old }
// old — компьютер дельту не понимает (Linkbox на нём старше 0.5.9): дальше — только полная
async function ask(mine, base, post) {
  let old = false;
  if (base) {
    let r = null;
    try { r = await post({ delta: makeDelta(mine, base) }); }
    catch (e) { if (e.status === 400) old = true; else if (e.status !== 409) throw e; }
    if (r && r.delta) {
      const m = rebuild(r.delta, mine), prints = new Map();
      if (m && fullHash(m, prints) === r.full) return { m, r, delta: true, old, prints };
    }
  }
  const r = await post({ view: mine });
  return { m: r.view, r, delta: false, old };
}

// ── Прототип: одна библиотека на нескольких устройствах через общее хранилище (сервер — следующий этап) ──
// Действующая синхронизация с телефоном (merge выше) его не использует. Включается только явно: на устройствах —
// new Library(file, { fields: true }) (отметки плейлистов, порядок библиотеки по libAt), в хранилище — hubServe.
// По умолчанию выключен: Linkbox до 0.6.1 отбрасывает новые отметки плейлистов, и правки плейлистов с такого
// устройства не проходят (tests/unit/sync-compat.test.js).
//
// Хранилище помнит всё, что знает о библиотеке (удалённое — скрытым, пока жива отметка об удалении), и сводит так, что
// итог не зависит от порядка и повторов доставки (joinF переместительна, сочетательна, повтор ничего не меняет). Правила:
//  • трек виден, если его добавили в библиотеку позже отметки удаления (bornF — libAt); при равном времени — удалён.
//    Правка, лайк, прослушивание или добавление в плейлист удалённого трека (на устройстве без сети) его не возвращают —
//    вернуть может только новое добавление в библиотеку. Так же плейлист: удалённый не вернётся из-за переименования или
//    правки состава на другом устройстве (plBornF — created). Действующая QR-синхронизация (merge выше) — как раньше;
//  • правка трека — у кого новее mt; при равном mt — поле за полем: пустое заполняется, из разных — большее по строке;
//  • лайк — у кого новее lt; при равном — лайк стоит;
//  • прослушивания — счётчики устройств (lib/plays.js); последнее прослушивание и libAt — позднее; порядок библиотеки —
//    по libAt (сверху новые), при равном — по id. Вернули удалённый трек (добавили заново, пока жива отметка) — вернутся
//    и его лайк, счётчики и правки, сделанные, пока он был удалён;
//  • плейлист: название вместе с обложкой и источником — у кого новее nt, при равном — большее по строке; состав и порядок —
//    по каждому треку отдельно, e[id] = [m, pos, pt]: m > 0 — добавлен в момент m, m < 0 — убран в момент −m (позднее
//    побеждает, при равном — убран); pos — место (по возрастанию, при равных — по id), pt — когда место задали (позднее
//    побеждает, при равном — меньшее место). Вставка после соседа — место между соседями: соседа убрали, а вставленный
//    стоит между теми же треками. Плейлист без отметок (старый формат) — все его треки «добавлены» в момент 1;
//  • умный плейлист — целиком у кого новее mt, при равном — больший по строке (за рамками первого этапа: удалённый
//    возвращается правкой, как в QR-синхронизации);
//  • отметки об удалении (и «убран» в плейлистах) живут 180 дней, со своей отметкой забывается и скрытое. Устройство,
//    не подключавшееся дольше, может вернуть удалённое — ограничение: такому подключению нужна сверка (следующий этап).
const TOMB_MS = 180 * 864e5;
const lat = t => t.libAt || t.added || 0;
const bornF = t => (t ? lat(t) : 0);
const plBornF = p => (p ? p.created || 0 : 0);
// Умные плейлисты — за рамками первого этапа: как в QR-синхронизации (созданы или правлены позже удаления — видны)
const smartBornF = x => (x ? Math.max(x.created || 0, x.mt || 0) : 0);
const byStr = (p, q) => (p < q ? -1 : p > q ? 1 : 0);
const bigger = (a, b) => (canon(a) >= canon(b) ? a : b); // ничья — по строке: одинаково на любом устройстве и в любом порядке

// Отметки состава из пришедшего: { id: [m, pos, pt] } — только числа, id — как у треков
function entries(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  let n = 0;
  for (const [id, x] of Object.entries(v)) {
    if (!isId(id) || !Array.isArray(x) || x.length !== 3 || !x.every(Number.isFinite) || x[0] === 0) continue;
    out[id] = [x[0], x[1], x[2]];
    if (++n >= 20000) break;
  }
  return out;
}
// Плейлист без отметок (старый формат): все треки «добавлены» в момент 1 (раньше любой настоящей отметки), места — по порядку
function legacyEntries(ids) {
  const e = {};
  let n = 0;
  for (const id of ids || []) if (!e[id]) e[id] = [1, ++n, 0];
  return e;
}
// Состав плейлиста из отметок: добавленные и видимые треки, по месту, при равном месте — по id
const materialize = (e, tracks) => Object.keys(e).filter(id => e[id][0] > 0 && tracks[id]).sort((p, q) => e[p][1] - e[q][1] || byStr(p, q));

function joinTrackF(x, y) {
  if (!x || !y) { const t = { ...(x || y) }, la = lat(t); if (la) t.libAt = la; return t; }
  const mx = x.mt || 0, my = y.mt || 0;
  let t;
  if (mx !== my) t = { ...(mx > my ? x : y) };
  else {
    t = {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (NOT_META.has(k)) continue;
      const a = x[k], b = y[k];
      t[k] = a === undefined ? b : b === undefined ? a : blank(a) !== blank(b) ? (blank(a) ? b : a) : bigger(a, b);
    }
  }
  const lx = x.lt || 0, ly = y.lt || 0;
  t.liked = lx > ly ? !!x.liked : ly > lx ? !!y.liked : !!(x.liked || y.liked);
  if (Math.max(lx, ly)) t.lt = Math.max(lx, ly); else delete t.lt;
  delete t.plays; delete t.pd; delete t.p0;
  Object.assign(t, PL.merge(x, y));
  const lp = Math.max(x.lastPlayed || 0, y.lastPlayed || 0); if (lp) t.lastPlayed = lp; else delete t.lastPlayed;
  const la = Math.max(lat(x), lat(y)); if (la) t.libAt = la; else delete t.libAt;
  if (Math.max(mx, my)) t.mt = Math.max(mx, my); else delete t.mt;
  return t;
}
function joinEntry(a, b) {
  if (!a || !b) return a || b;
  const am = Math.abs(a[0]), bm = Math.abs(b[0]);
  const m = am !== bm ? (am > bm ? a[0] : b[0]) : Math.min(a[0], b[0]); // равное время: «убран» (отрицательное)
  const w = a[2] !== b[2] ? (a[2] > b[2] ? a : b) : (a[1] <= b[1] ? a : b);
  return [m, w[1], w[2]];
}
// Плейлист в хранилище: отметки вместо списка (список — materialize)
function plState(p) {
  const o = { gid: p.gid, name: p.name, e: p.e ? { ...p.e } : legacyEntries(p.tracks) };
  for (const k of ['cover', 'src', 'nt', 'created', 'mt']) if (p[k]) o[k] = p[k];
  return o;
}
function joinPlF(x, y) {
  x = plState(x);
  if (!y) return x;
  y = plState(y);
  const head = p => [p.nt || 0, canon([p.name, p.cover || '', p.src || ''])];
  const hx = head(x), hy = head(y);
  const h = hx[0] !== hy[0] ? (hx[0] > hy[0] ? x : y) : (hx[1] >= hy[1] ? x : y);
  const e = {};
  for (const id of new Set([...Object.keys(x.e), ...Object.keys(y.e)])) e[id] = joinEntry(x.e[id], y.e[id]);
  const p = { gid: x.gid, name: h.name, e };
  if (h.cover) p.cover = h.cover;
  if (h.src) p.src = h.src;
  const nt = Math.max(x.nt || 0, y.nt || 0); if (nt) p.nt = nt;
  const cr = [x.created, y.created].filter(v => v > 0); if (cr.length) p.created = Math.min(...cr);
  const mt = Math.max(x.mt || 0, y.mt || 0); if (mt) p.mt = mt;
  return p;
}
const joinSmartF = (x, y) => ({ ...(!y ? x : !x ? y : (x.mt || 0) !== (y.mt || 0) ? ((x.mt || 0) > (y.mt || 0) ? x : y) : bigger(x, y)) });

// Свести состояние хранилища a (null — пустое) с пришедшим b (вид устройства или другое состояние) → новое состояние.
// a не меняется; b проверяется (clean)
function joinF(a, b, now = Date.now()) {
  b = clean(b);
  a = a || { tracks: {}, playlists: [], smart: [], removed: {}, removedPl: {} };
  // Отметки об удалении старше 180 дней забываются (до сведения), а с ними и скрытое, что они прятали. Пришедшая старая
  // копия тогда видна сразу (ограничение — выше), и все устройства узнают об этом в том же ответе
  const old = now - TOMB_MS;
  const fresh = m => { const o = {}; for (const [k, v] of Object.entries(m || {})) if (v >= old) o[k] = v; return o; };
  const forgot = (s, m, id, born) => { const at = (s[m] || {})[id]; return at !== undefined && at < old && born <= at; };
  const removed = maxInto(fresh(a.removed), fresh(b.removed)), removedPl = maxInto(fresh(a.removedPl), fresh(b.removedPl));
  const tracks = {};
  for (const id of new Set([...Object.keys(a.tracks), ...Object.keys(b.tracks)])) {
    const x = a.tracks[id] && !forgot(a, 'removed', id, bornF(a.tracks[id])) ? a.tracks[id] : null;
    const y = b.tracks[id] && !forgot(b, 'removed', id, bornF(b.tracks[id])) ? b.tracks[id] : null;
    if (x || y) tracks[id] = joinTrackF(x, y);
  }
  // «Убран из плейлиста» старше 180 дней забывается так же — до сведения, у каждой стороны
  const trim = p => { if (!p.e) return p; const e = {}; for (const [id, x] of Object.entries(p.e)) if (!(x[0] < 0 && -x[0] < old)) e[id] = x; return { ...p, e }; };
  const pls = new Map();
  for (const s of [a, b]) for (const p of s.playlists || []) if (!forgot(s, 'removedPl', p.gid, plBornF(p))) pls.set(p.gid, joinPlF(trim(p), pls.get(p.gid)));
  const sm = new Map();
  for (const s of [a, b]) for (const x of s.smart || []) if (!forgot(s, 'removedPl', x.id, smartBornF(x))) sm.set(x.id, joinSmartF(x, sm.get(x.id)));
  return { v: 1, tracks, playlists: [...pls.values()].sort((p, q) => byStr(p.gid, q.gid)), smart: [...sm.values()].sort((p, q) => byStr(p.id, q.id)), removed, removedPl };
}
// Что из состояния видно устройствам (их вид: порядок, треки, плейлисты со списком, умные, отметки об удалении)
function visibleF(s) {
  const tracks = {};
  for (const [id, t] of Object.entries(s.tracks)) if (bornF(t) > (s.removed[id] || 0)) tracks[id] = t;
  const order = Object.keys(tracks).sort((p, q) => lat(tracks[q]) - lat(tracks[p]) || byStr(p, q));
  const playlists = s.playlists.filter(p => plBornF(p) > (s.removedPl[p.gid] || 0)).map(p => ({ ...p, tracks: materialize(p.e, tracks) }));
  const smart = s.smart.filter(x => smartBornF(x) > (s.removedPl[x.id] || 0));
  return { v: 1, order, tracks, playlists, smart, removed: { ...s.removed }, removedPl: { ...s.removedPl } };
}
// Хранилище: ответить устройству на { view } или { delta } (как компьютер телефону — serve). Сюда подключается сеть
// (тестовый сервер — lib/sync-server.js): сервер вызывает это на каждый запрос и сохраняет state; bases — базы дельты этого устройства (меняются на месте).
// → { state, reply }; reply === null — базы нет, пусть устройство пришлёт всё (state тогда прежний)
function hubServe(state, body, bases, now = Date.now()) {
  let next = state;
  const reply = serve(body, bases, v => { next = joinF(next, v, now); return visibleF(next); });
  return { state: reply ? next : state, reply };
}

// Устройство (Library с fields): новый список плейлиста целиком (перестановка, «убрать выбранные», импорт) → отметки.
// Убранные — «убран сейчас», новые — «добавлен сейчас» с местом между соседями, переставленные — новое место. Самая длинная
// цепочка оставшихся в прежнем порядке места не меняет: одновременные перестановки разных треков друг другу не мешают.
// → поменялось ли что-то
function relist(p, list, now) {
  const e = p.e, want = [...new Set(list.filter(isId))], had = new Set(p.tracks), keep = new Set(want);
  let changed = false;
  for (const id of p.tracks) if (!keep.has(id) && e[id] && e[id][0] > 0) { e[id] = [-now, e[id][1], e[id][2]]; changed = true; }
  const fixed = lis(want.filter(id => had.has(id) && e[id] && e[id][0] > 0), id => e[id][1]);
  for (let i = 0; i < want.length;) {
    if (fixed.has(want[i])) { i++; continue; }
    let j = i;
    while (j < want.length && !fixed.has(want[j])) j++;
    const lo = i > 0 ? e[want[i - 1]][1] : null, hi = j < want.length ? e[want[j]][1] : null, k = j - i;
    for (let q = 0; q < k; q++) {
      const id = want[i + q], pos = lo == null && hi == null ? q + 1 : lo == null ? hi - (k - q) : hi == null ? lo + q + 1 : lo + (hi - lo) * (q + 1) / (k + 1);
      e[id] = [had.has(id) && e[id] && e[id][0] > 0 ? e[id][0] : now, pos, now];
      changed = true;
    }
    i = j;
  }
  // Мест между соседями не осталось (много вставок в одну щель — числу не хватило точности): все заново по порядку
  for (let i = 1; i < want.length; i++) if (!(e[want[i]][1] > e[want[i - 1]][1])) { want.forEach((id, n) => { e[id] = [e[id][0], n + 1, now]; }); changed = true; break; }
  if (want.join() !== p.tracks.join()) changed = true;
  p.tracks = want;
  return changed;
}
// Самая длинная возрастающая (по key) цепочка из ids → Set
function lis(ids, key) {
  const tails = [], prev = [];
  ids.forEach((id, i) => {
    const v = key(id);
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (key(ids[tails[mid]]) < v) lo = mid + 1; else hi = mid; }
    prev[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const out = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(ids[i]);
  return out;
}

// Rich positions/track semantics cannot safely be round-tripped by the legacy projector.
function requiresRich(v) {
  return Object.values(v.tracks || {}).some(t => t && (t.exactSource || t.needsSource || t.myLyrics || t.myLyricsDel || t.giftSlotId || t.giftRemixOf || t.giftRemixSlotKey)) ||
    (v.playlists || []).some(p => Array.isArray(p.tracks) && new Set(p.tracks).size !== p.tracks.length);
}
const OLD_PEER = 'Для обмена плейлистами с повторами, подарками или своими текстами обновите Linkbox на обоих устройствах';
module.exports = { requiresRich, OLD_PEER, view, merge, apply, hash, playable, gidOf, clean, trackPrint, fullHash, baseOf, nextBase, makeDelta, fromDelta, toDelta, rebuild, serve, ask,
  joinF, visibleF, hubServe, relist, legacyEntries, materialize, bornF, plBornF, smartBornF, canon, LOCAL_ONLY, PL_LOCAL };
