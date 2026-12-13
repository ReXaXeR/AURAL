'use strict';
// Плеер: очередь, следующий/предыдущий, кроссфейд, события звука, громкость, кнопки плеера, медиаклавиши.
// ── Воспроизведение ──
// qGen — номер очереди: включили другой плейлист — ответы, запрошенные для прежней (волна догрузилась, таймер
// пропуска после ошибки), к новой уже не применяются
let qGen = 0;
function playList(ids, start = 0, ctx = null) {
  qGen++;
  Q.base = [...ids]; Q.ctx = ctx; Q.waveIds = new Set(ctx === 'mywave' ? ids : []);
  if (Q.shuffle) { const first = ids[start]; Q.ids = [first, ...shuffled(ids.filter((_, i) => i !== start))]; Q.idx = 0; }
  else { Q.ids = [...ids]; Q.idx = start; }
  load(true);
}
const shuffled = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0;[a[i], a[j]] = [a[j], a[i]]; } return a; };

let playedMarked = false, xfading = false, xfTimer = 0;
// Хочет ли слушатель, чтобы играло: трек включили или нажали ▶ — да, ⏸ — нет. По paused после ошибки этого не понять:
// Chromium ставит паузу сам, ещё до события error, а потом присылает и событие pause (замер 0.6.7 на Windows)
let wantPlay = false;
// ⏸ запоминаем в самом вызове (кнопка, медиаклавиши, трей, горячие клавиши, «Узнать, что играет»): после ошибки элемент
// уже стоит, и pause() события pause не даёт — ⏸ во время ожидания повтора не сработал бы, и повтор включил бы звук
for (const el of audioEls) { const pause = el.pause; el.pause = function () { if (this === audio) wantPlay = false; return pause.call(this); }; }
// Можно ли включить трек сейчас: он есть (не удалён), доступен, а без интернета — скачан
const playableNow = t => !!t && !t._gone && (netOnline ? !isBad(t) : isAvail(t));
// Каждое включение трека — свой адрес (сеанс): главный процесс отдаёт все куски одного включения из одного источника
// (main/stream.js sessions), а ответы и ошибки прежнего включения к новому не применяются (trackFailed). Повтор
// после ошибки — тоже новый сеанс: тот же адрес Chromium после ошибки не запрашивает заново, а сразу отвечает ею
const SRC_PAGE = Math.random().toString(36).slice(2, 7); // окно перезагрузили — номера сеансов не совпадут с прежними
let srcN = 0;
const trackSrc = id => `lbx://app/track/${id}?s=${SRC_PAGE}${++srcN}`;
const sidOf = src => { try { return new URL(src).searchParams.get('s') || ''; } catch { return ''; } };
// Плавный переход: уходящий трек (xfOld) доигрывает во втором плеере. Переход кончился или его прервали (пауза,
// другой трек) — уходящий стоп. Раньше пауза посреди перехода останавливала только новый, а старый звучал дальше
let xfOld = null;
function endCrossfade() {
  clearTimeout(xfTimer); xfTimer = 0;
  const old = xfOld; xfOld = null;
  const was = xfading; xfading = false;
  if (was && old && old !== audio) { old.pause(); old.removeAttribute('src'); old.load(); }
  return was;
}
function load(autoplay, { quiet = false } = {}) {
  const ok = playableNow;
  if (!ok(T(Q.ids[Q.idx]))) {
    // Без интернета — ближайший скачанный трек дальше по очереди; недоступные (нет замены) — пропускаем
    const j = Q.ids.findIndex((id, i) => i > Q.idx && ok(T(id)));
    const k = j >= 0 ? j : Q.ids.findIndex(id => ok(T(id)));
    if (k < 0) { if (!quiet) toast(netOnline ? 'В очереди только недоступные треки — см. «Недоступные» слева' : 'Нет интернета, а в очереди нет скачанных треков'); return false; }
    Q.idx = k;
  }
  const t = T(Q.ids[Q.idx]); if (!t) return;
  // Обычное переключение: второй плеер (если шёл кроссфейд) глушим
  endCrossfade();
  const other = audioEls[1 - FX.cur];
  if (other.getAttribute('src')) { other.pause(); other.removeAttribute('src'); other.load(); }
  FX.fade(FX.cur, 1, 0); FX.fade(1 - FX.cur, 0, 0);
  applyLoud(FX.cur, t);
  audio.src = trackSrc(t.id);
  if (autoplay) audio.play().catch(() => { });
  afterSwitch(t);
  if (!autoplay) $('#bPlay').classList.remove('wait');
  return true;
}
function nextIndex() {
  if (Q.repeat === 'one') return -1;
  if (Q.idx < Q.ids.length - 1) return Q.idx + 1;
  return Q.repeat === 'all' && Q.ids.length > 1 ? 0 : -1;
}
// Следующий для плавного перехода — тот же, что выбрал бы обычный (load): удалённые, недоступные и (без сети)
// нескачанные пропускаем. Раньше брали просто следующий: удалённый из библиотеки трек ронял переход
// посередине (T(id) → undefined), очередь уже была переключена на пустой второй плеер, и музыка молча вставала
function crossfadeIndex() {
  let i = nextIndex();
  for (let k = 0; i >= 0 && k < Q.ids.length; k++) {
    if (i !== Q.idx && playableNow(T(Q.ids[i]))) return i;
    i = i + 1 < Q.ids.length ? i + 1 : Q.repeat === 'all' ? 0 : -1;
    if (i === Q.idx) return -1; // обошли всю очередь
  }
  return -1;
}
// Кроссфейд: следующий трек стартует во втором плеере, громкости плавно меняются местами
function crossfadeNext(cf) {
  const ni = crossfadeIndex(); if (ni < 0) return; // играть дальше нечего — трек доиграет, дальше обычный переход (next)
  xfading = true;
  const old = audio, oi = FX.cur, n = 1 - oi;
  xfOld = old;
  Q.idx = ni; FX.cur = n; audio = audioEls[n];
  const t = T(Q.ids[Q.idx]);
  FX.fade(n, 0, 0);
  applyLoud(n, t);
  audio.src = trackSrc(t.id); audio.play().catch(() => { });
  FX.fade(n, 1, cf, true); FX.fade(oi, 0, cf, true);
  xfTimer = setTimeout(endCrossfade, cf * 1000 + 300);
  afterSwitch(t);
}
// Выравнивание громкости: каждый трек — к −14 LUFS (как у Spotify). Громкость трека считает главный процесс
// (main/loudness.js) по файлу или кэшу; пока не посчитана — играет как есть, а когда посчитается — плавно подстроится
const LOUD_TARGET = -14;
const loudDb = t => (fxCur.normalize && t && typeof t.lufs === 'number' ? Math.max(-15, Math.min(6, LOUD_TARGET - t.lufs)) : 0);
function applyLoud(i, t) {
  FX.setLoud(i, loudDb(t), 0);
  if (fxCur.normalize && t && typeof t.lufs !== 'number' && !t.loudAsked) {
    t.loudAsked = true;
    lbx.loudness(t.id).then(v => { if (typeof v === 'number') { t.lufs = v; loudChanged(t.id); } }).catch(() => { });
  }
}
// Громкость трека стала известна (или выравнивание включили/выключили) — плавно подстраиваем то, что играет
function loudChanged(id) {
  const t = T(Q.ids[Q.idx]);
  if (t && (!id || t.id === id)) FX.setLoud(FX.cur, loudDb(t), id ? 4 : 0.4);
}
FX.onApply = () => loudChanged();
function afterSwitch(t) {
  playedMarked = false;
  netTry = { id: t.id, n: 0 }; // новое включение — и повторы после обрыва заново (а не остаток от прошлого раза)
  listenStart(t.id);
  saveQueue();
  hist.push(t.id); if (hist.length > 300) hist.shift();
  $('#bPlay').classList.add('wait');
  renderNow(); renderQueue(); highlightNow(); pushNow();
  if (!$('#nowView').hidden) openNow();
  pickCoverColor(t.thumb); // цвет обложки: логотип — всегда, кнопки и подложки — с «Цветом от обложки»
  updateBg();
  setMediaMeta(t);
  // текст (и перевод, если включён) этого и следующего трека — заранее: открыть можно сразу (main/lyrics.js)
  lbx.lyricsPrefetch([t.id, Q.ids[Q.idx + 1]].filter(Boolean)).catch(() => { });
}
// Название и обложка для медиаклавиш и виджета системы (MPRIS в KDE, панель Windows). Обложку окно берёт своим путём
// (lbx://app/thumb — её хранит главный процесс) и отдаёт как blob: — картинку прямо с сайта окно не загружает (CSP,
// main/window.js), а адрес lbx: сюда не принимается (только http(s), data:, blob:)
let artBlob = '';
function setMediaMeta(t) {
  if (!('mediaSession' in navigator)) return;
  const meta = art => new MediaMetadata({ title: t.title, artist: t.artist || '', album: t.album || '', artwork: art ? [{ src: art, sizes: '512x512' }] : [] });
  navigator.mediaSession.metadata = meta('');
  if (!t.thumb) return;
  fetch(thumb(t.thumb)).then(r => (r.ok ? r.blob() : null)).then(b => {
    if (!b || !b.size || T(Q.ids[Q.idx])?.id !== t.id) return;
    const old = artBlob;
    artBlob = URL.createObjectURL(b);
    navigator.mediaSession.metadata = meta(artBlob);
    if (old) setTimeout(() => URL.revokeObjectURL(old), 5000);
  }).catch(() => { });
}
// auto — сам (трек доиграл или не включился), а не кнопкой. afterError — не включился: «повтор трека» его не повторяет
// (раньше он включал тот же сломанный трек снова), а идёт дальше. play — включать ли следующий: не включился трек,
// стоявший на паузе (очередь после запуска), — следующий только готовим, без звука
function next(auto = false, { afterError = false, play = true } = {}) {
  if (!Q.ids.length) return;
  if (auto && Q.repeat === 'one' && !afterError) { audio.currentTime = 0; audio.play(); return; }
  if (Q.idx < Q.ids.length - 1) Q.idx++;
  else if (Q.repeat === 'all') Q.idx = 0;
  else if (waveOn()) { // очередь кончилась — продолжаем похожими
    const gen = qGen, at=Q.idx;
    waveExtend().then(ok => {
      if(Q.idx!==at||!waveOn())return;
      if (gen !== qGen) return; // пока подбиралось, включили другое — его не трогаем
      if (ok && Q.idx < Q.ids.length - 1) { Q.idx++; load(play); }
      else if(!afterError && Q.ids.some(id=>playableNow(T(id)))) {
        Q.idx=0;load(play);
      } else audio.pause();
    });
    return;
  } else if (!auto) Q.idx = 0;
  else { audio.pause(); return; }
  load(play);
}
// Звук трека сменили («Выбрать другую»), пока он в плеере, — включаем заново; играть ли — как хотел слушатель. По paused
// нельзя: трек не включился — паузу поставил сам Chromium, и выбранная взамен запись тоже не заиграла бы
function reloadIfCurrent(id) { if (Q.ids[Q.idx] === id) load(wantPlay); }
function prev() {
  if (audio.currentTime > 3 || Q.idx <= 0) { audio.currentTime = 0; return; }
  Q.idx--; load(true);
}
function toggle() {
  if (!audio.src) { const ids = viewList(); if (ids.length) playList(ids, 0); return; }
  audio.paused ? audio.play() : audio.pause();
}
function setShuffle(on) {
  Q.shuffle = on;
  const cur = Q.ids[Q.idx];
  if (cur) {
    if (on) { Q.ids = [cur, ...shuffled(Q.base.filter((_,i) => i !== Q.idx))]; Q.idx = 0; }
    else { Q.ids = [...Q.base]; Q.idx = Math.max(0, Q.ids.indexOf(cur)); }
  }
  $('#bShuffle').classList.toggle('on', on); renderQueue(); saveQueue();
}
// Q.base — очередь без перемешивания (к ней возвращается кнопка «перемешать»). Без перемешивания base и есть очередь
function syncBase(removedId) {
  if (!Q.shuffle) Q.base = [...Q.ids];
  else if (removedId && !Q.ids.includes(removedId)) { const k = Q.base.indexOf(removedId); if (k >= 0) Q.base.splice(k, 1); }
}
function playNext(id) {
  const ids = [].concat(id);
  if (!Q.ids.length) return playList(ids, 0);
  // уже стоит дальше в очереди — переносим вперёд, а не добавляем вторую копию
  const set = new Set(ids), cur = Q.ids[Q.idx];
  Q.ids = Q.ids.filter((x, i) => i <= Q.idx || !set.has(x));
  Q.ids.splice(Q.idx + 1, 0, ...ids);
  if (Q.shuffle) { Q.base = Q.base.filter(x => !set.has(x) || x === cur); const at = Q.base.indexOf(cur); Q.base.splice(at < 0 ? Q.base.length : at + 1, 0, ...ids); } // и повтор того, что играет, — тоже
  else syncBase();
  renderQueue(); saveQueue(); toast(ids.length > 1 ? `${tracksWord(ids.length)} сыграют следующими` : 'Сыграет следующим');
}
function enqueue(id) {
  const ids = [].concat(id);
  if (!Q.ids.length) return playList(ids, 0);
  Q.ids.push(...ids); if (Q.shuffle) Q.base.push(...ids); else syncBase();
  renderQueue(); saveQueue(); toast(ids.length > 1 ? `В очередь: ${tracksWord(ids.length)}` : 'Добавлено в очередь');
}
// Треки удалили из библиотеки (здесь или на телефоне): из очереди их убираем, играющий доигрывает. Его карточка
// остаётся среди временных с отметкой _gone: «Сейчас играет» его не теряет, а сохранённая очередь не стирается
// целиком (раньше saveQueue видел «играть нечего» и удалял её), после перезапуска — со следующего. old — прежние
// карточки, если библиотеку уже перечитали
function dropFromQueue(ids, old = null) {
  const gone = new Set(ids);
  if (!gone.size || !Q.ids.length) return;
  const cur = Q.ids[Q.idx];
  if (cur && gone.has(cur)) { const t = T(cur) || (old && old[cur]); if (t) tmp.set(cur, { ...t, _gone: true }); }
  const before = Q.ids.slice(0, Q.idx).filter(id => !gone.has(id)).length;
  Q.ids = Q.ids.filter((id, i) => i === Q.idx || !gone.has(id));
  Q.idx = Math.min(before, Math.max(0, Q.ids.length - 1));
  Q.base = Q.base.filter(id => id === cur || !gone.has(id));
  renderQueue(); saveQueue();
}
function removeFromQueue(i) {
  if (i === Q.idx || i < 0 || i >= Q.ids.length) return;
  const [id] = Q.ids.splice(i, 1);
  if (i < Q.idx) Q.idx--;
  syncBase(id); renderQueue(); saveQueue();
}
// Перетаскивание в очереди: from → место перед элементом to (индексы до перемещения); только в «Дальше»
function moveInQueue(from, to) {
  if (from === Q.idx || from < 0 || from >= Q.ids.length) return;
  to = Math.max(Q.idx + 1, Math.min(Q.ids.length, to));
  if (to === from || to === from + 1) return;
  const [id] = Q.ids.splice(from, 1);
  let ci = Q.idx; if (from < ci) ci--;
  const at = to > from ? to - 1 : to;
  Q.ids.splice(at, 0, id); if (at <= ci) ci++;
  Q.idx = ci;
  syncBase(); renderQueue(); saveQueue();
}

