'use strict';
// «Что сейчас играет?» — узнать песню по звуку (сама работа — main/listen.js):
//   с компьютера (браузер, игра, видео) и через микрофон.
// Linkbox на это время ставится на паузу, чтобы не слушать самого себя. Окно — #listenBox поверх всего.
const LISTEN_MODES = [
  { k: 'screen', ic: 'screen', t: 'Что играет на компьютере', s: 'в браузере, игре, видео, Discord' },
  { k: 'mic', ic: 'mic', t: 'Через микрофон', s: 'песня рядом: колонка, телефон, радио' },
];
const LN = { sid: 0, mode: '', st: 'idle', sec: 0, limit: 24, level: 0, stage: '', res: null, cap: null, resume: false, drawn: '' };
const lnBox = () => $('#listenBox');

// Кнопка у поля поиска — меню из двух способов
ACT.listenmenu = b => {
  const r = b.getBoundingClientRect(), m = $('#menu');
  m.onclick = null;
  m.innerHTML = `<div class="mi-head">Узнать песню по звуку</div>` + LISTEN_MODES.map(x => `<div class="mi lmode" data-ln="${x.k}">${icon(x.ic)}<span><b>${x.t}</b><small>${x.s}</small></span></div>`).join('');
  m.hidden = false; m.style.transform = ''; m.classList.remove('flip'); menuStamp = performance.now();
  m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = (r.bottom + 6) + 'px';
  m.onclick = e => { const it = e.target.closest('[data-ln]'); if (!it) return; closeMenuSilently(); startListen(it.dataset.ln); };
};
ACT.listen = b => startListen(b.dataset.v);

async function startListen(mode) {
  if (LN.sid && LN.st !== 'res') await cancelListen(false);
  if (!audio.paused) { audio.pause(); LN.resume = true; }
  Object.assign(LN, { sid: 0, mode, st: 'rec', sec: 0, level: 0, stage: 'start', res: null, drawn: '' });
  lnBox().hidden = false; paintBox();
  let r;
  try { r = await lbx.listenStart(mode); }
  catch (e) { return showRes({ state: 'error', error: errText(e) }); }
  LN.sid = r.sid; LN.limit = r.limit; LN.stage = 'record';
  if (r.capture === 'window') {
    try { LN.cap = await capStart(mode, r.sid); }
    catch (e) { lbx.listenCancel(r.sid); LN.sid = 0; return showRes({ state: 'error', error: capError(e, mode) }); }
  }
  paintBox();
}
// Запись в окне: микрофон, а на Windows — и звук компьютера (запись экрана со звуком системы; картинку сразу выкидываем)
async function capStart(mode, sid) {
  let stream;
  if (mode === 'screen') {
    stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    stream.getVideoTracks().forEach(t => t.stop());
    if (!stream.getAudioTracks().length) { stream.getTracks().forEach(t => t.stop()); throw Object.assign(new Error('noaudio'), { name: 'NoAudio' }); }
  } else stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule('pcm-worklet.js');
  const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, 'lbx-pcm'), mute = ctx.createGain();
  mute.gain.value = 0; // ничего не выводим в колонки
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  node.port.onmessage = e => { if (LN.sid === sid) lbx.listenChunk(sid, e.data); };
  return { stop() { node.port.onmessage = null; try { src.disconnect(); node.disconnect(); } catch { } stream.getTracks().forEach(t => t.stop()); ctx.close().catch(() => { }); } };
}
function capError(e, mode) {
  const n = e && e.name;
  if (mode === 'screen') return n === 'NoAudio' ? 'Система не дала записать звук компьютера' : /mac/i.test(navigator.platform) ? 'На macOS звук компьютера записать нельзя — выберите «Через микрофон»' : `Не получилось записать звук компьютера: ${e.message || n}`;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Нет доступа к микрофону — разрешите его для Linkbox в настройках системы (Windows: Параметры → Конфиденциальность → Микрофон)';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Микрофон не найден — подключите его и попробуйте снова';
  if (n === 'NotReadableError') return 'Микрофон занят другой программой';
  return `Микрофон: ${e.message || n}`;
}
function stopCapture() { if (LN.cap) { LN.cap.stop(); LN.cap = null; } }
async function cancelListen(close = true) {
  stopCapture();
  if (LN.sid && LN.st !== 'res') lbx.listenCancel(LN.sid).catch(() => { });
  LN.sid = 0; LN.st = 'idle';
  if (close) { lnBox().hidden = true; if (LN.resume) { LN.resume = false; audio.play().catch(() => { }); } }
}
function showRes(r) {
  stopCapture(); LN.st = 'res'; LN.res = r; paintBox();
  if (LN.hotkey) { LN.hotkey = false; hotkeyHeard(r); } // начали клавишей «везде» (src/app/hotkeys.js) — ответ и уведомлением
}

