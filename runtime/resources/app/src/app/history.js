'use strict';
// Экран «История»: сколько и что вы слушали — сегодня, за неделю, месяц, год, всё время (данные — main/history.js).
// Трек засчитывается, если звучал хотя бы 30 секунд (или половину, если он короче минуты).
const HI = { period: 'week', rows: {} };
const PERIODS = [['today', 'Сегодня'], ['week', 'Неделя'], ['month', 'Месяц'], ['year', 'Год'], ['all', 'Всё время']];
const durText = sec => { sec = Math.round(sec || 0); const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h} ч ${m} мин` : m ? `${m} мин` : `${sec} с`; };
const wordOnly = (n, a, b, c) => plural(n, a, b, c).replace(/^\d+ /, '');
const srcOf = u => (/soundcloud/.test(u) ? 'SoundCloud' : /youtu/.test(u) ? 'YouTube' : /spotify/.test(u) ? 'Spotify' : /tiktok/.test(u) ? 'TikTok' : '');

// Трек записи истории: из библиотеки, а если его там уже нет — временный (играет по ссылке или поиском на YouTube)
function histTrack(e) {
  const t = T(e.id); if (t) return t;
  const x = { id: e.id, title: e.t || 'Без названия', artist: e.a || '', album: '', duration: e.d || 0, thumb: e.th || '', url: e.u || '',
    search: e.u ? '' : `${e.a || ''} - ${e.t || ''}`, source: srcOf(e.u || '') || 'История', added: e.at || Date.now(), from: 'history' };
  tmp.set(x.id, x);
  return x;
}
const FMT_HM = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' }), FMT_DM = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' }),
  FMT_DMY = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', year: 'numeric' }); // один на все строки — быстрее
function whenText(ms) {
  const d = new Date(ms), now = new Date(), day = 86400e3;
  const hm = FMT_HM.format(d);
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= d0) return `сегодня ${hm}`;
  if (ms >= d0 - day) return `вчера ${hm}`;
  return `${(d.getFullYear() !== now.getFullYear() ? FMT_DMY : FMT_DM).format(d)} ${hm}`;
}
function hRow(t, i, list, right) {
  return `<div class="hr${Q.ids[Q.idx] === t.id ? ' now' : ''}" data-id="${esc(t.id)}" data-hl="${list}" data-i="${i}" draggable="true">
    <span class="h-n">${i + 1}</span><button class="ib h-play" data-hp="1" title="Слушать">${icon('play')}</button>
    <i class="t-cover" style="background-image:url('${thumb(t.thumb)}')"></i>
    <div class="t-text"><div class="t-title">${esc(t.title)}</div><div class="t-artist">${esc(t.artist || '—')}</div></div>
    <span class="h-right">${right}</span></div>`;
}
function chartHtml(st) {
  const b = st.buckets; if (!b.length) return '';
  const max = Math.max(1, ...b.map(x => x.sec));
  const lab = (x, i) => {
    const d = new Date(x.at);
    if (st.unit === 'hour') return i % 3 === 0 ? String(d.getHours()) : '';
    if (st.unit === 'month') return d.toLocaleDateString('ru', { month: 'short' }).replace('.', '');
    if (b.length <= 7) return d.toLocaleDateString('ru', { weekday: 'short' });
    return b.length <= 14 || d.getDate() === 1 || i % 5 === 0 ? String(d.getDate()) : '';
  };
  const tip = x => {
    const d = new Date(x.at);
    const when = st.unit === 'hour' ? `${d.getHours()}:00–${d.getHours() + 1}:00` : st.unit === 'month' ? d.toLocaleDateString('ru', { month: 'long', year: 'numeric' }) : d.toLocaleDateString('ru', { weekday: 'long', day: 'numeric', month: 'long' });
    return `${when}: ${x.sec ? `${durText(x.sec)}, ${tracksWord(x.plays)}` : 'ничего'}`;
  };
  return `<div class="h-chart">${b.map((x, i) => `<div class="h-bar" title="${esc(tip(x))}"><i style="height:${(x.sec / max * 100).toFixed(1)}%"></i><span>${esc(lab(x, i))}</span></div>`).join('')}</div>`;
}

async function renderHistory(v) {
  v.innerHTML = `<div class="hist"><div class="v-head"><div class="grow"><h1>История</h1><div class="sub" id="hSub">&nbsp;</div></div></div>
    <div class="v-tools"><div class="seg" id="hPeriod">${PERIODS.map(([k, n]) => `<button data-p="${k}" class="${HI.period === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
    <div id="hBody"><div class="empty">Считаю…</div></div></div>`;
  $('#hPeriod').onclick = e => { const b = e.target.closest('[data-p]'); if (b) { HI.period = b.dataset.p; renderHistory(v); } };
  let st, recent;
  try { [st, recent] = await Promise.all([lbx.historyStats(HI.period), lbx.historyRecent(60)]); }
  catch (e) { if ($('#hBody')) $('#hBody').innerHTML = `<div class="empty">Не получилось прочитать историю: ${esc(errText(e))}</div>`; return; }
  if (view.name !== 'history' || !$('#hBody')) return;
  $('#hSub').textContent = st.first
    ? `Ведётся с ${new Date(st.first).toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' })} · трек засчитывается, если звучал хотя бы 30 секунд`
    : 'Трек попадает сюда, если звучал хотя бы 30 секунд';
  if (!st.first) { $('#hBody').innerHTML = `<div class="empty"><h2>Истории пока нет</h2>Послушайте что-нибудь — здесь появится, сколько и что вы слушали</div>`; return; }
  const top = st.topTracks.map(histTrack), rec = recent.map(e => ({ e, t: histTrack(e) }));
  const extra = [...top, ...rec.map(x => x.t)].filter(t => !L.tracks[t.id]);
  if (extra.length) lbx.rememberTracks(extra).catch(() => { });
  HI.rows = { top: top.map(t => t.id), rec: rec.map(x => x.t.id) };
  const n = st.total;
  const tiles = [[durText(n.sec), 'звучала музыка'], [n.plays, wordOnly(n.plays, 'прослушивание', 'прослушивания', 'прослушиваний')],
    [n.tracks, wordOnly(n.tracks, 'разный трек', 'разных трека', 'разных треков')], [n.artists, wordOnly(n.artists, 'исполнитель', 'исполнителя', 'исполнителей')]];
  const amax = Math.max(1, ...st.topArtists.map(a => a.sec));
  $('#hBody').innerHTML = !n.plays ? `<div class="empty">За этот период ничего не звучало</div>
      <h2 class="h-h">Недавно звучало</h2><div class="h-list">${rec.map(({ e, t }, i) => hRow(t, i, 'rec', `${e.src === 'phone' ? 'на телефоне · ' : ''}${whenText(e.at)}`)).join('')}</div>` : `
    <div class="h-tiles">${tiles.map(([b, s]) => `<div class="h-tile"><b>${esc(b)}</b><small>${esc(s)}</small></div>`).join('')}</div>
    ${chartHtml(st)}
    <div class="h-cols">
      <section><h2 class="h-h">Чаще всего</h2><div class="h-list">${top.map((t, i) => hRow(t, i, 'top', `${plural(st.topTracks[i].plays, 'раз', 'раза', 'раз')} · ${durText(st.topTracks[i].sec)}`)).join('')}</div></section>
      <section><h2 class="h-h">Исполнители</h2><div class="h-list">${st.topArtists.map((a, i) => `<div class="hr ar" data-artist="${esc(a.a)}" title="Показать в библиотеке">
        <span class="h-n">${i + 1}</span><div class="t-text"><div class="t-title">${esc(a.a)}</div><div class="h-meter"><i style="width:${(a.sec / amax * 100).toFixed(1)}%"></i></div></div>
        <span class="h-right">${durText(a.sec)} · ${tracksWord(a.tracks)}</span></div>`).join('')}</div></section>
    </div>
    <h2 class="h-h">Недавно звучало</h2><div class="h-list">${rec.map(({ e, t }, i) => hRow(t, i, 'rec', `${e.src === 'phone' ? 'на телефоне · ' : ''}${whenText(e.at)}`)).join('')}</div>`;
}

// Включить из истории: кнопка ▶ или двойной клик — весь список с этого трека; исполнитель — его треки в библиотеке
document.addEventListener('click', e => {
  const ar = e.target.closest('.hist .hr.ar');
  if (ar) { view = { name: 'library' }; filter = ar.dataset.artist; sort = 'added'; render(); $('#main').scrollTop = 0; return; }
  const b = e.target.closest('.hist [data-hp]'); if (!b) return;
  const row = b.closest('.hr'), ids = HI.rows[row.dataset.hl] || [row.dataset.id];
  if (Q.ids[Q.idx] === row.dataset.id) return toggle();
  playList(ids, Math.max(0, +row.dataset.i));
});
document.addEventListener('dblclick', e => {
  const row = e.target.closest('.hist .hr[data-id]'); if (!row || e.target.closest('button')) return;
  playList(HI.rows[row.dataset.hl] || [row.dataset.id], Math.max(0, +row.dataset.i));
});