function renderNow() {
  const t = T(Q.ids[Q.idx]);
  $('#npTitle').textContent = t ? t.title : 'Ничего не играет';
  $('#npArtist').innerHTML = t ? (t.artist ? artistLinks(t.artist, 'al') : esc(t.source || '')) + (fxIsNeutral(fxCur) ? '' : esc(` · ${fxLabel(fxCur)}`)) : 'Вставьте ссылку сверху';
  $('#npCover').style.backgroundImage = t?.thumb ? `url('${thumb(t.thumb)}')` : '';
  const liked = !!(t && L.tracks[t.id]?.liked);
  $('#npLike').classList.toggle('liked', liked);
  $('#npLike').innerHTML = icon(liked ? 'heart-f' : 'heart');
  document.title = t ? `${t.title} — Linkbox` : 'Linkbox';
  if (!t && (coverRaw || coverAccent)) pickCoverColor(null); // ничего не играет — логотип и оформление без цвета обложки
}
function highlightNow() {
  const cur = Q.ids[Q.idx], sel = cur ? `#view .tr[data-id="${cur}"], #preview .tr[data-id="${cur}"]` : null;
  const setIc = (el, n) => { const b = el.querySelector('.pi'); if (b && b.dataset.ic !== n) { b.dataset.ic = n; b.innerHTML = icon(n); } };
  document.querySelectorAll('#view .tr.now, #preview .tr.now').forEach(el => { if (el.dataset.id !== cur) { el.classList.remove('now'); setIc(el, 'play'); } });
  if (sel) document.querySelectorAll(sel).forEach(el => { el.classList.add('now'); setIc(el, audio.paused ? 'play' : 'pause'); });
}
function renderQueue() {
  if ($('#queue').hidden) return;
  const row = (id, i) => { const t = T(id); if (!t) return ''; return `<div class="tr${i === Q.idx ? ' now' : ''}" data-qi="${i}" data-id="${esc(id)}"${i > Q.idx ? ' draggable="true"' : ''}>
    <div class="t-main"><div class="t-cover" style="background-image:url('${thumb(t.thumb)}')"></div><div class="t-text"><div class="t-title">${Q.waveIds.has(id) ? '<span class="q-wave" title="Подобрано волной">≈</span>' : ''}${esc(t.title)}</div><div class="t-artist">${esc(t.artist || '')}</div></div></div>
    ${i === Q.idx ? '' : `<button class="ib" data-a="qrm" title="Убрать">${icon('x')}</button>`}</div>`; };
  const up = Q.ids.slice(Q.idx + 1);
  $('#qList').innerHTML = Q.idx < 0 ? '<div class="empty">Очередь пуста</div>'
    : `<div class="q-sec">Сейчас</div>${row(Q.ids[Q.idx], Q.idx)}<div class="q-sec">Дальше · ${up.length}</div>${up.map((id, k) => row(id, Q.idx + 1 + k)).join('')}`;
}

