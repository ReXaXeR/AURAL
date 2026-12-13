'use strict';
// Обновления самого Linkbox (main/update.js): раздел в настройках и плашка «Новая версия готова — перезапустить».
let upd = null;

function updBanner(r) {
  if (!r) return;
  let el = $('#updBar');
  if (!el) { el = document.createElement('div'); el.id = 'updBar'; document.body.append(el); }
  el.hidden = false;
  el.innerHTML = `<div class="grow"><b>${r.kind === 'source' ? 'Код Linkbox обновился' : `Linkbox ${esc(r.version)} готов`}</b>
    <small>${r.notes ? esc(r.notes.slice(0, 180)) : 'Новая версия включится после перезапуска'}</small></div>
    <button class="btn primary" data-up="restart">Перезапустить</button><button class="ib" data-up="later" title="Позже">${icon('x')}</button>`;
}
lbx.on('update:status', s => { upd = s; if (view.name === 'settings') renderUpdateInfo(); });
lbx.on('update:ready', r => { if (upd) upd.ready = r; updBanner(r); if (view.name === 'settings') renderUpdateInfo(); });

async function renderUpdateInfo() {
  const el = $('#updInfo'); if (!el) return;
  try { upd = await lbx.updateStatus(); } catch { el.innerHTML = '<small>Не получилось узнать</small>'; return; }
  const s = upd, when = s.lastCheck ? new Date(s.lastCheck).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const btn = s.ready ? `<button class="btn primary" data-up="restart">Перезапустить</button>`
    : `<button class="btn primary" data-up="check"${s.checking ? ' disabled' : ''}>${s.checking ? 'Проверяю…' : 'Проверить обновления'}</button>`;
  const dc = s.devCheck;
  const devNote = dc?.relation === 'newer' ? `Доступна версия ${esc(dc.version)}. Обновите исходники и перезапустите Linkbox.`
    : dc?.relation === 'equal' ? `Выпуск ${esc(dc.version)} совпадает с версией этой копии исходников.`
      : dc?.relation === 'ahead' ? `В этой копии исходников версия ${esc(s.version)} новее официального выпуска ${esc(dc.version)}.`
        : 'Linkbox запущен из исходников. Кнопка сравнит вашу версию с выпуском на GitHub, но не изменит файлы.';
  const note = s.dev ? `${devNote}${s.ready?.kind === 'source' ? ' Код в папке Linkbox изменился после запуска — перезапустите приложение, чтобы применить локальные изменения.' : ''}${when ? ` Проверено ${when}.` : ''}`
    : s.ready ? `Готова версия ${esc(s.ready.version)} — включится после перезапуска.`
      : s.latest ? `Последняя версия — ${esc(s.latest.version)}${when ? `, проверено ${when}` : ''}.`
        : when ? `Проверено ${when}.`
          : 'Linkbox сам проверяет обновления после запуска и раз в 12 часов.';
  // В исходниках проверка только сообщает о выпуске; перезапуск — только явное действие для локально изменённого кода.
  el.innerHTML = `<div class="lbl">Версия ${esc(s.version)}${s.fromUpdate ? ' (установлена обновлением)' : ''}<small>${note}
      ${s.error ? `<br><span class="err">${esc(s.error)}</span>` : ''}</small></div>
    ${btn}${s.dev ? '' : `<button class="btn" data-up="file" title="Пакет .lbu, если прислали файлом">Из файла…</button>`}`;
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-up]'); if (!b) return;
  const a = b.dataset.up;
  if (a === 'later') { $('#updBar').hidden = true; return; }
  if (a === 'restart') { toast('Перезапускаю…'); saveQueue(true); return lbx.restart(); }
  try {
    if (a === 'check') {
      b.disabled = true; b.textContent = 'Проверяю…';
      const s = await lbx.updateCheck();
      if (s.ready && !s.dev) { // обычная установка: пакет уже скачан и поставлен
        toast(`Обновлено до ${s.ready.version} — перезапускаю…`); saveQueue(true);
        setTimeout(() => lbx.restart(), 1200); return;
      }
      if (s.dev) {
        const d = s.devCheck;
        toast(s.error ? `Проверка выпуска не удалась: ${s.error}`
          : d?.relation === 'newer' ? `Есть официальный выпуск ${d.version}; ваши исходники не менялись.`
            : d?.relation === 'ahead' ? `Ваша локальная версия ${s.version} новее официального выпуска ${d.version}.`
              : d?.relation === 'equal' ? `Локальная версия совпадает с выпуском ${d.version}.`
                : 'Проверка завершена.');
      } else toast(`У вас последняя версия (${s.version})`);
    }
    else if (a === 'file') { const s = await lbx.updateFile(); if (s) toast(`Версия ${s.ready.version} установлена — перезапустите Linkbox`); }
  } catch (err) { toast(errText(err), 'error'); }
  renderUpdateInfo();
});
lbx.updateStatus().then(s => { upd = s; if (s.ready) updBanner(s.ready); }).catch(() => { });
