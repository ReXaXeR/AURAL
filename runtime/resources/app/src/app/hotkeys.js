'use strict';
// Клавиши «везде» (main/hotkeys.js): что делать по сочетанию и блок «Везде (в любой программе)» в «Настройках → Клавиши».
// Главный процесс зовёт hotkeyRun «от лица пользователя» (executeJavaScript с userGesture): «Узнать, что играет»
// записывает звук компьютера, а это окну можно только по действию человека.
const trackName = t => (t ? `${t.title}${t.artist ? ' — ' + t.artist : ''}` : '');
// Подсказка, что получилось: окно перед глазами — в нём (inWindow), иначе — тихое уведомление системы (main/hotkeys.js note)
const hkNote = (text, inWindow = false, title = '') => lbx.hotkeyNote({ text, inWindow, title });
async function hotkeyRun(id) {
  const cur = () => T(Q.ids[Q.idx]);
  if (id === 'toggle') return toggle();
  if (id === 'next' || id === 'prev') {
    if (!Q.ids.length) return hkNote('Очередь пуста');
    if (id === 'next') next(); else prev();
    return hkNote('▶ ' + trackName(cur()));
  }
  if (id === 'volUp' || id === 'volDown') { // как ↑ / ↓ в окне: ±5, громкость Linkbox (не системы)
    vol.value = Math.max(0, Math.min(100, +vol.value + (id === 'volUp' ? 5 : -5)));
    vol.dispatchEvent(new Event('input')); vol.dispatchEvent(new Event('change'));
    return;
  }
  if (id === 'like') {
    const tid = Q.ids[Q.idx];
    if (!tid) return hkNote('Ничего не играет', true);
    const was = !!L.tracks[tid]?.liked;
    await toggleLike(tid);
    const t = L.tracks[tid];
    if (!t || !!t.liked === was) return; // не сохранилось — окно уже сказало
    return hkNote(t.liked ? `♥ Добавлено в Любимые — ${t.title}` : `Убрано из Любимых — ${t.title}`, true);
  }
  if (id === 'shazam') {
    if (!document.hasFocus()) hkNote('Слушаю, что играет на компьютере…', false, 'Узнать, что играет');
    LN.hotkey = true;
    return startListen('screen');
  }
}
// «Узнать, что играет» по сочетанию: ответ — уведомлением (окно может быть спрятано). Linkbox на время прослушивания
// вставал на паузу — если окно не перед глазами, играет дальше сам (карточка с находкой остаётся в окне)
function hotkeyHeard(r) {
  const t = r.track && (T(r.track.id) || r.track);
  const text = r.state === 'found' && t ? `Это ${trackName(t)}` : r.state === 'silence' ? 'Ничего не слышно' : r.state === 'short' ? 'Слишком коротко'
    : r.state === 'error' ? `Не получилось: ${r.error || 'ошибка'}` : 'Не узнал песню';
  hkNote(text, false, 'Узнать, что играет');
  if (!document.hasFocus() && LN.resume) { LN.resume = false; audio.play().catch(() => { }); }
}

