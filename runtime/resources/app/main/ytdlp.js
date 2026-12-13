// Обновление yt-dlp (он достаёт музыку с сайтов, а сайты часто что-то меняют):
// раз в неделю и сразу (не чаще раза в 6 ч), если ошибки похожи на «сайт поменялся».
'use strict';
const R = require('../lib/resolve');
const { lib, send, S, settings } = require('./core');

let busy = false, suspectAt = 0;
async function updateYtdlp() {
  if (process.env.LBX_CLI || busy || !S.online) return;
  busy = true;
  try {
    const r = await R.selfUpdate();
    lib.setSettings({ ytdlpCheckedAt: Date.now() });
    if (r.updated) { console.log('yt-dlp', r.before, '→', r.version); send('toast', { text: `Загрузчик музыки (yt-dlp) обновлён: ${r.before} → ${r.version}` }); }
    else if (r.error) console.log('yt-dlp update:', r.error);
  } catch (e) { console.error('yt-dlp update', e.message); }
  finally { busy = false; }
}
const SITE_CHANGED = /sign in to confirm|not a bot|nsig|n challenge|signature (extraction|function)|unable to extract|failed to extract|player response|please report this issue/i;
R.onError(e => {
  if (!SITE_CHANGED.test(e.message) || Date.now() - suspectAt < 6 * 3600e3) return;
  suspectAt = Date.now(); updateYtdlp();
});
// раз в неделю — не в игровом режиме (скачивание во время игры), но не реже раза в 2 недели (режим бывает включён всегда);
// «сайт поменялся» — сразу: без этого музыка не играет
const weekly = () => {
  const age = Date.now() - (settings().ytdlpCheckedAt || 0);
  if (age > 7 * 86400e3 && (!require('./game').on() || age > 14 * 86400e3)) updateYtdlp();
};

function start() { setTimeout(weekly, 60e3); setInterval(weekly, 6 * 3600e3); }

Object.assign(module.exports, { updateYtdlp, start });