// ── Медиаклавиши / виджет KDE (MPRIS делает сам Chromium по mediaSession) и трей ──
function msState() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.playbackState = audio.src ? (audio.paused ? 'paused' : 'playing') : 'none';
  if (isFinite(audio.duration) && audio.duration > 0) {
    try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime, audio.duration) }); } catch { }
  }
}
// Что играет — в главный процесс: трей, Discord (время — с учётом скорости из эффектов)
function pushNow() {
  const t = T(Q.ids[Q.idx]), rate = audio.playbackRate || 1;
  const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (t?.duration || 0);
  lbx.now({ id: t?.id || '', title: t?.title || '', artist: t?.artist || '', album: t?.album || '', thumb: t?.thumb || '', url: t?.url || '',
    dur: dur / rate, pos: (audio.currentTime || 0) / rate, playing: !!t && !audio.paused, has: !!t });
}
lbx.on('cmd', c => {
  if (c === 'toggle') toggle(); else if (c === 'next') next(); else if (c === 'prev') prev();
  else if (c === 'like' && Q.ids[Q.idx]) toggleLike(Q.ids[Q.idx]);
  else if (c === 'layout') layoutEdit(); // трей → «Изменить раскладку»
});

// ── События плеера ──
const seek = $('#seek'), vol = $('#vol');
let seeking = false;
const paint = el => el.style.setProperty('--v', (el.value - el.min) / (el.max - el.min) * 100 + '%');
on('timeupdate', () => {
  listenTick();
  if (Date.now() - qSavedAt > 5000) saveQueue(true);
  if (!document.hidden) { // окно в трее или свёрнуто (идёт игра) — ползунок и время не перерисовываем
    if (!seeking && audio.duration) { seek.value = audio.currentTime / audio.duration * 1000; paint(seek); }
    $('#tCur').textContent = fmt(audio.currentTime);
  }
  const cf = fxCur.crossfade;
  if (cf && !xfading && audio.duration && !audio.paused && (audio.duration - audio.currentTime) / (audio.playbackRate || 1) <= cf && audio.duration > cf * 3) crossfadeNext(cf);
  const id = Q.ids[Q.idx];
  if (!playedMarked && L.tracks[id] && (audio.currentTime > 30 || audio.currentTime > audio.duration / 2)) {
    playedMarked = true; lbx.played(id); L.tracks[id].plays = (L.tracks[id].plays || 0) + 1;
  }
});
on('durationchange', () => {
  $('#tDur').textContent = fmt(audio.duration);
  // Трек без длительности (так бывает у списков SoundCloud) — запоминаем её, раз уж звук открыт
  const t = L.tracks[Q.ids[Q.idx]], d = Math.round(audio.duration);
  if (t && !t.duration && Number.isFinite(d) && d > 0 && !t.parent) { t.duration = d; lbx.updateTrack(t.id, { duration: d }); patchRow(t.id); }
});
on('playing', () => {
  $('#bPlay').classList.remove('wait');
  // следующие два трека готовим заранее (второй — чуть позже, чтобы не мешать первому); следующий — целиком в кэш
  const nx = Q.ids[Q.idx + 1], nx2 = Q.ids[Q.idx + 2]; if (nx) lbx.prefetch(nx, false, true); if (nx2) setTimeout(() => { if (Q.ids[Q.idx + 2] === nx2) lbx.prefetch(nx2); }, 4000);
  if (waveOn() && Q.repeat === 'off' && Q.ids.length - Q.idx - 1 <= 2) waveExtend(); // волна подкидывает заранее
});
on('waiting', () => $('#bPlay').classList.add('wait'));
on('play', () => { wantPlay = true; $('#bPlay').innerHTML = icon('pause'); highlightNow(); pushNow(); msState(); });
on('pause', () => {
  // пауза из-за ошибки трека (её ставит сам Chromium) — не решение слушателя: ни намерение, ни плавный переход не трогаем
  if (!audio.error) {
    wantPlay = false;
    // пауза посреди плавного перехода — стоят оба трека (откуда бы ни пришла: кнопка, медиаклавиши, трей, Shazam)
    if (endCrossfade()) { FX.fade(FX.cur, 1, 0); FX.fade(1 - FX.cur, 0, 0); }
  }
  listenTick(); LS.last = 0; saveQueue(true); $('#bPlay').innerHTML = icon('play'); highlightNow(); pushNow(); msState();
});
on('durationchange', () => { msState(); pushNow(); }); on('ratechange', () => { msState(); pushNow(); }); on('seeked', () => { msState(); pushNow(); });
on('ended', () => { listenTick(); const id = LS.id; listenFlush(); LS.id = id; next(true); }); // при «повторять один» счёт идёт заново
// Трек не включился — следующий; но если подряд не включились три (сайт не отвечает, нет сети) — останавливаемся,
// а не пролистываем всю очередь. Почему не включился, присылает главный процесс (main/window.js, track:error): связь
// пропала на секунду (VPN переподключался, DNS не ответил) — тот же трек ещё раз через 2 с, с того же места, а не
// следующий: ему сеть тоже нужна. Так же — звук оборвался посреди песни сетевой ошибкой. Раньше на это выскакивали
// две красные надписи сразу и трек пропускался. Повторов на трек — не больше одного при включении и двух посреди
// песни (счёт не сбрасывается, когда трек заиграл: иначе трек, который каждый раз рвётся на одном месте, крутился бы вечно)
let errRow = 0, trackErr = null, netTry = { id: '', n: 0 };
lbx.on('track:error', d => { trackErr = d && { ...d, at: Date.now() }; });
on('playing', () => { errRow = 0; });
on('ended', () => { netTry = { id: '', n: 0 }; });
on('error', () => {
  $('#bPlay').classList.remove('wait');
  if (!audio.src || !Q.ids.length) return;
  const el = audio, s = { at: Q.idx, id: Q.ids[Q.idx], gen: qGen, el, src: el.src, pos: el.currentTime, code: el.error ? el.error.code : 0 };
  // записка «почему» идёт отдельно от самого ответа — даём ей чуть дойти
  setTimeout(() => trackFailed(s), 150);
});
// Ошибка — того самого включения, что сейчас в плеере: не переключили трек, не включили его же заново (тогда у элемента
// уже другой адрес-сеанс), не начали другую очередь. Иначе ответ на старую ошибку ломал бы новое включение
const stillThis = s => s.gen === qGen && Q.idx === s.at && Q.ids[Q.idx] === s.id && s.el === audio && s.el.src === s.src;
// Есть куда идти после сломанного трека (повтор очереди из одного трека — некуда: был бы тот же)
const hasNext = () => Q.idx < Q.ids.length - 1 || (Q.repeat === 'all' && Q.ids.length > 1) || waveOn();
function trackFailed(s) {
  if (!stillThis(s)) return; // уже переключили сами
  const { id, el, pos, code } = s;
  const why = trackErr && trackErr.id === id && (!trackErr.sid || trackErr.sid === sidOf(s.src)) && Date.now() - trackErr.at < 60e3 ? trackErr : null;
  trackErr = null;
  const net = why ? why.net : code === 2; // 2 — MEDIA_ERR_NETWORK: поток оборвался
  if (netTry.id !== id) netTry = { id, n: 0 };
  if (net && netTry.n < (pos > 1 ? 2 : 1)) {
    netTry.n++;
    toast('Нет связи с сайтом — пробую ещё раз…');
    setTimeout(() => {
      if (!stillThis(s)) return;
      // Слушатель хотел музыку — играет дальше. Очередь после запуска стояла на паузе (трек только готовился) — только
      // готовим: раньше повтор включал звук сам. По paused не решить: после ошибки Chromium ставит его сам (wantPlay)
      const play = wantPlay;
      el.src = trackSrc(id);
      const src = el.src;
      // место — только для этого повтора: не удался — обработчик не перемотает следующий трек на том же элементе
      if (pos > 1) el.addEventListener('loadedmetadata', () => {
        if (el === audio && el.src === src && el.duration && pos < el.duration - 1) el.currentTime = pos;
      }, { once: true });
      if (play) el.play().catch(() => { });
    }, 2000);
    return;
  }
  if (++errRow >= 3) { errRow = 0; toast('Три трека подряд не включились — остановил. Проверьте интернет или попробуйте позже', 'error'); return; }
  const t = T(id), name = t && t.title ? `Трек «${t.title}»` : 'Трек';
  let reason = why && why.text ? why.text.replace(/^Не получилось:\s*/, '').slice(0, 120) : net ? 'нет связи с сайтом' : '';
  if (/^[А-ЯЁ][а-яё]/.test(reason)) reason = reason[0].toLowerCase() + reason.slice(1);
  const more = hasNext();
  toast(`${name} ${pos > 1 ? 'оборвался' : 'не включился'}${reason ? ` (${reason})` : ''}${more ? (wantPlay ? '. Включаю следующий' : '. Переключил на следующий') : ''}`, 'error');
  // последний в очереди: с повтором очереди — к первому, в «Моей волне» — к подобранным (next умеет сам); раньше музыка тут
  // вставала. Стоял на паузе — следующий тоже на паузе
  setTimeout(() => { if (stillThis(s) && hasNext()) next(true, { afterError: true, play: wantPlay }); }, 1500);
}
seek.addEventListener('input', () => { seeking = true; paint(seek); if (audio.duration) $('#tCur').textContent = fmt(seek.value / 1000 * audio.duration); });
seek.addEventListener('change', () => { seeking = false; if (audio.duration) audio.currentTime = seek.value / 1000 * audio.duration; });
let muted = false;
const setVol = () => FX.master.gain.setTargetAtTime(muted ? 0 : (vol.value / 100) ** 2, FX.ctx.currentTime, 0.02);
vol.addEventListener('input', () => { muted = false; setVol(); paint(vol); $('#bMute').innerHTML = icon(+vol.value ? 'vol' : 'mute'); });
vol.addEventListener('change', () => lbx.setSettings({ volume: vol.value / 100 }));
$('#bMute').onclick = () => { muted = !muted; setVol(); $('#bMute').innerHTML = icon(muted ? 'mute' : 'vol'); };
$('#bPlay').onclick = toggle;
$('#bNext').onclick = () => next();
$('#bPrev').onclick = prev;
$('#bShuffle').onclick = () => setShuffle(!Q.shuffle);
function renderRepeat() {
  const b = $('#bRepeat'); b.classList.toggle('on', Q.repeat !== 'off'); b.querySelector('b').textContent = Q.repeat === 'one' ? '1' : '';
  b.title = { off: 'Повтор выключен', all: 'Повтор очереди', one: 'Повтор трека' }[Q.repeat];
}
$('#bRepeat').onclick = () => { Q.repeat = { off: 'all', all: 'one', one: 'off' }[Q.repeat]; renderRepeat(); saveQueue(); };
$('#bQueue').onclick = () => { showQueue($('#queue').hidden); L.settings.queueOpen = !$('#queue').hidden; lbx.setSettings({ queueOpen: L.settings.queueOpen }).catch(() => { }); };
// Очередь открыта или нет (кнопка, раскладка, запуск — открыта ли она была в прошлый раз)
function showQueue(on) { $('#queue').hidden = !on; $('#bQueue').classList.toggle('on', !!on); if (on) renderQueue(); applyLayout(); }
$('#qClose').onclick = () => $('#bQueue').click();
$('#npLike').onclick = () => { const id = Q.ids[Q.idx]; if (id) toggleLike(id); };
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => audio.play());
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('nexttrack', () => next());
  ms.setActionHandler('previoustrack', prev);
  ms.setActionHandler('seekto', d => { audio.currentTime = d.seekTime; });
}