lbx.on('listen:progress', p => {
  if (p.sid !== LN.sid || LN.st === 'res') return;
  if (p.sec != null) LN.sec = p.sec;
  LN.level = p.level || 0;
  if (p.stage) { if (p.stage !== 'record') { stopCapture(); LN.st = 'work'; } LN.stage = p.stage; }
  paintBox();
});
lbx.on('listen:result', r => {
  if (r.sid !== LN.sid) return;
  if (r.track) remember1(r.track);
  showRes(r);
});

const MODE_T = { screen: 'Звук компьютера', mic: 'Микрофон' };
function paintBox() {
  const el = lnBox(); if (!el || el.hidden) return;
  const key = `${LN.st}|${LN.stage}|${LN.mode}|${LN.res ? LN.res.state : ''}`;
  if (LN.st === 'rec' && LN.drawn === key) return liveBox(); // идёт запись — меняем только уровень и время
  LN.drawn = key;
  const head = `<div class="lb-top"><span class="pv-kind">${icon(LISTEN_MODES.find(m => m.k === LN.mode)?.ic || 'ident')}${MODE_T[LN.mode] || ''}</span><button class="ib" data-a="lnclose" title="Закрыть (Esc)">${icon('x')}</button></div>`;
  let body = '';
  if (LN.st === 'rec') {
    const msg = LN.stage === 'start' ? 'Подключаюсь к звуку…' : LN.mode === 'screen' ? 'Слушаю, что играет на компьютере…' : 'Слушаю микрофон — поднесите его ближе к звуку';
    const sub = 'Узнаю, как только расслышу';
    body = `<div class="lb-orb" id="lbOrb"><i></i><i></i>${icon(LN.mode === 'screen' ? 'screen' : 'mic')}</div>
      <div class="lb-msg">${msg}</div><div class="lb-sub"><span id="lbSec">0</span> с · ${sub}</div>
      <div class="lb-bar"><i id="lbBar"></i></div>
      <div class="lb-act"><button class="btn" data-a="lnstop">Хватит, узнать</button><button class="btn" data-a="lnclose">Отмена</button></div>`;
  } else if (LN.st === 'work') {
    const st = { shazam: 'Сверяю с Shazam…' }[LN.stage] || 'Думаю…';
    body = `<div class="lb-orb busy">${icon('ident')}</div><div class="lb-msg">${st}</div>`;
  } else if (LN.st === 'res') body = resHtml(LN.res);
  el.innerHTML = `<div class="lbox-card">${head}${body}</div>`;
  if (LN.st === 'rec') liveBox();
}
function liveBox() {
  const orb = $('#lbOrb'); if (orb) orb.style.setProperty('--lv', Math.min(1, LN.level * 2.2).toFixed(3));
  const s = $('#lbSec'); if (s) s.textContent = Math.floor(LN.sec);
  const b = $('#lbBar'); if (b) b.style.width = Math.min(100, LN.sec / LN.limit * 100) + '%';
}
function resHtml(r) {
  const again = `<button class="btn" data-a="lnagain">${icon('repeat')}Ещё раз</button>`;
  const fail = (title, text, extra = '') => `<div class="lb-orb off">${icon('ident')}</div><div class="lb-msg">${title}</div><div class="lb-sub">${text}</div>${extra}<div class="lb-act">${again}<button class="btn" data-a="lnclose">Закрыть</button></div>`;
  if (r.state === 'found') {
    const t = T(r.track.id) || r.track, i = r.info || {};
    LISTS['ln'] = [t.id];
    return `<div class="lb-found"><div class="lb-cover" style="background-image:url('${thumb(t.thumb)}')"></div>
      <div class="grow"><div class="pv-kind">${icon('check')}Это</div><div class="lb-title">${esc(t.title)}</div>
        <div class="lb-artist"><a class="t-alink" data-a="lnartist">${esc(t.artist)}</a>${i.album && i.album !== t.title ? ' · ' + esc(i.album) : ''}${i.year ? ' · ' + esc(i.year) : ''}</div></div></div>
      <div class="lb-act"><button class="btn primary" data-a="lnplay">${icon('play')}Слушать</button>
        <button class="btn" data-a="lnadd">${icon(L.tracks[t.id] ? 'check' : 'plus')}${L.tracks[t.id] ? 'В библиотеке' : 'В библиотеку'}</button>
        <button class="btn" data-a="lnsimilar">${icon('wave')}Похожие</button>${again}</div>`;
  }
  if (r.state === 'silence') return fail('Ничего не слышно', LN.mode === 'screen' ? 'Включите песню там, где она играет (и проверьте, что звук не выключен), и попробуйте снова' : 'Микрофон ничего не услышал — проверьте, что он включён и выбран в системе');
  if (r.state === 'short') return fail('Слишком коротко', 'Нужно хотя бы 3–4 секунды звука');
  if (r.state === 'error') return fail('Не получилось', esc(r.error || 'ошибка'));
  return fail('Не узнал', LN.mode === 'mic' ? 'Поднесите микрофон ближе к звуку или сделайте погромче. Если поверх музыки говорят — Shazam может не расслышать' : 'Shazam не нашёл эту запись. Возможно, это редкий трек или ремикс — попробуйте другой кусок песни');
}

