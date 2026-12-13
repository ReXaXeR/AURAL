// Первое объединение нескольких библиотек (прототип, правила — lib/sync.js joinF).
//  preview(libs, choices)      — что будет у каждого устройства после объединения: что добавится, изменится, удалится,
//                                что совпало, что требует выбора и что останется своим. Только читает: входные данные не
//                                меняются. Итог считается не отдельными правилами, а тем же кодом, что применится:
//                                сведение (build — то же, что в firstMerge) и применение ответа хранилища на каждом
//                                устройстве (lib/sync.js apply на копии его библиотеки). Поэтому показанное — ровно то,
//                                что получится (tests/unit/sync3.test.js сверяет с настоящим обменом через хранилище).
//                                Спорное без выбора не решается: такие строки помечены pending (ключ спора), ready — false.
//  firstMerge(libs, choices)   — общее состояние для хранилища; пока хоть один спорный случай без выбора — отказ.
// libs — { имя устройства: данные library.json }. Сопоставление — как в Linkbox: трек — по id (sha1 ссылки, lib/resolve.js),
// плейлист — по gid (pcId или id). Одна песня по разным ссылкам — правила lib/dupes.js (оригинал, ремикс, sped up, slowed,
// live… — разные песни; сильно разная длительность — разные записи) — и только как вопрос, сами не склеиваем.
// Спорное — то, что по старым данным не решить: лайк без времени («не ставили» или «сняли»), разные названия без времени
// правки, разный состав плейлиста без отметок, разные плейлисты и песни с одним названием.
// Умные плейлисты — за рамками первого этапа: сводятся по правилам joinF и показываются в итоге, но спорными не считаются.
'use strict';
const SY = require('./sync');
const DU = require('./dupes');
const PL = require('./plays');
const { normalize } = require('./library');