// ── Сколько трек реально звучал — для истории (main/history.js). Паузы и перемотка не считаются ──
const LS = { id: null, sec: 0, last: 0 };
function listenTick() {
  const now = performance.now();
  if (LS.id && !audio.paused && LS.last && now - LS.last < 2500) LS.sec += (now - LS.last) / 1000;
  LS.last = audio.paused ? 0 : now;
}
function listenFlush() {
  if (LS.id && LS.sec >= 1) lbx.listened(LS.id, Math.round(LS.sec)).catch(() => { });
  LS.id = null; LS.sec = 0; LS.last = 0;
}
function listenStart(id) { listenTick(); listenFlush(); LS.id = id; }

// ── Очередь и место в треке помнятся после перезапуска ──
const QKEY = 'lbx.queue';
let qTimer = 0, qSavedAt = 0;
function saveQueue(now = false) {
  clearTimeout(qTimer);
  if (!now) { qTimer = setTimeout(() => saveQueue(true), 600); return; }
  qSavedAt = Date.now();
  try {
    // удалённый, но ещё доигрывающий трек (dropFromQueue) не сохраняем: после перезапуска очередь — со следующего
    const keep = id => { const t = T(id); return !!t && !t._gone; };
    let at = Q.idx; while (at < Q.ids.length && !keep(Q.ids[at])) at++;
    if (at >= Q.ids.length) { localStorage.removeItem(QKEY); return; }
    const all = Q.ids.filter(keep), cur = Q.ids.slice(0, at).filter(keep).length;
    // Не больше 3000 — но вместе с тем, что играет: раньше при длинной очереди номер считался по полному списку, а список
    // обрезался, и после перезапуска играл не тот трек
    const from = Math.max(0, Math.min(cur - 500, all.length - 3000));
    const ids = all.slice(from, from + 3000), base = Q.base.filter(keep).slice(0, 3000), idx = cur - from;
    const time = at === Q.idx ? audio.currentTime || 0 : 0;
    // Треки не из библиотеки (волна, подборки) — целиком: после перезапуска их больше нигде нет
    const extra = [...new Set([...ids, ...base])].filter(id => !L.tracks[id] && tmp.has(id)).slice(0, 800).map(id => tmp.get(id));
    localStorage.setItem(QKEY, JSON.stringify({ v: 1, ids, base, idx, shuffle: Q.shuffle, repeat: Q.repeat, ctx: Q.ctx, wave: [...Q.waveIds].slice(0, 3000), time, extra, at: Date.now() }));
  } catch { }
}
async function restoreQueue() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(QKEY) || 'null'); } catch { }
  if (!d || !Array.isArray(d.ids) || !d.ids.length) return false;
  const extra = (d.extra || []).filter(t => t && t.id && !L.tracks[t.id]);
  extra.forEach(t => tmp.set(t.id, t));
  if (extra.length) await lbx.rememberTracks(extra).catch(() => { });
  const cur = d.ids[d.idx];
  // Место — по сохранённому номеру, а не по id: трек в очереди бывает дважды (раньше брался первый из одинаковых, и
  // дальше играло не то). Пропали треки до него — номер сдвигается; пропал он сам — следующий за ним
  const kept = d.ids.map(id => !!T(id));
  Q.ids = d.ids.filter((_, i) => kept[i]); Q.base = (Array.isArray(d.base) ? d.base : d.ids).filter(id => T(id));
  if (!Q.ids.length) return false;
  Q.idx = Math.min(kept.slice(0, Math.max(0, +d.idx || 0)).filter(Boolean).length, Q.ids.length - 1);
  Q.shuffle = !!d.shuffle; Q.repeat = ['off', 'all', 'one'].includes(d.repeat) ? d.repeat : 'off';
  Q.ctx = d.ctx || null; Q.waveIds = new Set(d.wave || []);
  $('#bShuffle').classList.toggle('on', Q.shuffle); renderRepeat();
  const same = Q.ids[Q.idx] === cur;
  if (!load(false, { quiet: true })) { renderNow(); renderQueue(); return false; }
  const t = +d.time || 0;
  if (same && t > 1) {
    const el = audio, src = el.src;
    // то же включение, что восстанавливали: не удалось — обработчик не должен перематывать следующий
    const go = () => { if (el === audio && el.src === src && el.duration && t < el.duration - 3) el.currentTime = t; };
    if (el.readyState >= 1) go(); else el.addEventListener('loadedmetadata', go, { once: true });
  }
  return true;
}
window.addEventListener('beforeunload', () => { listenTick(); listenFlush(); saveQueue(true); });

