// Устройство ↔ хранилище: один цикл обмена для телефона (android/js/sync.js — с компьютером по QR-коду или, в отладочной
// сборке, с тестовым хранилищем) и для компьютера в режиме общего хранилища (main/hubsync.js, только для проверок).
// Спросить «менялось?» (отпечаток), отправить изменённое с прошлого раза (дельта) или всё, применить итог (lib/sync.js
// ask, apply). Сам ничего не запускает: auto() — после изменений библиотеки, раз в минуту и один раз после запуска;
// запуск и правки сети не ждут — нет связи, значит просто ошибка в состоянии и попытка позже.
'use strict';
const SY = require('./sync');

const offline = e => /не открывается|timed? ?out|timeout|connect|refused|unreachable|No route|Failed to fetch|network/i.test(String(e && e.message || e));

// lib — lib/library.js; target() → { url, token } или null (не связано). o:
//   fetch(url, opts) — чем ходить (по умолчанию — fetch на момент запроса); auth — 'cookie' (Cookie: lbxt=…, как телефон
//   с компьютером) или 'bearer' (Authorization); onStatus() — состояние поменялось; onApplied(res) — пришли изменения;
//   onDone(at) — обмен прошёл; words — тексты ошибок { unlinked, offline, answered(код) }
function createClient(lib, target, o = {}) {
  // hash — отпечаток итога у хранилища (сравнивается с его ответом на «менялось?»), mine — свой после применения (менялось
  // ли здесь). Раньше был один на оба: порядок плейлистов у каждого устройства свой, и при разном порядке телефон
  // отправлял всю библиотеку при каждом сохранении и каждом опросе
  const st = { busy: false, at: 0, err: '', hash: '', mine: '', again: false, tries: 0, base: null, noDelta: false, mode: '' };
  const W = { unlinked: 'Хранилище больше не знает это устройство', offline: 'Хранилище не отвечает', answered: s => `Хранилище ответило ${s}`, ...(o.words || {}) };
  const status = () => { if (o.onStatus) o.onStatus(); };

  // Не дольше o.timeout (минута; обмен по домашней сети — секунды): компьютер пропал посреди обмена так, что пакеты молча
  // пропадают, — ошибка «не отвечает», а не «занято», пока не сдастся сама сеть (и следующие обмены всё это время ждут)
  async function req(method, path, data) {
    const p = target();
    const auth = o.auth === 'bearer' ? { Authorization: 'Bearer ' + p.token } : { Cookie: 'lbxt=' + p.token };
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ac && setTimeout(() => ac.abort(), o.timeout || 60e3);
    try {
      const r = await (o.fetch || fetch)(p.url + path, { method, headers: { ...auth, 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined, ...(ac ? { signal: ac.signal } : {}) });
      const d = await r.json().catch(e => { if (ac && ac.signal.aborted) throw e; return {}; });
      if (r.status === 401) { const e = new Error(W.unlinked); e.unlinked = true; throw e; }
      if (!r.ok) { const e = new Error(d.error || W.answered(r.status)); e.status = r.status; throw e; }
      return d;
    } catch (e) {
      if (ac && ac.signal.aborted) throw new Error('timeout'); // → W.offline
      throw e;
    } finally { clearTimeout(t); }
  }

  async function syncNow(why = '') {
    if (!target()) return;
    if (st.busy) { st.again = true; return; }
    st.busy = true;
    if (why !== 'poll' && why !== 'change') status();
    try {
      for (let i = 0; i < 3; i++) {
        const mine = SY.view(lib.data), h0 = SY.hash(mine);
        if (i === 0 && st.hash && h0 === st.mine && (why === 'poll' || why === 'start')) {
          const { hash } = await req('GET', '/api/sync'); // ничего не меняли здесь — а там?
          if (hash === st.hash) { st.err = ''; st.at = Date.now(); break; }
        }
        if (SY.requiresRich(mine) && !(await req('GET', '/api/sync')).richPositions) throw new Error(SY.OLD_PEER);
        const x = await SY.ask(mine, st.noDelta ? null : st.base, body => {
          (body.view || body.delta).richPositions = true;
          return req('POST', '/api/sync', body);
        });
        if (x.old) st.noDelta = true; // Linkbox на компьютере старше 0.5.9 — дальше только полная
        if (SY.hash(SY.view(lib.data)) !== h0) continue; // пока ждали ответ, здесь что-то поменяли — ещё раз
        const res = SY.apply(lib, x.m);
        const after = SY.view(lib.data);
        st.hash = x.r.hash; st.mine = SY.hash(after); st.err = ''; st.at = Date.now(); st.mode = x.delta ? 'delta' : 'full';
        st.base = SY.nextBase(x, after);
        if (o.onDone) o.onDone(st.at);
        if ((res.added || res.removed || res.changed || res.playlists) && o.onApplied) o.onApplied(res);
        break;
      }
      st.tries = 0;
    } catch (e) {
      st.err = e.unlinked ? e.message : offline(e) ? W.offline : String(e.message || e);
      st.tries++;
    }
    st.busy = false; status();
    if (st.again) { st.again = false; setTimeout(() => syncNow('change'), 300); }
  }

  // Сама: после изменений (через 4 с — чтобы пачка правок ушла одним разом), раз в минуту (when() — можно ли сейчас:
  // на телефоне — только когда Linkbox на экране) и через 2,5 с после запуска
  let changeTimer = 0, ticks = 0;
  function auto({ when = () => true } = {}) {
    const save = lib.save.bind(lib);
    lib.save = (...a) => {
      const r = save(...a);
      if (target() && !st.busy) {
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => { if (st.mine !== SY.hash(SY.view(lib.data))) syncNow('change'); }, 4000);
      }
      return r;
    };
    // хранилище долго не отвечает (телефон не дома) — спрашиваем реже
    setInterval(() => { ticks++; if (target() && when() && !st.busy && (st.tries < 3 || ticks % 5 === 0)) syncNow('poll'); }, 60e3);
    setTimeout(() => { if (target()) syncNow('start'); }, 2500);
  }

  return { st, syncNow, auto };
}

// Один обмен (для проверок и разовых вызовов): st — { base } между вызовами. → st (base, delta); ошибка обмена — исключение
async function syncOnce(lib, st, { url, token, fetch: f, auth }) {
  const c = createClient(lib, () => ({ url, token }), { fetch: f, auth });
  c.st.base = st.base || null;
  await c.syncNow('manual');
  if (c.st.err) throw new Error(c.st.err);
  st.base = c.st.base; st.delta = c.st.mode === 'delta';
  return st;
}

module.exports = { createClient, syncOnce, offline };
