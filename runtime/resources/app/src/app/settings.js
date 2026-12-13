'use strict';
// Экран «Настройки».
// ── Настройки ──
let metricsT = 0;
const portableUI = { busy: false, token: null, preview: null, warning: false };
const portableN = value => Array.isArray(value) ? value.length : Number.isFinite(value) ? value : 0;
const portableLabel = value => { const s = String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim(); return s.length > 72 ? s.slice(0, 71) + '…' : s; };
function portableSettingsHtml() {
  const p = portableUI.preview, s = p?.summary || {}, items = p?.items || {};
  const addedTracks = portableN(s.addedTracks), addedPlaylists = portableN(s.addedPlaylists);
  const examples = [...(Array.isArray(items.tracks) ? items.tracks.slice(0, 4).map(x => [x.title, x.artist].filter(Boolean).join(' — ')) : []), ...(Array.isArray(items.playlists) ? items.playlists.slice(0, 3).map(x => x.name) : [])].map(portableLabel).filter(Boolean).slice(0, 6);
  const conflicts = portableN(s.conflicts), skipped = portableN(s.skippedTracks) + portableN(s.skippedPlaylists);
  return `<div id="portableBox">
    ${portableUI.warning ? `<div class="page-note" role="alert"><b>Перед сохранением</b><br>Файл содержит незашифрованные метаданные библиотеки — названия треков и плейлистов, имена исполнителей, ссылки и отметки «Нравится». Аудиофайлов в нём нет. Сохраняйте файл только в надёжное место.<div class="btns"><button class="btn" id="portableDismiss" ${portableUI.busy ? 'disabled' : ''}>Отмена</button><button class="btn primary" id="portableSave" ${portableUI.busy ? 'disabled' : ''}>${portableUI.busy ? 'Сохраняю…' : 'Сохранить файл'}</button></div></div>` : ''}
    ${p ? `<div class="page-note" aria-live="polite"><b>Предварительный просмотр</b><br>Будет добавлено: треков — ${addedTracks}, плейлистов — ${addedPlaylists}${examples.length ? `<ul>${examples.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}<br>Конфликтов: ${conflicts} · пропусков: ${skipped}. Уже имеющиеся записи не меняются.${p.noop ? '<br>Новых данных нет — библиотека не изменится.' : ''}</div><div class="btns"><button class="btn" id="portableCancel" ${portableUI.busy ? 'disabled' : ''}>Отмена</button>${!p.noop ? `<button class="btn primary" id="portableApply" ${portableUI.busy ? 'disabled' : ''}>${portableUI.busy ? 'Импортирую…' : 'Подтвердить импорт'}</button>` : ''}</div>` : ''}
    <div class="row"><div class="lbl">Экспорт библиотеки<small>Сохранить переносимый файл. В нём только данные, не музыка.</small></div><button class="btn" id="portableExport" ${portableUI.busy ? 'disabled' : ''}>Экспортировать…</button></div>
    <div class="row"><div class="lbl">Импорт библиотеки<small>Сначала проверьте изменения; ничего не добавится без подтверждения.</small></div><button class="btn" id="portableImport" ${portableUI.busy ? 'disabled' : ''}>Выбрать файл…</button></div>
  </div>`;
}
document.addEventListener('click', e => {
  if (!portableUI.token || e.target.closest('#portableBox')) return;
  if (e.target.closest('[data-view],[data-pl],[data-smart]')) {
    const token = portableUI.token; portableUI.token = null; portableUI.preview = null;
    lbx.portableCancel(token).catch(() => false);
  }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !portableUI.token || portableUI.busy) return;
  const token = portableUI.token; portableUI.token = null; portableUI.preview = null;
  lbx.portableCancel(token).catch(() => false);
  if (view.name === 'settings') renderSettings($('#view'));
});
async function renderSettings(v) {
  const s = L.settings;
  lbx.offlineStatus();
  acid = await lbx.acoustidStatus().catch(() => acid);
  if (view.name !== 'settings') return; // пока ждали ответ, ушли на другой экран — его не перезаписываем настройками
  const seg = (key, opts) => `<div class="seg" data-set="${key}">${opts.map(([k, n]) => `<button data-v="${k}" class="${s[key] === k ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  const range = (key, min, max, step, unit = '') => `<input type="range" data-range="${key}" min="${min}" max="${max}" step="${step}" value="${s[key]}"><span class="val" data-val="${key}">${s[key]}${unit}</span>`;
  v.innerHTML = `<div class="set">
    <div class="v-head"><div class="grow"><h1>Настройки</h1></div></div>
    <h2>Оформление</h2>
    <div class="row"><div class="lbl">Тема, цвет, шрифт, фон<small>${esc(lookName())}</small></div><button class="btn" data-a="golook">${icon('palette')}Открыть</button></div>
    <h2 id="setGame">Игры</h2>
    <div class="row"><div class="lbl">Игровой режим<small>Пока играете: без анимаций, визуалов и фона, скачивание и фоновые проверки ждут, Linkbox уступает процессор игре — FPS не проседает. Музыка играет как обычно. Быстро включить — значок Linkbox в трее → «Игровой режим»</small></div>${seg('gameMode', [[true, 'Вкл'], [false, 'Выкл']])}</div>
    <div class="row"><div class="lbl">Без видеокарты<small>В игровом режиме Linkbox совсем не занимает видеопамять и не делит видеокарту с игрой. Начинает действовать после перезапуска Linkbox</small></div>${seg('gameNoGpu', [[true, 'Да'], [false, 'Нет']])}<button class="btn" id="relaunch" hidden>Перезапустить</button></div>
    <div class="row"><div class="lbl">Сейчас Linkbox берёт<small class="metrics" id="metrics">…</small></div></div>
    <h2 id="setOffline">Офлайн и файлы</h2>
    <div class="row"><div class="lbl">Следующий трек — заранее<small>Пока играет трек, следующий (и в «Моей волне») целиком подгружается в кэш — переключение без ожидания. Кэш — ниже</small></div>${seg('preloadNext', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row"><div class="lbl">Всё сразу на диск<small>Каждый трек библиотеки сам скачивается — без интернета доступна вся библиотека. Выключите, чтобы скачивать только лайки и отмеченные плейлисты</small></div>${seg('autoDownload', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row"><div class="lbl">Скачивание<small id="offInfo">${offText()}</small></div><button class="btn" data-a="offpause">${L.settings.offlinePaused ? 'Продолжить' : 'Пауза'}</button></div>
    <div class="row"><div class="lbl">Раскладывать по папкам<small>В папке музыки: <code>Linkbox/Библиотека</code>, <code>Linkbox/Лайки</code>, <code>Linkbox/Плейлисты/&lt;название&gt;</code>. В «Лайках» и «Плейлистах» — ссылки на те же файлы, место на диске не удваивается</small></div>${seg('offlineFolders', [[true, 'Да'], [false, 'Нет']])}<button class="btn" data-a="offopen">Открыть папку</button></div>
    <div class="row"><div class="lbl">Папка музыки<small class="path">${esc(s.musicDir)}</small></div><button class="btn" id="pickDir">Изменить…</button></div>
    <div class="row"><div class="lbl">Кэш онлайн-прослушивания<small id="cacheInfo">…</small></div>${range('cacheLimitMb', 256, 10240, 256, '')}<button class="btn" id="clearCache">Очистить</button></div>
    <div class="row"><div class="lbl">Одинаковые треки<small id="dupInfo">Ищу…</small></div><button class="btn" data-a="godupes">Посмотреть</button></div>
    <h2 id="setPhone">Телефон</h2>
    <div class="row"><div class="lbl">Linkbox на телефоне<small>Откройте адрес ниже в Safari на iPhone (телефон в той же сети Wi-Fi), затем «Поделиться» → «На экран „Домой“». Подключение каждого телефона вы подтверждаете здесь</small></div>${seg('phoneServer', [[true, 'Вкл'], [false, 'Выкл']])}</div>
    <div class="row stack" id="phoneInfo"><small>…</small></div>
    <div class="row"><div class="lbl">Телефон Android — одна библиотека<small>Linkbox для Android связывается с компьютером по QR-коду: библиотека, лайки и плейлисты становятся одинаковыми и дальше синхронизируются сами, когда телефон в той же сети Wi-Fi</small></div><button class="btn" data-a="totransfer">${icon('phone')}Показать QR-код</button></div>
    <h2>Подборки</h2>
    <div class="row"><div class="lbl">Автоволна<small>Когда очередь закончится, дальше пойдут похожие треки (кнопка-волна в плеере, клавиша W)</small></div>${seg('wave', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row" id="relNotifyRow"><div class="lbl">Уведомления о новых релизах<small>${esc(followNote())}</small></div>${seg('releasesNotify', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row"><div class="lbl">Ключ Last.fm<small>Необязательно: добавляет к похожим рекомендации Last.fm. <a href="https://www.last.fm/api/account/create" target="_blank">Получить ключ</a></small></div><input id="lfmKey" value="${esc(s.lastfmKey || '')}" placeholder="API key, 32 символа" spellcheck="false" style="width:270px"></div>
    <h2>Spotify</h2>
    <div class="row"><div class="lbl">Импорт любимых треков и плейлистов<small>Вход в свой аккаунт Spotify, потом выбираете, что перенести в Linkbox</small></div><button class="btn" data-a="gospotify">${icon('import')}Открыть импорт</button></div>
    <h2>Перенос библиотеки</h2>
    ${portableSettingsHtml()}
    <h2>Узнавание треков</h2>
    <div class="row"><div class="lbl">Shazam для роликов<small>Ссылки из TikTok, Instagram, Shorts сразу узнаются: что за трек, оригинал, похожие. У любого трека — меню «…» → «Узнать трек»</small></div>${seg('shazamAuto', [[true, 'Сразу'], [false, 'По кнопке']])}</div>
    <div class="row stack"><div class="lbl">Запасной поиск AcoustID<small>Если Shazam не узнал — ищет по открытой базе MusicBrainz. Подходит для целых треков, а не для обрывков из роликов.<br>
      ${acid.fpcalc ? 'Программа fpcalc найдена.' : `Нужна программа fpcalc: <code>${esc(acid.hint)}</code>`}
      Ключ — бесплатно на <a href="https://acoustid.org/new-application" target="_blank">acoustid.org</a> (вход через Google; любое название приложения).</small></div>
      ${acid.fpcalc ? '' : `<button class="btn" data-copy="${esc(acid.hint)}">Скопировать команду</button>`}
      <input id="acidKey" value="${esc(s.acoustidKey || '')}" placeholder="Ключ AcoustID (из acoustid.org)" spellcheck="false" style="width:260px"></div>
    <h2>Тексты песен</h2>
    <div class="row"><div class="lbl">Перевод на русский<small>Под строками иностранных песен (Google-переводчик)</small></div>${seg('lyricsTranslate', [[true, 'Показывать'], [false, 'Нет']])}</div>
    <div class="row"><div class="lbl">Распознавание слов из звука<small>${whisper.bin ? (whisper.model ? 'Установлено (Whisper large-v3-turbo)' : 'Программа есть; модель (574 МБ) скачается при первом распознавании') : whisper.win ? 'Не найдено. В свежей сборке Linkbox для Windows оно уже есть; иначе положите whisper-cli.exe и все .dll из <a href="https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip">whisper-bin-x64.zip</a> в папку resources\\app\\bin' : `Не установлено. Один раз выполните в терминале: <code>bash ${esc(whisper.script)}</code>`}</small></div>
      ${whisper.bin || whisper.win ? '' : `<button class="btn" data-copy="bash ${esc(whisper.script)}">Скопировать команду</button>`}</div>
    <h2>Звук</h2>
    <div class="row"><div class="lbl">Выравнивать громкость<small>Все треки звучат одинаково громко (как в Spotify): громкость каждого трека считается по файлу, тихие чуть громче, громкие тише. Пока трек играет впервые — подстроится через несколько секунд</small></div>
      <div class="seg" id="loudSeg"><button data-v="1" class="${fxCur.normalize ? 'on' : ''}">Да</button><button data-v="0" class="${fxCur.normalize ? '' : 'on'}">Нет</button></div></div>
    <div class="row"><div class="lbl">Плавный переход между треками<small>Конец трека затихает, а следующий уже набирает громкость — музыка идёт без пауз. Срабатывает, когда трек доигрывает сам</small></div>
      <input type="range" id="xfRange" min="0" max="12" step="1" value="${fxCur.crossfade}"><span class="val" id="xfVal">${fxFmt.crossfade(fxCur.crossfade)}</span></div>
    <h2 id="setDiscord">Discord</h2>
    <div class="row"><div class="lbl">Показывать, что играет<small>В профиле Discord: «Слушает …» — название, исполнитель, обложка, время и кнопка «Открыть трек». Работает, когда Discord запущен на этом компьютере</small></div>${seg('discord', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row stack"><div class="lbl">Application ID<small>Нужен один раз: откройте <a href="https://discord.com/developers/applications" target="_blank">discord.com/developers/applications</a> → «New Application» → название <b>Linkbox</b> (так и будет написано у друзей: «Слушает Linkbox») → скопируйте <b>Application ID</b> и вставьте сюда</small></div>
      <input id="dcId" value="${esc(s.discordId || '')}" placeholder="Например: 1234567890123456789" spellcheck="false" style="width:270px"><small class="dc-st" id="dcSt"></small></div>
    <h2>Окно</h2>
    <div class="row"><div class="lbl">Крестик сворачивает в трей<small>Музыка продолжает играть; выйти — через значок в трее → «Выход»</small></div>${seg('closeToTray', [[true, 'Да'], [false, 'Нет']])}</div>
    <div class="row" id="layRow"><div class="lbl">Раскладка окна<small>${esc(LAYOUT.describe(s.layout))}. Меню — слева, справа или сверху, очередь — слева или справа, плеер — снизу или сверху; ширину и высоту — потянуть за край</small></div><button class="btn" data-a="layedit">Изменить раскладку</button><button class="btn" data-a="layreset"${s.layout ? '' : ' disabled'}>Вернуть как было</button></div>
    <h2 id="setUpdate">Обновления</h2>
    <div class="row stack" id="updInfo"><small>…</small></div>
    <h2>Клавиши</h2>
    <div class="row"><div class="lbl"><kbd>Ctrl</kbd>+<kbd>V</kbd> — добавить ссылку · <kbd>Ctrl</kbd>+<kbd>L</kbd> — поле ссылки · <kbd>Пробел</kbd> — пауза · <kbd>←</kbd><kbd>→</kbd> — перемотка · <kbd>↑</kbd><kbd>↓</kbd> — громкость · <kbd>N</kbd>/<kbd>P</kbd> — трек · <kbd>S</kbd> — перемешать · <kbd>R</kbd> — повтор · <kbd>L</kbd> — лайк · <kbd>Q</kbd> — очередь · <kbd>E</kbd> — эффекты · <kbd>T</kbd> — текст · <kbd>V</kbd> — визуалы (<kbd>F</kbd> — во весь экран) · <kbd>M</kbd> — звук · <kbd>Ctrl</kbd>+клик, <kbd>Shift</kbd>+клик, <kbd>Ctrl</kbd>+<kbd>A</kbd> — выделить несколько треков</div></div>
    <div class="row"><div class="lbl">Везде (в любой программе)<small>Музыка слушается, пока вы в браузере или в игре: сочетания работают, даже когда Linkbox свёрнут или в трее. Нажмите на сочетание, чтобы задать своё</small></div>${seg('hotkeysOn', [[true, 'Вкл'], [false, 'Выкл']])}</div>
    <div class="hk-list" id="hkList"></div>
  </div>`;
  const set = async patch => { Object.assign(L.settings, patch); applySettings(); await lbx.setSettings(patch); };
  const cancelPortable = async () => {
    const token = portableUI.token; portableUI.token = null; portableUI.preview = null;
    if (token) await lbx.portableCancel(token).catch(() => false);
  };
  $('#portableExport').onclick = async () => { if (portableUI.busy) return; await cancelPortable(); portableUI.warning = true; portableUI.preview = null; renderSettings(v); };
  $('#portableDismiss')?.addEventListener('click', () => { if (portableUI.busy) return; portableUI.warning = false; renderSettings(v); });
  $('#portableSave')?.addEventListener('click', async () => {
    if (portableUI.busy || !portableUI.warning) return;
    portableUI.busy = true; renderSettings(v);
    try {
      const r = await lbx.portableExport();
      if (r?.saved === true) toast('Файл библиотеки сохранён');
      else if (r?.saved !== false) toast('Не удалось сохранить файл', 'error');
    } catch (e) { toast(errText(e), 'error'); }
    finally { portableUI.busy = false; portableUI.warning = false; if (view.name === 'settings') renderSettings($('#view')); }
  });
  $('#portableImport').onclick = async () => {
    if (portableUI.busy) return;
    portableUI.busy = true; portableUI.warning = false; await cancelPortable(); renderSettings(v);
    try {
      const r = await lbx.portableOpen();
      if (r == null) return;
      if (!r || !r.token || !r.summary || typeof r.summary !== 'object') throw new Error('Не удалось подготовить предварительный просмотр');
      portableUI.token = r.token; portableUI.preview = r;
      const s = r.summary, count = portableN(s.addedTracks) + portableN(s.addedPlaylists);
      if (!count) { await cancelPortable(); portableUI.preview = { ...r, noop: true }; }
    } catch (e) { await cancelPortable(); portableUI.preview = null; toast(errText(e), 'error'); }
    finally { portableUI.busy = false; if (view.name === 'settings') renderSettings($('#view')); }
  };
  $('#portableCancel')?.addEventListener('click', async () => {
    if (portableUI.busy) return; portableUI.busy = true; await cancelPortable(); portableUI.busy = false;
    if (view.name === 'settings') renderSettings($('#view'));
  });
  $('#portableApply')?.addEventListener('click', async () => {
    if (portableUI.busy || !portableUI.token) return;
    const token = portableUI.token; portableUI.busy = true; renderSettings(v);
    try {
      const result = await lbx.portableApply(token);
      portableUI.token = null;
      if (!result?.applied) { await lbx.portableCancel(token).catch(() => false); throw new Error('Предварительный просмотр устарел. Выберите файл и проверьте его ещё раз.'); }
      portableUI.preview = null;
      L = await lbx.getLibrary(); renderSide(); toast('Импорт завершён');
    } catch (e) { if (portableUI.token === token) { portableUI.token = null; await lbx.portableCancel(token).catch(() => false); } portableUI.preview = null; toast(errText(e), 'error'); }
    finally { portableUI.busy = false; if (view.name === 'settings') render(); }
  });
  v.querySelectorAll('.seg').forEach(g => g.onclick = async e => { const b = e.target.closest('button'); if (!b) return; const val = b.dataset.v === 'true' ? true : b.dataset.v === 'false' ? false : b.dataset.v; await set({ [g.dataset.set]: val }); renderSettings(v); });
  v.querySelectorAll('[data-range]').forEach(r => {
    const k = r.dataset.range; paint(r);
    r.oninput = () => {
      paint(r); const val = +r.value;
      v.querySelector(`[data-val="${k}"]`).textContent = (val / 1024).toFixed(2).replace(/\.?0+$/, '') + ' ГБ';
    };
    r.onchange = () => set({ [k]: +r.value });
    r.oninput();
  });
  $('#acidKey').onchange = async e => { await set({ acoustidKey: e.target.value.trim() }); acid.key = !!e.target.value.trim(); toast(acid.key ? (acid.fpcalc ? 'Ключ AcoustID сохранён — запасной поиск включён' : 'Ключ сохранён; осталось установить fpcalc') : 'AcoustID отключён'); };
  const xr = $('#xfRange');
  xr.oninput = () => { paint(xr); $('#xfVal').textContent = fxFmt.crossfade(+xr.value); };
  xr.onchange = () => fxSet({ ...fxCur, crossfade: +xr.value });
  xr.oninput();
  $('#loudSeg').onclick = e => { const b = e.target.closest('button'); if (!b) return; fxSet({ ...fxCur, normalize: b.dataset.v === '1' }); renderSettings(v); };
  $('#dcId').onchange = async e => {
    const id = e.target.value.replace(/\D/g, '');
    e.target.value = id;
    if (id && !/^\d{15,22}$/.test(id)) return toast('Application ID — это число из 17–20 цифр (Discord Developer Portal → General Information)', 'error');
    await set({ discordId: id }); toast(id ? 'Подключаюсь к Discord…' : 'Discord отключён');
  };
  lbx.discordStatus().then(paintDiscord).catch(() => { });
  $('#lfmKey').onchange = async e => { await set({ lastfmKey: e.target.value.trim() }); toast(e.target.value.trim() ? 'Ключ Last.fm сохранён' : 'Last.fm отключён'); };
  $('#pickDir').onclick = async () => { const d = await lbx.pickDir(); if (d) { await set({ musicDir: d }); renderSettings(v); } };
  $('#clearCache').onclick = async () => { await lbx.clearCache(); toast('Кэш очищен'); showCache(); };
  const showCache = async () => { const b = await lbx.cacheSize(); $('#cacheInfo').textContent = `Сейчас занято ${(b / 1048576).toFixed(0)} МБ из лимита`; };
  showCache();
  // Игровой режим: сколько Linkbox берёт сейчас (раз в 2 с, пока открыты настройки); «Без видеокарты» — после перезапуска
  $('#relaunch').onclick = () => lbx.relaunch();
  const showMetrics = async () => {
    const el = $('#metrics'); if (!el || view.name !== 'settings') return clearInterval(metricsT);
    const m = await lbx.metrics().catch(() => null); if (!m || !$('#metrics')) return;
    const wantGpu = !(L.settings.gameMode && L.settings.gameNoGpu);
    el.innerHTML = `процессор ${String(m.cpu).replace('.', ',')} % · память ${m.memMb} МБ · видеокарта ${m.gpu ? 'используется' : 'не используется'}${m.game ? ' · <span class="game-pill">игровой режим</span>' : ''}`;
    $('#relaunch').hidden = m.gpu === wantGpu;
  };
  clearInterval(metricsT); metricsT = setInterval(showMetrics, 2000); showMetrics();
  const showPhone = async () => {
    const st = await lbx.phoneStatus().catch(() => null), el = $('#phoneInfo'); if (!el || !st) return;
    el.innerHTML = !st.on ? `<small>${st.error ? esc(st.error) : 'Выключено — телефон подключиться не сможет'}</small>`
      : `<div class="lbl">Адрес для Safari на телефоне<small class="path">${st.urls.map(esc).join('<br>') || 'Компьютер не подключён к сети'}</small></div>`
      + (st.devices.length ? st.devices.map(d => `<div class="row"><div class="lbl">${esc(d.name)}${d.sync ? ' · Android' : ''}<small>${d.sync ? 'связан' : 'подключён'} ${new Date(d.added).toLocaleDateString('ru')}${d.syncAt ? ' · синхронизирован ' + new Date(d.syncAt).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.seen ? ' · был ' + new Date(d.seen).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</small></div><button class="btn" data-forget="${esc(d.id)}">${d.sync ? 'Отвязать' : 'Отключить'}</button></div>`).join('')
        : '<small>Подключённых телефонов пока нет</small>');
    el.querySelectorAll('[data-forget]').forEach(b => b.onclick = async () => { await lbx.phoneForget(b.dataset.forget); toast('Телефон отключён'); showPhone(); });
  };
  showPhone();
  refreshDupCount().then(n => { const el = $('#dupInfo'); if (el) el.textContent = n == null ? 'Не получилось проверить' : n ? `${plural(n, 'лишняя копия', 'лишние копии', 'лишних копий')} — одна песня, добавленная по разным ссылкам` : 'Повторов нет'; });
  renderUpdateInfo();
  paintHotkeys($('#hkList'));
}
// Состояние Discord под полем Application ID
function paintDiscord(st) {
  const el = $('#dcSt'); if (!el || !st) return;
  el.textContent = !st.id ? 'Без Application ID не работает' : st.on === false || L.settings.discord === false ? 'Выключено'
    : st.ready ? `Подключено${st.user ? ' — ' + st.user : ''}. Карточка появляется, когда играет музыка` : st.error || 'Подключаюсь…';
  el.classList.toggle('ok', !!st.ready); el.classList.toggle('bad', !st.ready && !!st.error);
}
lbx.on('discord:status', paintDiscord);
