'use strict';
// «Телефон Android»: QR-код с одноразовым адресом. Приложение Linkbox для Android сканирует его («Я» → «Компьютер»),
// связывается с компьютером, и дальше библиотеки (треки, лайки, плейлисты) одинаковые — синхронизируются сами (lib/sync.js).
// Телефон не достучался (компьютер «не отвечает»): адрес можно сменить на другой адрес этого компьютера, на Windows
// окно само проверяет тип сети и брандмауэр (lib/winnet.js) и предлагает исправить, остальное — в подсказках.
const TR = { key: '', timer: null, r: null, net: null, seq: 0 };
function trBox() {
  let el = $('#transferBox');
  if (!el) { el = document.createElement('div'); el.id = 'transferBox'; el.className = 'lbox'; el.hidden = true; document.body.append(el); }
  return el;
}
function trClose() { clearInterval(TR.timer); TR.key = ''; TR.r = null; TR.net = null; TR.seq++; trBox().hidden = true; lbx.phoneTransferEnd().catch(() => { }); }
// Что проверить, если телефон «не отвечает» (пакеты молча пропадают — телефон ждёт, а не получает ошибку)
const TR_HELP = [
  'Телефон и компьютер — в одной сети Wi-Fi: не гостевой и не мобильный интернет.',
  'VPN на телефоне или на компьютере — выключите на время (или разрешите в нём локальную сеть).',
  'Windows: сеть «Частная», и Linkbox разрешён в брандмауэре — это окно проверяет само (на других системах — брандмауэр пускает порт 8790).',
  'У роутера включена изоляция клиентов (AP isolation, бывает в гостевых сетях) — телефону компьютер не виден.',
];
// Предупреждение Windows (lib/winnet.js): сеть «Общественная» или брандмауэр не пускает Linkbox
function trNetHtml(n) {
  if (!n || !['blocked', 'none'].includes(n.fw)) return '';
  const pub = n.cat === 'Public';
  const text = pub ? `Windows считает сеть${n.iface ? ` «${esc(n.iface)}»` : ''} общественной — из неё брандмауэр не пускает телефон к Linkbox.`
    : n.fw === 'blocked' ? 'Брандмауэр Windows не пускает телефон к Linkbox (запрещено правилом).'
      : 'Брандмауэр Windows пока не пускает телефон к Linkbox (не было разрешения).';
  return `<div class="tr-warn"><div>${icon('warn')}${text}</div>
    <button class="btn primary" data-a="trfix">${pub ? 'Сделать сеть частной и разрешить Linkbox' : 'Разрешить Linkbox'}</button>
    <div class="lb-sub">Windows спросит разрешение. ${pub ? 'Частная — для домашней сети; в кафе и других чужих сетях так не делайте.' : 'Разрешение — только для частных (домашних) сетей.'}</div></div>`;
}
function trNetPaint() { const b = $('#trNet'); if (b) b.innerHTML = trNetHtml(TR.net); }
async function trNetCheck() {
  const r = TR.r, seq = TR.seq;
  if (!r || !r.win || !r.url) return;
  const n = await lbx.phoneNetCheck(r.iface).catch(() => null);
  if (seq !== TR.seq) return; // окно закрыли или сменили адрес — ответ уже не о нём
  TR.net = n; trNetPaint();
}
async function trFix() {
  const n = TR.net, b = $('#trNet button');
  if (!n || !b) return;
  b.disabled = true; b.textContent = 'Жду ответа Windows…';
  const res = await lbx.phoneNetFix(n.iface, n.cat === 'Public').catch(e => ({ error: e.message }));
  if (res && res.ok) toast('Готово: телефон может подключиться к Linkbox — отсканируйте QR-код ещё раз');
  else if (res && res.cancelled) toast('Windows не получил разрешения — ничего не изменилось');
  else toast((res && res.error) || 'Не получилось', 'error');
  await trNetCheck();
  if (!TR.net || ['blocked', 'none'].includes(TR.net.fw)) trNetPaint(); // кнопка — снова доступна
}
async function trOpen(ip = '') {
  const el = trBox();
  let r;
  try { r = await lbx.phoneTransfer(ip); } catch (e) { return toast(e.message, 'error'); }
  if (r.error) return toast(r.error, 'error');
  TR.key = r.key; TR.r = r; TR.net = null; TR.seq++;
  const head = `<div class="lb-top"><span class="pv-kind">${icon('phone')}Связать с телефоном Android</span><button class="ib" data-a="trclose" title="Закрыть (Esc)">${icon('x')}</button></div>`;
  const others = (r.ips || []).filter(x => x !== r.ip);
  el.innerHTML = `<div class="lbox-card tr-card">${head}${!r.url ? `<div class="lb-msg">Компьютер не в сети</div><div class="lb-sub">Подключите его к Wi-Fi или кабелем к роутеру — к той же сети, что и телефон</div>`
    : `<div class="tr-qr">${r.svg}</div>
      <div class="lb-msg" id="trMsg">Отсканируйте в Linkbox на телефоне</div>
      <div class="lb-sub" id="trSub">Linkbox для Android → «Я» → «Компьютер» → «Сканировать QR-код». Телефон должен быть в той же сети Wi-Fi. Код действует 10 минут.</div>
      <div class="lb-sub tr-url">${esc(r.url)}</div>
      ${others.length ? `<div class="lb-sub tr-ips">Телефон не подключается? У компьютера есть и другой адрес: ${others.map(x => `<button class="btn" data-a="trip" data-ip="${esc(x)}">${esc(x)}</button>`).join(' ')}</div>` : ''}
      <div id="trNet"></div>
      <details class="tr-help"><summary>Телефон пишет «Компьютер не отвечает»?</summary><ul>${TR_HELP.map(t => `<li>${esc(t)}</li>`).join('')}</ul></details>`}</div>`;
  el.hidden = false;
  clearInterval(TR.timer);
  if (!r.url) return;
  trNetCheck();
  TR.timer = setInterval(async () => {
    const s = await lbx.phoneTransferStatus(TR.key).catch(() => null);
    if (!TR.key || el.hidden) return clearInterval(TR.timer);
    if (!s || !s.left) { $('#trMsg').textContent = 'Код устарел'; $('#trSub').textContent = 'Закройте окно и откройте перенос ещё раз'; return clearInterval(TR.timer); }
    if (s.linked) { $('#trMsg').textContent = 'Телефон связан'; $('#trSub').textContent = 'Библиотеки объединились и дальше будут одинаковыми: добавили трек или лайк в одном месте — он появится и в другом (когда телефон и компьютер в одной сети Wi-Fi)'; }
    else if (s.taken) { $('#trMsg').textContent = `Телефон получил библиотеку: ${plural(s.n, 'трек', 'трека', 'треков')}`; $('#trSub').textContent = 'Дальше — на телефоне: «Связать и объединить»'; }
  }, 1500);
}
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-a]'), a = btn?.dataset.a;
  if (a === 'totransfer') trOpen();
  else if (a === 'trip') trOpen(btn.dataset.ip);
  else if (a === 'trfix') trFix();
  else if (a === 'trclose' || (e.target.id === 'transferBox')) trClose();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#transferBox') && !$('#transferBox').hidden) { e.preventDefault(); e.stopImmediatePropagation(); trClose(); } }, true);