ACT.lnclose = () => { LN.hotkey = false; cancelListen(true); };
ACT.lnstop = () => { if (LN.sid) { LN.st = 'work'; LN.stage = 'shazam'; stopCapture(); paintBox(); lbx.listenStop(LN.sid).catch(e => showRes({ state: 'error', error: errText(e) })); } };
ACT.lnagain = () => startListen(LN.mode);
ACT.lnplay = () => { const t = LN.res?.track; if (!t) return; LN.resume = false; cancelListen(true); playList([t.id], 0); };
ACT.lnadd = async b => { const t = LN.res?.track; if (!t || L.tracks[t.id]) return; await ensureInLib(t.id); b.innerHTML = icon('check') + 'В библиотеке'; toast('Добавлено в библиотеку'); };
ACT.lnartist = () => { const t = LN.res?.track; if (!t) return; cancelListen(true); openArtist({ track: t }); };
ACT.lnsimilar = () => { const t = LN.res?.track; if (!t) return; cancelListen(true); showSimilar(t.id); };
// Esc — закрыть; щелчок мимо окна — закрыть, если уже не идёт запись
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !lnBox().hidden) { e.preventDefault(); e.stopImmediatePropagation(); cancelListen(true); } }, true);
lnBox().addEventListener('mousedown', e => { if (e.target === lnBox() && LN.st === 'res') cancelListen(true); });
// Запустили трек из списка находок — окно больше не нужно
on('play', () => { if (!lnBox().hidden && LN.st === 'res') { LN.resume = false; lnBox().hidden = true; } });
