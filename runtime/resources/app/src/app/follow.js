'use strict';
// Подписки на исполнителей (как в Spotify): «Подписаться» на странице исполнителя — его новые треки, синглы и альбомы
// приходят уведомлением, а если подписки есть — уведомления только о них (lib/releases.js note). Список — настройка
// follows ({ id в каталоге Deezer, name, pic, at }); сразу после подписки главный процесс проверяет его релизы
// (main/releases.js soon). Подписки видно в «Библиотеке», управлять уведомлениями — в «Настройках → Подборки».
const followList = () => (Array.isArray(L.settings.follows) ? L.settings.follows : []);
const isFollowed = id => !!id && followList().some(f => +f.id === +id);
// Кнопка на странице исполнителя (только у тех, кто есть в каталоге: релизы берутся оттуда)
const followBtnHtml = id => (isFollowed(id)
  ? `<button class="btn follow followed" data-a="artfollow" title="Отписаться — уведомлений о его релизах не будет">${icon('check')}Вы подписаны</button>`
  : `<button class="btn follow" data-a="artfollow" title="Уведомления о его новых треках и альбомах">${icon('plus')}Подписаться</button>`);
async function setFollow(a, on) {
  const id = +a.id;
  if (!id || !a.name) return;
  const was = followList(), list = was.filter(f => +f.id !== id);
  if (on) list.unshift({ id, name: String(a.name), pic: /^https:\/\//.test(a.pic || '') ? a.pic : '', at: Date.now() });
  L.settings.follows = list;
  try { const s = await lbx.setSettings({ follows: list }); if (s && Array.isArray(s.follows)) L.settings.follows = s.follows; }
  catch (e) { L.settings.follows = was; toast(errText(e), 'error'); return false; }
  const off = L.settings.releasesNotify === false; // уведомления выключены — честно: новинки только в ленте
  toast(on ? `Вы подписаны на ${a.name} — ${off ? 'новинки будут в «Вышло новое» на главной (уведомления выключены в настройках)' : 'о новых треках и альбомах придёт уведомление'}` : `Вы отписались от ${a.name}`);
  return true;
}
ACT.artfollow = async b => {
  const a = ART.data && ART.data.artist;
  if (!a || a.web || !a.id) return;
  const on = !isFollowed(a.id);
  if (await setFollow({ id: a.id, name: libName(a.name), pic: pfx(a) || (ART.stats && ART.stats.pic) || '' }, on) && b.isConnected) b.outerHTML = followBtnHtml(a.id);
};
// «Библиотека → Подписки»: круглые карточки, клик — страница исполнителя
function followsHubHtml() {
  const list = followList();
  if (!list.length) return '';
  return `<section class="hs" id="followSec"><div class="hs-head"><div class="grow"><h2>Подписки<span class="cnt">${list.length}</span></h2><small>${L.settings.releasesNotify === false ? 'их новинки — в «Вышло новое» на главной; уведомления выключены в настройках' : 'о новых треках и альбомах этих исполнителей приходят уведомления'}</small></div></div>
    <div class="cards arts">${list.map(f => `<div class="acard" data-a="openartist" data-aid="${+f.id}" data-an="${esc(f.name)}" title="${esc(f.name)}">${f.pic ? `<div class="c-cover round" style="background-image:url('${thumb(f.pic)}')"></div>` : `<div class="c-cover round c-none">${esc(f.name.trim().charAt(0).toUpperCase())}</div>`}<div class="c-title">${esc(f.name)}</div><div class="c-artist">подписка</div></div>`).join('')}</div></section>`;
}
// Подпись в «Настройках → Подборки» и на главной
function followNote() {
  const list = followList();
  if (!list.length) return 'Пока подписок нет — о релизах тех, кого вы слушаете больше всего. Подпишитесь на исполнителя (кнопка на его странице) — и уведомления будут только о его новых треках и альбомах';
  const names = list.slice(0, 3).map(f => f.name).join(', ') + (list.length > 3 ? ` и ещё ${list.length - 3}` : '');
  return `Только от подписок: ${names}. Остальные новинки — в «Вышло новое» на главной, без уведомлений`;
}
