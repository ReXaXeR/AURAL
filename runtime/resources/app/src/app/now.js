'use strict';
// «Сейчас играет»: текст песни, перевод, распознавание слов.
// ── Сейчас играет + текст песни ──
const LY = { id: null, d: null, lines: [], cur: -1, userScroll: 0, raf: 0 };
const lyEl = $('#ly');
// Свой текст правят, только пока редактор на экране. Его заменили (распознали слова из звука, выбрали другой текст) —
// правки больше нет. Раньше отметка оставалась, и текст других треков уже не загружался: играет новый трек, а на
// экране навсегда текст прошлого (и карандаш не открывался)
function lyEditing() { if (LY.editing && !lyEl.querySelector('textarea')) LY.editing = null; return !!LY.editing; }
// mode: 'viz' — визуалы (обложка в плеере, V), 'lyrics' — текст песни (T); без mode — обновить то, что открыто
function openNow(mode) {
  if (mode) VZ.mode = mode;
  const t = T(Q.ids[Q.idx]);
  $('#nowView').hidden = false; $('#bLyrics').classList.toggle('on', VZ.mode === 'lyrics');
  $('#nvCover').style.backgroundImage = t?.thumb ? `url('${thumb(t.thumb)}')` : '';
  $('#nvTitle').textContent = t ? t.title : 'Ничего не играет';
  if (t && t.artist) $('#nvArtist').innerHTML = artistLinks(t.artist, 'al');
  else $('#nvArtist').textContent = t ? (t.source || '') : VZ.mode === 'viz' ? 'Включите трек — и картинка оживёт под музыку' : 'Включите трек — здесь появится текст';
  vizSync();
  if (!t) { LY.id = null; LY.lines = []; nvLine(-1); lyEl.className = 'ly'; lyEl.innerHTML = ''; $('#lySrc').textContent = ''; return; }
  if (LY.id !== t.id) loadLyrics(t.id);
  LY.cur = -2; // пока были визуалы, строки текста не подсвечивались — обновить
  clearTimeout(LY.raf); lyTick();
}
function closeNow() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
  $('#nowView').hidden = true; $('#bLyrics').classList.remove('on'); $('#lySearch').hidden = true; clearTimeout(LY.raf);
  vizSync();
}
async function loadLyrics(id) {
  if (lyEditing()) return; // пишут свой текст — не мешаем; после «Сохранить»/«Отмена» откроется текст того, что играет
  LY.id = id; LY.d = null; LY.cur = -1; LY.tr = null; LY.lines = []; nvLine(-1);
  lyEl.className = 'ly'; lyEl.innerHTML = '<div class="ly-msg">Ищу текст…</div>'; $('#lySrc').textContent = '';
  try { const d = await lbx.lyrics(id); if (LY.id === id) { LY.d = d; renderLyrics(); } }
  catch (e) { if (LY.id === id) { LY.d = { found: false, error: errText(e) }; renderLyrics(); } }
}
function renderLyrics() {
  if (lyEditing()) return; // пишут свой текст — не стираем его (пришёл перевод, нажали «Перевод»); после правки нарисуется
  const d = LY.d; LY.cur = -1; LY.lines = []; nvLine(-1);
  // Тот же трек перерисовывается (пришёл перевод, включили/выключили его) — прокрутку не трогаем: раньше текст
  // уезжал в начало и потом обратно к текущей строке
  const again = LY.shown === LY.id && !!lyEl.querySelector('p'), top = lyEl.scrollTop;
  if (d && !LY.tr && d.tr && d.tr.lines) LY.tr = d.tr;           // перевод, сохранённый вместе с текстом
  const hasText = !!(d && (d.synced || d.plain));
  // Переводятся строки не на русском (d.foreign — сколько их): в русской песне — английский припев. Песня целиком
  // на русском — кнопка остаётся на месте, но неактивна (раньше пропадала, и казалось, что перевод сломался)
  const foreign = d ? (d.foreign ?? (d.isRu ? 0 : 1)) : 0;
  const trOn = !!L.settings.lyricsTranslate && hasText && foreign > 0;
  const trb = $('#lyTr');
  trb.hidden = !hasText; trb.disabled = !foreign; trb.classList.toggle('on', trOn);
  trb.title = foreign ? 'Перевод на русский под строками' : 'Песня на русском — переводить нечего';
  $('#lyAsr').hidden = !whisper.bin;
  $('#lyOff').textContent = fmtOff(d?.offset || 0);
  $('#lyCopy').hidden = !hasText;
  const src = !d?.found ? '' : d.mine ? 'Ваш текст' : d.source === 'whisper' ? 'Распознано из звука — возможны ошибки'
    : `${d.via === 'genius' ? 'Genius' : 'lrclib'} · ${d.artist} — ${d.track}${d.loose ? ' · текст оригинала, без таймкодов' : d.synced ? '' : ' · без таймкодов'}`;
  $('#lySrc').textContent = src + (trOn && LY.tr ? ` · перевод: ${LY.tr.engine}` : trOn ? ' · перевожу…' : '');
  const tr = trOn && LY.tr ? LY.tr.lines : null;
  const line = (tx, i) => `<span class="lo">${esc(tx)}</span>${tr && tr[i] && tr[i] !== tx ? `<span class="lt">${esc(tr[i])}</span>` : ''}`;
  if (d?.synced) {
    LY.lines = d.synced;
    lyEl.className = 'ly synced';
    lyEl.innerHTML = d.synced.map(([tm, tx], i) => `<p data-i="${i}" class="${tx ? '' : 'gap'}">${tx ? line(tx, i) : '♪'}</p>`).join('');
  } else if (d?.plain) {
    lyEl.className = 'ly plain';
    lyEl.innerHTML = d.plain.split('\n').map((l, i) => `<p>${l ? line(l, i) : ''}</p>`).join('');
  } else {
    lyEl.className = 'ly';
    const msg = d?.instrumental ? 'Это инструментал — слов нет' : d?.error ? `Не получилось загрузить текст: ${esc(d.error)}` : 'Текст не нашёлся';
    lyEl.innerHTML = `<div class="ly-msg">${msg}<div class="ly-btns"><button class="btn" data-ly="search">${icon('search')}Найти вручную</button><button class="btn" data-ly="edit">${icon('plus')}Вставить свой</button>
      ${whisper.bin ? `<button class="btn primary" data-ly="asr">${icon('mic')}Распознать из звука</button>` : ''}</div>
      ${whisper.bin || whisper.win ? '' : `<div class="ly-note">Можно распознать слова прямо из песни. Для этого один раз выполните в терминале<br><code>bash ${esc(whisper.script)}</code><br><button class="btn" data-copy="bash ${esc(whisper.script)}">Скопировать команду</button></div>`}</div>`;
  }
  // новый текст — с начала, сразу (без плавной прокрутки через весь старый текст); тот же — где был
  lyEl.scrollTo({ top: again ? top : 0, behavior: 'instant' });
  if (!again) LY.userScroll = 0; // новый текст ведём к текущей строке сразу, даже если старый только что листали
  LY.shown = hasText ? LY.id : null; LY.cur = -2; // подсветить текущую строку заново (строки пересозданы)
  if (trOn && !LY.tr) loadTranslation();
}
async function loadTranslation() {
  const id = LY.id, d0 = LY.d; if (!id || (LY.trBusy === id && LY.trFor === d0)) return;
  LY.trBusy = id; LY.trFor = d0;
  try {
    const tr = await lbx.lyricsTranslate(id);
    if (LY.id !== id || LY.d !== d0) return; // пока переводилось, текст заменили (свой, другой найденный) — не его перевод
    if (tr.ru) { LY.d.isRu = true; LY.d.foreign = 0; } else LY.tr = tr;
    renderLyrics();
  } catch (e) { if (LY.id === id) { $('#lySrc').textContent = 'Перевод не получился'; toast('Перевод: ' + errText(e), 'error'); } }
  finally { if (LY.trBusy === id) LY.trBusy = null; }
}
const ASR_LANGS = [['detect', 'Определить автоматически'], ['ru', 'Русский'], ['en', 'Английский'], ['uk', 'Украинский'], ['ko', 'Корейский'], ['ja', 'Японский'], ['es', 'Испанский'], ['de', 'Немецкий'], ['fr', 'Французский'], ['', 'Отмена']];
async function recognize() {
  const id = LY.id; if (!id) return;
  const lang = await choose('На каком языке поют?', ASR_LANGS); if (!lang) return;
  LY.editing = null; // распознанное встанет вместо редактора
  lyEl.className = 'ly'; lyEl.innerHTML = `<div class="ly-msg"><span id="asrMsg">Готовлю звук…</span><div class="ly-sub">Обычно это занимает около минуты</div></div>`;
  $('#lySrc').textContent = '';
  try {
    const d = await lbx.lyricsTranscribe(id, lang === 'detect' ? '' : lang);
    whisper.model = true;
    if (LY.id === id) { LY.d = d; LY.tr = null; renderLyrics(); }
    toast('Слова распознаны');
  } catch (e) { if (LY.id === id) renderLyrics(); toast(errText(e), 'error'); }
}
lbx.on('asr:progress', ({ id, stage, pct }) => {
  const m = $('#asrMsg'); if (!m || id !== LY.id) return;
  m.textContent = stage === 'model' ? `Скачиваю модель распознавания (574 МБ, один раз)… ${Math.round(pct)}%` : stage === 'prepare' ? 'Готовлю звук…' : `Распознаю слова… ${pct}%`;
});
const fmtOff = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',') + ' с';
// Время в тексте = время в файле × масштаб (для сохранённых версий с другой скоростью) + сдвиг
// Позиция того, что слышно сейчас: звук доходит до наушников на FX.lag() позже, чем его считает плеер
const lyPos = () => Math.max(0, audio.currentTime - (audio.paused ? 0 : FX.lag())) * (LY.d?.scale || 1) + (LY.d?.offset || 0);
function lyTick() {
  clearTimeout(LY.raf); LY.raf = setTimeout(lyTick, 60); // таймер, а не каждый кадр: на мониторе 180 Гц это втрое меньше работы
  const now = Q.ids[Q.idx];
  // Текст — всегда того, что играет: смена трека прошла мимо экрана (ошибка по дороге) — догружаем текст играющего
  if (LY.id !== now) { if (now && T(now) && !lyEditing() && !$('#nowView').hidden) loadLyrics(now); return; }
  if (!LY.lines.length) return;
  const pos = lyPos();
  let lo = 0, hi = LY.lines.length - 1, i = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (LY.lines[m][0] <= pos + 0.15) { i = m; lo = m + 1; } else hi = m - 1; }
  if (i === LY.cur) return;
  LY.cur = i; nvLine(i);
  if (VZ.mode === 'viz') return; // текст скрыт — крутить его незачем
  lyEl.querySelectorAll('p').forEach((p, k) => { p.classList.toggle('cur', k === i); p.classList.toggle('past', k < i); });
  const p = lyEl.children[Math.max(0, i)];
  if (p && Date.now() - LY.userScroll > 3500) lyEl.scrollTo({ top: p.offsetTop - lyEl.clientHeight * 0.38, behavior: 'smooth' });
}
// Листают сами (колёсико, тачпад, палец) — 3,5 с не прокручиваем к текущей строке
for (const ev of ['wheel', 'touchmove']) lyEl.addEventListener(ev, () => { LY.userScroll = Date.now(); }, { passive: true });
lyEl.addEventListener('click', e => {
  const p = e.target.closest('p[data-i]'); if (!p || !LY.lines.length) return;
  const tm = LY.lines[+p.dataset.i][0];
  audio.currentTime = Math.max(0, (tm - (LY.d.offset || 0)) / (LY.d.scale || 1));
  LY.userScroll = 0; if (audio.paused) audio.play();
});
$('#nowView').addEventListener('click', async e => {
  const vm = e.target.closest('[data-viz]')?.dataset.viz;
  if (vm) { L.settings.vizMode = vm; lbx.setSettings({ vizMode: vm }); vizSync(); return; }
  if (e.target.closest('#nvCover') && VZ.mode !== 'viz') return openNow('viz');
  const a = e.target.closest('[data-ly]')?.dataset.ly; if (!a) return;
  if (a === 'close') closeNow();
  else if (a === 'viz' || a === 'lyrics') openNow(a);
  else if (a === 'full') vizFullscreen();
  else if (a === 'off-' || a === 'off+') {
    if (!LY.d) return;
    LY.d.offset = Math.round(((LY.d.offset || 0) + (a === 'off+' ? 0.5 : -0.5)) * 10) / 10;
    $('#lyOff').textContent = fmtOff(LY.d.offset); LY.cur = -2;
    lbx.lyricsOffset(LY.d.key, LY.d.offset);
  } else if (a === 'tr') {
    L.settings.lyricsTranslate = !L.settings.lyricsTranslate; lbx.setSettings({ lyricsTranslate: L.settings.lyricsTranslate }); renderLyrics();
  } else if (a === 'asr') recognize();
  else if (a === 'edit') editLyrics();
  else if (a === 'copy') copyLyrics();
  else if (a === 'edsave' || a === 'edcancel' || a === 'unmine') endEdit(a);
  else if (a === 'similar') { const id = LY.id || Q.ids[Q.idx]; if (id) showSimilar(id); }
  else if (a === 'shazam') { const id = LY.id || Q.ids[Q.idx]; if (id) identifyTrack(id); }
  else if (a === 'search') {
    const f = $('#lySearch'); f.hidden = !f.hidden;
    if (!f.hidden) { const t = T(LY.id); $('#lyQ').value = t ? `${t.artist || ''} ${t.title.replace(/\s*[\[(].*?[\])]/g, '')}`.trim() : ''; $('#lyQ').focus(); $('#lyRes').innerHTML = ''; f.requestSubmit(); }
  }
});
$('#lySearch').onsubmit = async e => {
  e.preventDefault();
  const q = $('#lyQ').value.trim(); if (!q) return;
  $('#lyRes').innerHTML = '<div>Ищу…</div>';
  try {
    const list = await lbx.lyricsSearch(q);
    $('#lyRes').innerHTML = list.length ? list.map(x => `<div data-lid="${esc(x.id)}"><span>${esc(x.artist)} — ${esc(x.track)}</span><small>${fmt(x.duration)} · ${x.synced ? 'с таймкодами' : x.plain ? 'текст' : x.instrumental ? 'инструментал' : '—'}</small></div>`).join('') : '<div>Ничего не нашлось</div>';
  } catch (er) { $('#lyRes').innerHTML = `<div>${esc(errText(er))}</div>`; }
};
$('#lyRes').addEventListener('click', async e => {
  const r = e.target.closest('[data-lid]'); if (!r || !LY.id) return;
  const id0 = LY.id; // пока искали, могли переключить трек — чужой текст на экран не ставим
  try { const d = await lbx.lyricsPick(id0, +r.dataset.lid); if (LY.id !== id0) return; LY.d = d; LY.tr = null; LY.editing = null; $('#lySearch').hidden = true; renderLyrics(); toast('Текст заменён'); }
  catch (er) { toast(errText(er), 'error'); }
});

