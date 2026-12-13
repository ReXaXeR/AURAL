'use strict';
// Shazam: узнать, что за трек звучит.
// ── Shazam: что за трек звучит ──
// Ролики из соцсетей почти всегда без нормального названия — узнаём сразу
const SOCIAL = /^(TikTok|Instagram|Likee|Kwai|Triller|Snapchat|Facebook|Twitter|Reddit|Pinterest|VK|Rutube|Dzen|YoutubeShorts)/i;
const GENERIC_T = /^(original sound|оригинальный звук|son original|sonido original|som original|suono originale|originalton|звук|sound)\b/i;
const wantsShazam = t => SOCIAL.test(t.source || '') || /\/shorts\/|\/reels?\/|\/clip/.test(t.url || '') || GENERIC_T.test(t.title || '');
const fmtX = v => '×' + v.toFixed(2).replace(/0$/, '').replace('.', ',');

function identifyTrack(id) {
  const t = T(id); if (!t) return;
  closeNow();
  preview = { res: { kind: 'track', name: t.title, tracks: [t] } };
  renderPreview(); $('#main').scrollTop = 0;
  runShazam(id);
}
async function runShazam(id, opts = {}) {
  if (!preview) return;
  const z = preview.shz = { state: 'run', k: 0, n: 0, deep: !!opts.deep, prev: preview.shz };
  renderPreview();
  const stale = () => !preview || preview.shz !== z;
  try {
    const r = await lbx.shazam(id, opts);
    const t = T(id); if (t) t.shazam = r.found ? r.info : { none: true, at: Date.now() };
    if (stale()) return;
    if (!r.found) { preview.shz = { state: 'none', deep: r.deep, acidErr: r.acidErr }; return renderPreview(); }
    [r.track, r.original].forEach(x => { if (x && !L.tracks[x.id]) tmp.set(x.id, x); });
    const done = preview.shz = { state: 'done', ...r, sim: null };
    if (r.deepNone) toast('Трек с другой скоростью не нашёлся — показываю то, что узнал');
    renderPreview();
    const seed = r.original || r.track;
    try {
      const res = await lbx.similar(seed.id);
      res.tracks.forEach(x => { if (!L.tracks[x.id]) tmp.set(x.id, x); });
      if (preview?.shz === done) { done.sim = res.tracks.slice(0, 25); renderPreview(); }
    } catch (e) { if (preview?.shz === done) { done.sim = []; done.simErr = errText(e); renderPreview(); } }
  } catch (e) { if (!stale()) { preview.shz = { state: 'error', err: errText(e) }; renderPreview(); } }
}
function shzStep(z) {
  if (z.stage === 'acoustid') return 'Shazam не узнал — пробую запасной поиск AcoustID…';
  if (!z.n) return 'Подкачиваю звук…';
  const what = z.speed === 1 ? 'слушаю фрагмент' : z.speed < 1 ? `пробую как ускоренный ${fmtX(1 / z.speed)}` : `пробую как замедленный ${fmtX(1 / z.speed)}`;
  return `${what} · попытка ${z.k} из ${z.n}`;
}
lbx.on('shazam:progress', ({ id, k, n, speed, stage }) => {
  const z = preview?.shz; if (!z || z.state !== 'run' || preview.res.tracks[0]?.id !== id) return;
  Object.assign(z, { k, n, speed, stage });
  const el = $('#shzStep'); if (el) el.textContent = shzStep(z);
  const bar = $('#shzBar'); if (bar) bar.style.width = (n ? k / n * 100 : 100) + '%'; // на этапе AcoustID n = 0 — было «NaN%»
});
function shzHtml() {
  const z = preview.shz; if (!z) return '';
  if (z.state === 'run') return `<div class="shz run"><div class="shz-eq"><i></i><i></i><i></i><i></i><i></i></div>
    <div class="grow"><div class="shz-title">${z.deep ? 'Ищу трек в обычной скорости…' : 'Узнаю трек через Shazam…'}</div><div class="shz-sub" id="shzStep">${esc(shzStep(z))}</div>
    <div class="shz-bar"><i id="shzBar" style="width:${z.n ? z.k / z.n * 100 : 0}%"></i></div></div></div>`;
  if (z.state === 'error') return `<div class="shz"><div class="grow"><div class="shz-title">Не получилось узнать трек</div><div class="shz-sub">${esc(z.err)}</div></div><button class="btn" data-a="shzretry">Ещё раз</button></div>`;
  if (z.state === 'none') return `<div class="shz"><div class="grow"><div class="shz-title">Shazam не узнал этот трек</div>
    <div class="shz-sub">Пробовал разные места и поправку скорости (speed up / slowed). Возможно, трек редкий, его нет в базе или музыку перекрывает голос.</div>
    ${z.acidErr ? `<div class="shz-sub">Запасной поиск: ${esc(z.acidErr)}</div>` : acid.fpcalc && acid.key ? '<div class="shz-sub">Запасной поиск AcoustID тоже не нашёл.</div>' : '<div class="shz-sub">Можно включить запасной поиск AcoustID — в Настройках, раздел «Узнавание треков».</div>'}</div>
    <button class="btn" data-a="shzretry">Ещё раз</button></div>`;
  const x = z.track, info = z.info, o = z.original;
  const notes = [];
  if (info.speed !== 1) notes.push(info.speed < 1 ? `В ролике трек ускорен примерно ${fmtX(1 / info.speed)}` : `В ролике трек замедлен примерно до ${fmtX(1 / info.speed)}`);
  if (info.heard) notes.push(`Shazam сначала назвал «${esc(info.heard.artist)} — ${esc(info.heard.title)}» — это перезалив с другой скоростью`);
  const sim = z.sim;
  return `<div class="shz done">
      <div class="shz-cover" style="background-image:url('${thumb(x.thumb)}')"></div>
      <div class="grow shz-info"><div class="pv-kind">${icon('ident')}Это${info.via ? ' · по базе ' + esc(info.via) : ''}</div><div class="shz-title">${esc(x.title)}</div>
        <div class="shz-sub">${esc(x.artist)}${info.album && info.album !== x.title ? ' · ' + esc(info.album) : ''}${info.year ? ' · ' + esc(info.year) : ''}</div>
        ${notes.length ? `<div class="shz-note">${notes.join('<br>')}</div>` : ''}</div>
      <div class="shz-act">
        <button class="btn primary" data-a="shzplay" data-id="${esc(x.id)}">${icon('play')}Слушать</button>
        <button class="btn" data-a="shzadd" data-id="${esc(x.id)}">${icon(L.tracks[x.id] ? 'check' : 'plus')}${L.tracks[x.id] ? 'В библиотеке' : 'В библиотеку'}</button>
        ${info.speed === 1 && !info.heard && !o && !info.via && wantsShazam(preview.res.tracks[0]) ? `<button class="btn" data-a="shzdeep" title="Если в ролике ускоренная или замедленная версия, а Shazam назвал перезалив — найду трек в обычной скорости">Найти оригинал</button>` : ''}
      </div></div>
    ${o ? `<div class="shz-orig">Это версия с изменённой скоростью. Оригинал: <b>${esc(o.artist)} — ${esc(o.title)}</b>
      <button class="btn" data-a="shzplay" data-id="${esc(o.id)}">${icon('play')}Слушать оригинал</button><button class="btn" data-a="shzadd" data-id="${esc(o.id)}">${icon(L.tracks[o.id] ? 'check' : 'plus')}В библиотеку</button></div>` : ''}
    <div class="shz-simhead"><h3>Похожие</h3>${sim?.length ? `<button class="btn" data-a="shzsimplay">${icon('play')}Слушать подборку</button><button class="btn" data-a="shzsimpl">${icon('list')}Сохранить как плейлист</button>` : ''}</div>
    ${sim == null ? '<div class="shz-sub">Подбираю похожие…</div>' : sim.length ? `<div class="pv-list tl shz-list">${sim.map((t, i) => rowHtml(t, i, { inLib: false })).join('')}</div>` : `<div class="shz-sub">${esc(z.simErr || 'Похожих не нашлось')}</div>`}`;
}
async function shzClick(a, btn) {
  const t0 = preview?.res.tracks[0], z = preview?.shz; if (!t0) return;
  const id = btn?.dataset.id;
  if (a === 'shzgo') runShazam(t0.id);
  else if (a === 'shzretry') runShazam(t0.id, { force: true });
  else if (a === 'shzdeep') runShazam(t0.id, { deep: true });
  else if (a === 'shzplay' && id) playList([id, ...(z.sim || []).map(t => t.id)], 0, 'similar');
  else if (a === 'shzadd' && id) { if (L.tracks[id]) return; await ensureInLib(id); renderSide(); renderPreview(); toast('Добавлено в библиотеку'); }
  else if (a === 'shzsimplay' && z.sim?.length) playList([(z.original || z.track).id, ...z.sim.map(t => t.id)], 0, 'similar');
  else if (a === 'shzsimpl' && z.sim?.length) {
    const seed = z.original || z.track;
    const r = await addToLibrary([seed, ...z.sim].map(T).filter(Boolean), { asPlaylist: true, name: `Похоже на «${seed.title}»` });
    if (r.playlist) { toast(`Плейлист «${r.playlist.name}» добавлен`); renderSide(); }
  }
}
