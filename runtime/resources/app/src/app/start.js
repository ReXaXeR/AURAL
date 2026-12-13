'use strict';
// Старт: загрузить библиотеку и показать первый экран.
// ── Старт ──
// window.lbxReady — для автопроверок (tests/): программа загрузилась
window.lbxReady = (async () => {
  L = await lbx.getLibrary();
  vol.value = Math.round((L.settings.volume ?? .8) * 100); setVol(); paint(vol); paint(seek);
  fxCur = fxFull(L.settings.fx);
  // Выравнивание громкости переделано (LUFS вместо компрессора) — один раз включаем его всем
  if (!L.settings.loudV2) { fxCur.normalize = true; L.settings.fx = fxCur; L.settings.loudV2 = true; lbx.setSettings({ fx: fxCur, loudV2: true }); }
  FX.apply(fxCur); $('#bFx').classList.toggle('on', !fxIsNeutral(fxCur));
  $('#bWave').classList.toggle('on', waveOn());
  lbx.whisperStatus().then(w => { whisper = w; }).catch(() => { });
  lbx.acoustidStatus().then(a => { acid = a; }).catch(() => { });
  lbx.netStatus().then(x => setOnline(x.online)).catch(() => { });
  lbx.offlineStatus();
  applySettings(); render();
  if (L.settings.queueOpen) showQueue(true); // очередь была открыта — открыта и теперь
  lbx.ready().catch(() => { }); // окно работает — обновление считается удачным (main/boot.js)
  await restoreQueue().catch(e => console.warn('очередь не восстановилась', e));
})();