// ── Настройки → Клавиши → «Везде (в любой программе)»: список действий, сочетание можно записать своё ──
let HKS = null, HKREC = null, hkTimer = 0;
const kbdHtml = acc => HOTKEYS.parts(acc).map(x => `<kbd>${esc(x)}</kbd>`).join('+');
function hkState(a, on) {
  if (!on) return '';
  if (!a.acc) return '<small>без сочетания</small>';
  if (a.err === 'busy') return '<small class="hk-bad">занято, выберите другое</small>';
  if (a.err === 'twice') return '<small class="hk-bad">такое же у другого действия</small>';
  return '';
}
// st — что ответил главный процесс (lbx.hotkeysGet); без него — спрашиваем
async function paintHotkeys(box, st) {
  if (!box) return;
  st = st || await lbx.hotkeysGet().catch(() => null);
  if (!st || !box.isConnected) return;
  HKS = st;
  box.classList.toggle('off', !st.on);
  box.innerHTML = st.list.map(a => `<div class="row hk-row" data-row="${a.id}"><div class="lbl">${esc(a.name)}${hkState(a, st.on)}</div>
    <button class="btn hk-key" data-hk="${a.id}" title="Нажмите и задайте своё сочетание">${a.acc ? kbdHtml(a.acc) : '<span class="hk-none">нет</span>'}</button>
    <button class="ib hk-reset" data-hkreset="${a.id}" title="Как было: ${esc(HOTKEYS.pretty(a.def))}"${a.acc === a.def ? ' hidden' : ''}>${icon('repeat')}</button></div>`).join('');
  box.querySelectorAll('[data-hk]').forEach(b => { b.onclick = () => hkRecord(b); });
  box.querySelectorAll('[data-hkreset]').forEach(b => { b.onclick = () => hkSave(b.dataset.hkreset, null); });
}
// Запись: следующее нажатие с Ctrl / Alt / Win — новое сочетание. Esc — отмена, Backspace — без сочетания
function hkRecord(btn) {
  hkStop();
  HKREC = { id: btn.dataset.hk, btn };
  btn.classList.add('rec'); btn.textContent = 'Нажмите сочетание…';
  hkHint('Esc — отмена, Backspace — без сочетания');
  lbx.hotkeysPause(true).catch(() => { }); // иначе нажатие перехватил бы сам Linkbox, и окно его не увидело бы
  window.addEventListener('keydown', hkKey, true);
  window.addEventListener('blur', hkCancel);
  clearTimeout(hkTimer); hkTimer = setTimeout(hkCancel, 15000);
}
function hkHint(text, bad = false) {
  const row = HKREC && HKREC.btn.closest('.hk-row'); if (!row) return;
  let el = row.querySelector('.hk-hint');
  if (!el) { el = document.createElement('small'); el.className = 'hk-hint'; row.querySelector('.lbl').append(el); }
  el.textContent = text; el.classList.toggle('hk-bad', bad);
}
function hkKey(e) {
  if (!HKREC || !HKREC.btn.isConnected) { hkStop(); return; } // ушли из настроек — клавиши больше не держим
  e.preventDefault(); e.stopImmediatePropagation();
  const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
  if (plain && e.key === 'Escape') return hkCancel();
  if (plain && (e.key === 'Backspace' || e.key === 'Delete')) return hkSave(HKREC.id, '');
  const r = HOTKEYS.fromKey(e);
  if (!r) return; // пока только Ctrl / Alt / Shift — ждём клавишу
  if (r.err) return hkHint(r.err, true);
  const other = HKS && HKS.list.find(a => a.id !== HKREC.id && a.acc === r.acc);
  if (other) return hkHint(`Уже у «${other.name}» — выберите другое`, true);
  hkSave(HKREC.id, r.acc);
}
function hkStop() {
  clearTimeout(hkTimer);
  window.removeEventListener('keydown', hkKey, true);
  window.removeEventListener('blur', hkCancel);
  const was = HKREC; HKREC = null;
  return was;
}
async function hkCancel() {
  if (!hkStop()) return;
  const st = await lbx.hotkeysPause(false).catch(() => null);
  paintHotkeys($('#hkList'), st);
}
// acc: новое сочетание, '' — без сочетания, null — как было по умолчанию
async function hkSave(id, acc) {
  hkStop();
  const o = { ...(L.settings.hotkeys || {}) };
  if (acc === null) delete o[id]; else o[id] = acc;
  const clean = HOTKEYS.clean(o);
  L.settings.hotkeys = clean;
  await lbx.setSettings({ hotkeys: clean }).catch(e => toast(errText(e), 'error'));
  const st = await lbx.hotkeysPause(false).catch(() => null);
  paintHotkeys($('#hkList'), st);
  const a = st && st.list.find(x => x.id === id);
  if (a && st.on && a.err === 'busy') toast(`${HOTKEYS.pretty(a.acc)} уже занято другой программой — выберите другое`, 'error');
}
