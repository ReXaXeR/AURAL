'use strict';
// Поле ссылки, вставка Ctrl+V и горячие клавиши.
// ── Поле ссылки и горячие клавиши ──
// Подложка под прилипшей панелью (поле ссылки на главной, фильтр в списках) — только когда под ней что-то прокручено
function markStuck() {
  const m = $('#main'), tb = $('#topbar'), vt = $('#vtools');
  tb.classList.toggle('stuck', !tb.hidden && m.scrollTop > 6);
  if (vt) vt.classList.toggle('stuck', vt.getBoundingClientRect().top - m.getBoundingClientRect().top <= 9);
}
$('#main').addEventListener('scroll', markStuck, { passive: true });
// Ссылка — предпросмотр (как раньше), текст — экран поиска (src/app/search.js)
$('#linkForm').onsubmit = e => { e.preventDefault(); const v = $('#linkInput').value; if (isUrlText(v)) submitLink(v); else openSearch(v); };
document.addEventListener('paste', e => {
  if (e.target.closest('input, textarea')) {
    // Вставка ссылки прямо в поле сверху — сразу ищем
    if (e.target.id === 'linkInput') {
      const text = e.clipboardData.getData('text').trim();
      if (/^https?:\/\//.test(text)) { e.preventDefault(); $('#linkInput').value = text; submitLink(text); }
    }
    return;
  }
  const text = e.clipboardData.getData('text').trim(); if (!text) return;
  e.preventDefault(); $('#linkInput').value = text;
  if (isUrlText(text)) submitLink(text); else openSearch(text);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (document.fullscreenElement) { e.preventDefault(); document.exitFullscreen().catch(() => { }); return; }
    if (Date.now() - VZ.fsLeft < 400) return; // этим же Esc окно уже вышло из полноэкранного режима
    if (!$('#menu').hidden) return closeMenu(); if (!$('#nowView').hidden && !e.target.closest('input, textarea')) return closeNow();
    if (selOn() && !e.target.closest('input')) return clearSel();
    if (preview) { preview = null; renderPreview(); } return;
  }
  if (e.target.closest('input, textarea, select')) return;
  // Ctrl+L, Ctrl+K или «/» — в поле поиска
  if ((e.ctrlKey && (e.code === 'KeyL' || e.code === 'KeyK')) || (e.key === '/' && !e.ctrlKey && !e.altKey)) { e.preventDefault(); if ($('#topbar').hidden) { view = { name: 'search' }; filter = ''; closeNow(); render(); } focusSearch(); return; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA' && isListView() && $('#nowView').hidden) { e.preventDefault(); return selectAll(); }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  // Экран поиска: буква — сразу в поле поиска вместо старого запроса, горячие клавиши здесь не срабатывают
  // (раньше «m» выключала звук, если поле было не в фокусе)
  if (e.key.length === 1 && e.key !== ' ' && view.name === 'search' && $('#nowView').hidden) {
    e.preventDefault();
    const i = $('#linkInput'); i.focus(); i.setRangeText(e.key, 0, i.value.length, 'end'); i.dispatchEvent(new Event('input'));
    return;
  }
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight') { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5); }
  else if (e.key === 'ArrowLeft') { audio.currentTime = Math.max(0, audio.currentTime - 5); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); vol.value = Math.min(100, +vol.value + 5); vol.dispatchEvent(new Event('input')); vol.dispatchEvent(new Event('change')); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); vol.value = Math.max(0, +vol.value - 5); vol.dispatchEvent(new Event('input')); vol.dispatchEvent(new Event('change')); }
  else if (k === 'n' || k === 'т') next();
  else if (k === 'p' || k === 'з') prev();
  else if (k === 's' || k === 'ы') $('#bShuffle').click();
  else if (k === 'r' || k === 'к') $('#bRepeat').click();
  else if (k === 'm' || k === 'ь') $('#bMute').click();
  else if (k === 'q' || k === 'й') $('#bQueue').click();
  else if (k === 'e' || k === 'у') $('#bFx').click();
  else if (k === 't' || k === 'е') $('#bLyrics').click();
  else if (k === 'v' || k === 'м') { if ($('#nowView').hidden || VZ.mode !== 'viz') openNow('viz'); else closeNow(); }
  else if ((k === 'f' || k === 'а') && !$('#nowView').hidden && VZ.mode === 'viz') vizFullscreen();
  else if (k === 'w' || k === 'ц') $('#bWave').click();
  else if (k === 'l' || k === 'д') $('#npLike').click();
  else if (k === 'b' || k === 'и') toggleSide();
});