const META = ['title', 'artist', 'album'];
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const low = s => String(s || '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
const brief = t => ({ title: t.title || '', artist: t.artist || '' });
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const clone = x => JSON.parse(JSON.stringify(x));

// Библиотеки как их прочтёт Linkbox (lib/library.js normalize) и их общая часть в проверенном виде
function load(libs, now) {
  const devs = Object.keys(libs || {});
  if (devs.length < 2) throw new Error('Нужно хотя бы две библиотеки');
  const L = {}, V = {};
  for (const d of devs) {
    const x = clone(libs[d] || {});
    L[d] = normalize({ ...x, tracks: x.tracks || {}, order: x.order || [], playlists: x.playlists || [] }, now);
    V[d] = SY.clean(SY.view(L[d]));
  }
  return { devs, L, V };
}

// ── Спорное: что по старым данным не решить. s0 — сведение без выбора (как сведёт хранилище) ──
function disputes({ devs, V, L }, s0) {
  const vis = SY.visibleF(s0), alive = vis.tracks, choose = [], notes = {};
  const note = (k, s) => (notes[k] || (notes[k] = [])).push(s);
  // Треки: копии всех устройств — joinF сводит их все
  for (const id of vis.order) {
    const copies = devs.filter(d => V[d].tracks[id]).map(d => ({ d, t: V[d].tracks[id] }));
    if (copies.length < 2) continue;
    likeCheck(id, alive[id], copies, choose, s => note('t:' + id, s));
    metaCheck(id, alive[id], copies, choose, s => note('t:' + id, s));
  }
  // Одна песня по разным ссылкам (lib/dupes.js) — только если вместе они окажутся из-за объединения
  const ignore = [...new Set(devs.flatMap(d => (L[d].settings && Array.isArray(L[d].settings.dupIgnore) ? L[d].settings.dupIgnore : [])))];
  for (const g of DU.findGroups({ order: vis.order, tracks: alive }, { ignore, hasFile: () => false })) {
    if (devs.some(d => g.ids.every(id => V[d].tracks[id]))) continue; // уже вместе на одном устройстве — не новость
    choose.push({ key: 'song:' + g.ids.slice().sort().join('+'), kind: 'sameSong', why: 'похоже на одну песню по разным ссылкам: склеить или оставить обе',
      ids: g.ids.map(id => ({ id, ...brief(alive[id]), source: alive[id].source || '', duration: alive[id].duration || 0, on: devs.filter(d => V[d].tracks[id]) })),
      options: ['keep', ...g.ids], suggest: g.keep });
  }
  // Плейлисты, которые останутся
  const P = (d, gid) => V[d].playlists.find(p => p.gid === gid);
  const on = {};
  for (const p of vis.playlists) {
    const gid = p.gid, lv = on[gid] = devs.filter(d => P(d, gid));
    const names = lv.map(d => ({ d, name: P(d, gid).name, nt: P(d, gid).nt || 0 }));
    if (new Set(names.map(x => x.name)).size > 1) {
      const W = Math.max(...names.map(x => x.nt)), top = names.filter(x => x.nt === W);
      const win = W > 0 && top.every(x => x.name === top[0].name) ? top[0].name : null;
      if (win !== null && names.every(x => x.name === win || (x.nt > 0 && x.nt < W))) note('p:' + gid, `название «${win}» — так новее (${top.map(x => x.d).join(', ')})`);
      else choose.push({ key: 'plname:' + gid, kind: 'plName', gid, why: 'название разное, а когда переименовали — неизвестно', options: Object.fromEntries(names.map(x => [x.d, x.name])) });
    }
    const lists = lv.map(d => P(d, gid).tracks.filter(id => alive[id]));
    if (!lists.every(l => sameList(l, lists[0]))) {
      if (lv.every(d => P(d, gid).e)) note('p:' + gid, 'состав и порядок — по отметкам каждого трека');
      else choose.push({ key: 'list:' + gid, kind: 'plList', gid, name: P(lv[0], gid).name, why: 'состав или порядок разный, а отметок нет: не понять, что добавили, а что убрали',
        options: ['union', ...lv], lists: Object.fromEntries(lv.map((d, i) => [d, lists[i]])) });
    }
  }
  // Разные плейлисты (разные id) с одним названием — не склеиваем сами
  const byName = new Map();
  for (const p of vis.playlists) { const n = low(P(on[p.gid][0], p.gid).name); if (!byName.has(n)) byName.set(n, []); byName.get(n).push(p.gid); }
  for (const gs of byName.values()) {
    if (gs.length < 2 || devs.some(d => gs.every(g => P(d, g)))) continue;
    choose.push({ key: 'samepl:' + gs.slice().sort().join('+'), kind: 'samePl', why: 'разные плейлисты с одним названием: объединить в один или оставить оба',
      gids: gs.map(g => ({ gid: g, name: P(on[g][0], g).name, on: on[g], tracks: P(on[g][0], g).tracks.filter(id => alive[id]).length })), options: ['keep', 'merge'] });
  }
  return { choose, notes };
}

// Лайк: решают времена (lt), если все несогласные копии с временем и старше; иначе — спор
function likeCheck(id, t, copies, choose, note) {
  const v = copies.map(({ d, t: c }) => ({ d, liked: !!c.liked, lt: c.lt || 0 }));
  if (v.every(x => x.liked === v[0].liked)) return;
  const W = Math.max(...v.map(x => x.lt)), top = v.filter(x => x.lt === W);
  const win = W > 0 && top.every(x => x.liked === top[0].liked) ? top[0].liked : null;
  if (win !== null && v.every(x => x.liked === win || (x.lt > 0 && x.lt < W))) { note(`лайк ${win ? 'стоит' : 'снят'} — так новее (${top.map(x => x.d).join(', ')})`); return; }
  choose.push({ key: 'like:' + id, kind: 'like', id, ...brief(t),
    why: v.some(x => !x.lt) ? 'нет времени лайка: не понять, лайк не ставили или сняли' : 'лайк поставили и сняли в одно время',
    options: { true: v.filter(x => x.liked).map(x => x.d), false: v.filter(x => !x.liked).map(x => x.d) } });
}
// Название, исполнитель, альбом: пустое не спорит (заполнится); разные — решает время правки (mt), как у лайка
function metaCheck(id, t, copies, choose, note) {
  const val = c => META.map(f => String(c[f] || '').trim());
  if (!META.some((f, i) => new Set(copies.map(({ t: c }) => val(c)[i]).filter(Boolean)).size > 1)) return;
  const agree = (a, b) => a.every((x, i) => !x || !b[i] || x === b[i]);
  const v = copies.map(({ d, t: c }) => ({ d, k: val(c), mt: c.mt || 0 }));
  const W = Math.max(...v.map(x => x.mt)), top = v.filter(x => x.mt === W);
  const win = W > 0 && top.every(x => agree(x.k, top[0].k)) ? top[0] : null;
  if (win && v.every(x => agree(x.k, win.k) || (x.mt > 0 && x.mt < W))) { note(`название «${win.k[1] ? win.k[1] + ' — ' : ''}${win.k[0]}» — так новее (${top.map(x => x.d).join(', ')})`); return; }
  choose.push({ key: 'meta:' + id, kind: 'meta', id, ...brief(t), why: 'название разное, а когда правили — неизвестно',
    options: Object.fromEntries(v.map(x => [x.d, { title: x.k[0], artist: x.k[1], album: x.k[2] }])) });
}

const okChoice = (it, c) => {
  switch (it.kind) {
    case 'like': return c === true || c === false;
    case 'meta': case 'plName': return typeof c === 'string' && own(it.options, c);
    case 'plList': return it.options.includes(c);
    case 'samePl': return c === 'keep' || c === 'merge';
    case 'sameSong': return it.options.includes(c);
    default: return false;
  }
};
const pickOf = choices => it => (own(choices, it.key) ? choices[it.key] : choices[it.kind + ':*']);
// Списки разных устройств → один: порядок первого, чужие — после своего соседа
function unionSeq(lists) {
  const out = lists[0].slice();
  for (const l of lists.slice(1)) {
    let prev = -1;
    for (const id of l) {
      const i = out.indexOf(id);
      if (i >= 0) { prev = i; continue; }
      out.splice(prev + 1, 0, id); prev++;
    }
  }
  return out;
}
// Плейлист в состоянии → выбранный список: всё в нём «добавлено» сейчас, места по порядку; не вошедшее — «убрано» сейчас
function restamp(p, list, now) {
  const e = {};
  list.forEach((id, i) => { e[id] = [now, i + 1, now]; });
  for (const [id, x] of Object.entries(p.e)) if (!e[id]) e[id] = [-now, x[1], x[2]];
  p.e = e; p.mt = Math.max(p.mt || 0, now);
}

// Сведение с выбором: то же, что сделает хранилище, плюс сделанный выбор. Спорное без выбора остаётся как свело joinF
function build(ctx, choose, choices, now) {
  let s = null;
  for (const d of ctx.devs) s = SY.joinF(s, ctx.V[d], now);
  const pick = pickOf(choices), missing = new Set();
  const pl = gid => s.playlists.find(p => p.gid === gid);
  const rank = { like: 0, meta: 0, plName: 1, plList: 1, samePl: 2, sameSong: 3 }; // склейки — последними
  for (const it of choose.slice().sort((a, b) => rank[a.kind] - rank[b.kind])) {
    const c = pick(it);
    if (!okChoice(it, c)) { missing.add(it.key); continue; }
    if (it.kind === 'like') { const t = s.tracks[it.id]; t.liked = c; t.lt = now; }
    else if (it.kind === 'meta') { const t = s.tracks[it.id], src = ctx.V[c].tracks[it.id]; for (const f of META) { if (src[f]) t[f] = src[f]; else delete t[f]; } t.mt = now; }
    else if (it.kind === 'plName') { const p = pl(it.gid); p.name = it.options[c]; p.nt = now; p.mt = Math.max(p.mt || 0, now); }
    else if (it.kind === 'plList') restamp(pl(it.gid), c === 'union' ? unionSeq(it.options.slice(1).map(d => it.lists[d])) : it.lists[c], now);
    else if (it.kind === 'samePl' && c === 'merge') {
      // Разные плейлисты: сначала весь первый, потом новое из остальных — по порядку
      const [to, ...rest] = it.gids.map(g => pl(g.gid)), vis = SY.visibleF(s).tracks;
      const list = [...new Set([to, ...rest].flatMap(p => SY.materialize(p.e, vis)))];
      restamp(to, list, now);
      for (const p of rest) s.removedPl[p.gid] = now;
    } else if (it.kind === 'sameSong' && c !== 'keep') mergeSong(s, it.ids.map(x => x.id), c, now);
  }
  return { state: s, missing: choose.map(it => it.key).filter(k => missing.has(k)) };
}
// Копии одной песни → одна (keep): лайк — если был у любой, прослушивания складываются, место в плейлистах — у оставленной;
// убранные — с отметкой удаления, а в was у оставленной — их id (у кого убранная была скачана — файл переходит, lib/sync.js apply)
function mergeSong(s, ids, keep, now) {
  const k = s.tracks[keep], was = new Set(k.was || []);
  for (const id of ids) {
    if (id === keep || !s.tracks[id]) continue;
    const o = s.tracks[id];
    if (o.liked && !k.liked) { k.liked = true; k.lt = now; }
    k.plays = (k.plays || 0) + (o.plays || 0);
    if (k.pd) k.p0 = Math.max(0, k.plays - PL.sum(k.pd));
    if ((o.lastPlayed || 0) > (k.lastPlayed || 0)) k.lastPlayed = o.lastPlayed;
    for (const p of s.playlists) {
      const x = p.e[id];
      if (!x || x[0] <= 0) continue;
      if (!(p.e[keep] && p.e[keep][0] > 0)) p.e[keep] = [now, x[1], now];
      p.e[id] = [-now, x[1], x[2]];
      p.mt = Math.max(p.mt || 0, now);
    }
    s.removed[id] = now;
    was.add(id);
  }
  k.was = [...was];
  k.mt = now;
}

// ── Что поменяется у устройства: его библиотека до и после (то, что сделает lib/sync.js apply) ──
const STAMP = new Set(['lt', 'mt', 'libAt', 'added', 'pd', 'p0', 'was', 'lastPlayed']); // служебное: само по себе не правка
const val = (t, k) => (k === 'liked' ? !!t.liked : k === 'plays' ? t.plays || 0 : t[k] == null ? '' : t[k]);
const J = x => JSON.stringify(x);
function diff(before, after) {
  const bt = before.tracks || {}, at = after.tracks || {}, out = { tracks: { add: [], remove: [], change: [] }, order: false,
    playlists: { add: [], remove: [], change: [] }, smart: { add: [], remove: [], change: [] }, local: {} };
  for (const id of after.order) if (!bt[id]) out.tracks.add.push(id);
  for (const id of before.order || []) if (bt[id] && !at[id]) out.tracks.remove.push(id);
  for (const id of after.order) {
    const x = bt[id], y = at[id];
    if (!x) continue;
    const fields = {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (STAMP.has(k) || SY.LOCAL_ONLY.has(k)) continue;
      if (J(val(x, k)) !== J(val(y, k))) fields[k] = [val(x, k), val(y, k)];
    }
    if (Object.keys(fields).length) out.tracks.change.push({ id, fields });
  }
  const common = id => bt[id] && at[id];
  out.order = (before.order || []).filter(common).join() !== after.order.filter(common).join();
  const bp = new Map((before.playlists || []).map(p => [SY.gidOf(p), p])), ap = new Map(after.playlists.map(p => [SY.gidOf(p), p]));
  for (const [gid, p] of ap) {
    const q = bp.get(gid);
    if (!q) { out.playlists.add.push(gid); continue; }
    const c = {};
    for (const k of ['name', 'cover', 'src']) if ((q[k] || '') !== (p[k] || '')) c[k] = [q[k] || '', p[k] || ''];
    if (!sameList(q.tracks || [], p.tracks)) c.tracks = [q.tracks || [], p.tracks];
    if (Object.keys(c).length) out.playlists.change.push({ gid, ...c });
  }
  for (const gid of bp.keys()) if (!ap.has(gid)) out.playlists.remove.push(gid);
  const bs = new Map((before.smart || []).map(x => [x.id, x])), as = new Map((after.smart || []).map(x => [x.id, x]));
  for (const [id, x] of as) { if (!bs.has(id)) out.smart.add.push(id); else if (J(bs.get(id)) !== J(x)) out.smart.change.push(id); }
  for (const id of bs.keys()) if (!as.has(id)) out.smart.remove.push(id);
  // Своё: скачанное, песни только с этого устройства, файл убранной копии одной песни — оставленной
  const files = d => Object.values(d.tracks || {}).filter(t => t && t.file).length;
  out.local = {
    downloaded: [files(before), files(after)],
    inherited: after.order.filter(id => at[id].file && (!bt[id] || !bt[id].file)),
    removedDownloaded: out.tracks.remove.filter(id => bt[id].file),
    onlyHere: after.order.filter(id => !SY.playable(at[id])).length,
  };
  return out;
}

// Применить итог к копии библиотеки устройства — то же, что сделает устройство с ответом хранилища
function applied(L, state) {
  const lib = { data: clone(L), save() { } };
  SY.apply(lib, SY.visibleF(state));
  return lib.data;
}

// ── Предпросмотр: итог по устройствам + сводка по трекам и плейлистам ──
function compute(libs, choices, now) {
  const ctx = load(libs, now);
  const { devs, L, V } = ctx;
  let s0 = null;
  for (const d of devs) s0 = SY.joinF(s0, V[d], now);
  const { choose, notes } = disputes(ctx, s0);
  const { state, missing } = build(ctx, choose, choices, now);
  const after = {}, plan = {};
  for (const d of devs) { after[d] = applied(L[d], state); plan[d] = diff(L[d], after[d]); }
  // Что зависит от ещё не сделанного выбора
  const pend = {}, mark = (k, key) => (pend[k] || (pend[k] = [])).push(key);
  for (const it of choose) {
    if (!missing.includes(it.key)) continue;
    if (it.kind === 'like' || it.kind === 'meta') mark('t:' + it.id, it.key);
    else if (it.kind === 'plName' || it.kind === 'plList') mark('p:' + it.gid, it.key);
    else if (it.kind === 'samePl') for (const g of it.gids) mark('p:' + g.gid, it.key);
    else if (it.kind === 'sameSong') {
      for (const c of it.ids) mark('t:' + c.id, it.key);
      for (const p of s0.playlists) if (it.ids.some(c => p.e[c.id] && p.e[c.id][0] > 0)) mark('p:' + p.gid, it.key);
    }
  }
  // Сводка: по каждому треку и плейлисту — у кого появится, изменится, пропадёт
  const row = new Map(), info = (k, base) => row.get(k) || row.set(k, { ...base, to: [], lose: [], on: [], fields: new Set(), had: [] }).get(k);
  const findT = id => { for (const d of devs) { const t = after[d].tracks[id] || L[d].tracks[id]; if (t) return t; } return {}; };
  const findP = gid => { for (const d of devs) { const p = after[d].playlists.find(x => SY.gidOf(x) === gid) || L[d].playlists.find(x => SY.gidOf(x) === gid); if (p) return p; } return {}; };
  const T = id => info('t:' + id, { kind: 'track', id, ...brief(findT(id)) });
  const P = gid => info('p:' + gid, { kind: 'playlist', gid, name: findP(gid).name || '' });
  for (const d of devs) {
    const x = plan[d], shared = id => SY.playable(L[d].tracks[id] || after[d].tracks[id]);
    for (const id of L[d].order || []) if (L[d].tracks[id] && shared(id)) T(id).had.push(d);
    for (const p of L[d].playlists) P(SY.gidOf(p)).had.push(d);
    for (const id of x.tracks.add) T(id).to.push(d);
    for (const id of x.tracks.remove) if (shared(id)) T(id).lose.push(d);
    for (const c of x.tracks.change) { const r = T(c.id); r.on.push(d); for (const f of Object.keys(c.fields)) r.fields.add(f); }
    for (const gid of x.playlists.add) P(gid).to.push(d);
    for (const gid of x.playlists.remove) P(gid).lose.push(d);
    for (const c of x.playlists.change) { const r = P(c.gid); r.on.push(d); for (const f of Object.keys(c)) if (f !== 'gid') r.fields.add(f); }
  }
  const out = { devices: devs, ready: !missing.length, missing, counts: {}, add: [], change: [], remove: [], same: [], choose, local: {}, plan };
  for (const [k, r] of row) {
    const extra = { ...(notes[k] ? { notes: notes[k] } : {}), ...(pend[k] ? { pending: pend[k] } : {}) };
    const head = r.kind === 'track' ? { kind: 'track', id: r.id, title: r.title, artist: r.artist } : { kind: 'playlist', gid: r.gid, name: r.name };
    if (r.to.length) out.add.push({ ...head, from: r.had.filter(d => !r.lose.includes(d)), to: r.to, ...extra });
    if (r.on.length) out.change.push({ ...head, on: r.on, fields: [...r.fields], ...extra });
    if (r.lose.length) {
      const id = r.kind === 'track' ? r.id : r.gid, m = r.kind === 'track' ? 'removed' : 'removedPl', dead = state[m][id];
      const by = devs.filter(d => V[d][m][id] === dead);
      out.remove.push({ ...head, on: r.lose, by, ...(by.length ? {} : { why: r.kind === 'track' ? 'склеена с другой копией этой песни' : 'объединён с плейлистом с тем же названием' }), ...extra });
    }
    if (!r.to.length && !r.on.length && !r.lose.length) out.same.push({ ...head, on: r.had, ...extra });
  }
  for (const d of devs) {
    const x = plan[d];
    out.local[d] = { downloaded: x.local.downloaded[0], onlyHere: (L[d].order || []).filter(id => L[d].tracks[id] && !V[d].tracks[id]).length };
    out.counts[d] = { tracks: V[d].order.length, playlists: V[d].playlists.length, receive: x.tracks.add.length, lose: x.tracks.remove.length,
      change: x.tracks.change.length, after: after[d].order.filter(id => SY.playable(after[d].tracks[id])).length, order: x.order };
  }
  return { out, state, after };
}

// choices — { ключ спорного случая: выбор }; можно и на все случаи вида сразу: { 'like:*': true }.
// Выбор: like — true / false; meta, plName — имя устройства; plList — 'union' или имя устройства; samePl — 'keep' / 'merge';
// sameSong — 'keep' или id копии, которую оставить. now — время объединения (по умолчанию — сейчас)
// after: true — ещё и библиотеки устройств после объединения целиком (out.after; для проверки)
function preview(libs, choices = {}, { now = Date.now(), after = false } = {}) {
  const r = compute(libs, choices, now);
  return after ? { ...r.out, after: r.after } : r.out;
}
// → { state, preview } (state — для хранилища: lib/sync.js hubServe). preview — тот же, что preview(libs, choices, { now })
function firstMerge(libs, choices = {}, { now = Date.now() } = {}) {
  const r = compute(libs, choices, now);
  if (r.out.missing.length) throw Object.assign(new Error(`Нужно выбрать (${r.out.missing.length}): ${r.out.missing.join(', ')}`), { missing: r.out.missing });
  return { state: r.state, preview: r.out };
}

// Отчёт словами (для tools/sync-preview.js)
const plural = (n, one, few, many) => { const a = n % 100, b = n % 10; return `${n} ${a >= 11 && a <= 14 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many}`; };
const FIELD = { title: 'название', artist: 'исполнитель', album: 'альбом', liked: 'лайк', plays: 'прослушивания', name: 'название', tracks: 'состав', cover: 'обложка', src: 'источник', duration: 'длительность', thumb: 'обложка', lyrics: 'текст' };
function text(r, { max = 12 } = {}) {
  const L = [], list = (rows, f) => { for (const x of rows.slice(0, max)) L.push('  • ' + f(x) + (x.pending ? ` — зависит от выбора [${x.pending.join(', ')}]` : '')); if (rows.length > max) L.push(`  … и ещё ${rows.length - max}`); };
  const name = x => (x.kind === 'playlist' ? `плейлист «${x.name}»` : `${x.artist ? x.artist + ' — ' : ''}${x.title}`);
  const why = x => (x.notes ? ' (' + x.notes.join('; ') + ')' : '');
  L.push('Библиотеки: ' + r.devices.map(d => `${d} — ${plural(r.counts[d].tracks, 'трек', 'трека', 'треков')}, ${plural(r.counts[d].playlists, 'плейлист', 'плейлиста', 'плейлистов')}`).join('; '));
  L.push(r.ready ? 'Итог ниже — ровно то, что применится.'
    : `Нужно выбрать: ${r.missing.length}. Пока не выбрано, объединение не начнётся; строки «зависит от выбора» покажут итог после выбора.`);
  L.push(`Добавится (${r.add.length}):`); list(r.add, x => `${name(x)}: на ${x.to.join(', ')}${x.from.length ? ' (есть на ' + x.from.join(', ') + ')' : ''}${why(x)}`);
  L.push(`Изменится (${r.change.length}):`); list(r.change, x => `${name(x)}: ${x.fields.map(f => FIELD[f] || f).join(', ')} — на ${x.on.join(', ')}${why(x)}`);
  L.push(`Удалится (${r.remove.length}):`); list(r.remove, x => `${name(x)} — на ${x.on.join(', ')}: ${x.by.length ? 'удалён на ' + x.by.join(', ') : x.why}`);
  L.push(`Совпало (${r.same.length}):`); list(r.same.filter(x => x.notes || x.pending), x => `${name(x)}${why(x)}`);
  const plain = r.same.filter(x => !x.notes && !x.pending).length;
  if (plain) L.push(`  • ${r.same.length > plain ? 'ещё ' : ''}${plural(plain, 'трек или плейлист', 'трека или плейлиста', 'треков или плейлистов')} — одинаковые везде`);
  L.push(`Требует выбора (${r.choose.length}${r.ready ? ', всё выбрано' : ', не выбрано ' + r.missing.length}):`);
  list(r.choose.map(x => ({ ...x, pending: undefined })), x => `[${x.key}]${r.missing.includes(x.key) ? '' : ' (выбрано)'} ${x.why}: ` + (x.kind === 'sameSong' ? x.ids.map(c => `${c.artist} — ${c.title} (${c.source}, ${c.on.join(', ')})`).join(' / ')
    : x.kind === 'samePl' ? x.gids.map(g => `«${g.name}» (${g.on.join(', ')}, ${g.tracks} тр.)`).join(' / ')
      : x.kind === 'plList' || x.kind === 'plName' ? `плейлист «${x.name || Object.values(x.options)[0]}»` : `${x.artist ? x.artist + ' — ' : ''}${x.title}`));
  L.push('По устройствам: ' + r.devices.map(d => { const c = r.counts[d]; return `${d} — получит ${c.receive}, удалится ${c.lose}, изменится ${c.change}, станет ${plural(c.after, 'трек', 'трека', 'треков')}${c.order ? ', порядок библиотеки поменяется' : ''}`; }).join('; '));
  L.push('Остаётся своим: ' + r.devices.map(d => { const x = r.plan[d].local; return `${d} — скачано ${x.downloaded[0]}${x.downloaded[1] !== x.downloaded[0] ? ' → ' + x.downloaded[1] : ''}${x.inherited.length ? ` (файл перейдёт к оставленной копии: ${x.inherited.length})` : ''}, только на нём ${r.local[d].onlyHere}`; }).join('; ') + '; настройки, очередь, громкость и эффекты — не переносятся');
  return L.join('\n');
}

module.exports = { preview, firstMerge, text, diff };