// Свой текст: поправить найденный или вставить, если не нашёлся. Хранится в треке — уходит и на телефон
const lyStamp = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
function editLyrics() {
  if (!LY.id || lyEditing()) return;
  const d = LY.d || {};
  LY.editing = LY.id; LY.lines = []; nvLine(-1); $('#lySearch').hidden = true;
  lyEl.className = 'ly edit';
  lyEl.innerHTML = `<textarea class="ly-ta" spellcheck="false" placeholder="Вставьте или напишите текст песни"></textarea>
    <div class="ly-edb"><small>${d.synced ? 'В [квадратных скобках] — время строки: по нему строка подсвечивается под музыку. Можно поправить или стереть.' : 'Строки со временем [01:23.45] будут подсвечиваться под музыку.'}</small>
    ${d.mine ? '<button class="btn" data-ly="unmine">Убрать свой</button>' : ''}<button class="btn" data-ly="edcancel">Отмена</button><button class="btn primary" data-ly="edsave">Сохранить</button></div>`;
  const ta = lyEl.querySelector('textarea');
  ta.value = d.synced ? d.synced.map(([tm, tx]) => `[${lyStamp(tm)}]${tx}`).join('\n') : (d.plain || '');
  ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
}
async function endEdit(a) {
  const id = LY.editing; if (!id) return;
  const text = a === 'unmine' ? '' : (lyEl.querySelector('textarea')?.value || '').trim();
  LY.editing = null;
  if (a !== 'edcancel') {
    try { const d = await lbx.lyricsSet(id, text); if (LY.id === id) { LY.d = d; LY.tr = null; } toast(text ? 'Текст сохранён' : 'Свой текст убран'); }
    catch (e) { toast(errText(e), 'error'); }
  }
  const cur = Q.ids[Q.idx];
  if (cur && cur !== id) { LY.id = null; openNow(); } else renderLyrics();
}
function copyLyrics() {
  const t = T(LY.id), d = LY.d; if (!t || !d) return;
  const body = String(d.plain || (d.synced || []).map(l => l[1]).join('\n')).trim(); if (!body) return;
  navigator.clipboard.writeText(`${t.artist ? t.artist + ' — ' : ''}${t.title}\n\n${body}\n`).then(() => toast('Текст скопирован — вставьте его в сообщение'), () => toast('Не получилось скопировать', 'error'));
}