// Песни на экране, которых нет на диске (исполнитель, альбом, поиск), главный процесс готовит заранее: ищет на YouTube
// и узнаёт ссылку на звук — по нажатию они включаются сразу. Навели мышь на строку — готовим и её
let warmKey = '', warmT = 0, hoverId = '', hoverT = 0;
const needsNet = id => { const t = T(id); return !!t && !t.file && !t.unavail; };
function warmVisible() {
  if (warmT) return;
  warmT = setTimeout(() => {
    warmT = 0;
    if (!netOnline || document.hidden) return;
    const ids = [];
    for (const r of document.querySelectorAll('#main .tr[data-id]')) { const id = r.dataset.id; if (!ids.includes(id) && needsNet(id)) ids.push(id); if (ids.length >= 5) break; }
    const k = ids.join();
    if (!ids.length || k === warmKey) return;
    warmKey = k; lbx.warm(ids);
  }, 600);
}
new MutationObserver(warmVisible).observe($('#main'), { childList: true, subtree: true });
$('#main').addEventListener('mouseover', e => {
  const r = e.target.closest('.tr[data-id], .card[data-id]'); const id = r ? r.dataset.id : '';
  if (id === hoverId) return;
  hoverId = id; clearTimeout(hoverT);
  if (id && netOnline && needsNet(id)) hoverT = setTimeout(() => lbx.prefetch(id, true), 150);
});
