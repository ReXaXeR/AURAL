// Компьютер — одно из устройств общей библиотеки через тестовое хранилище (прототип, lib/sync-server.js): тот же цикл
// обмена, что у телефона (lib/sync-client.js). Только с переключателем для проверок (main/core.js HUB: LBX_HUB вместе
// с LBX_DATA); адрес хранилища — только http://127.0.0.1:порт. Без переключателя здесь ничего не происходит.
// Запуск сети не ждёт: первая попытка — через 2,5 с, нет связи — ошибка в журнале и попытка позже.
'use strict';
const fs = require('fs');
const C = require('./core');

function start() {
  if (!C.HUB) return null;
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(C.HUB, 'utf8')); } catch (e) { console.log('HUB: не прочитал файл связи —', e.message); return null; }
  if (!cfg || !/^http:\/\/127\.0\.0\.1:\d+$/.test(cfg.url || '') || typeof cfg.token !== 'string' || !cfg.token) { console.log('HUB: нужен адрес http://127.0.0.1:порт и ключ'); return null; }
  const target = () => ({ url: cfg.url, token: cfg.token });
  let last = '';
  const client = require('../lib/sync-client').createClient(C.lib, target, {
    fetch: (u, o) => require('electron').net.fetch(u, o), auth: 'bearer',
    onApplied: res => C.send('lib:remote', res),
    // Для проверок (tools/e2e-hub.mjs): итог каждого обмена — в журнал; ключ сюда не попадает
    onStatus: () => {
      const s = client.st, line = s.busy ? '' : JSON.stringify({ ok: !s.err, mode: s.mode, err: s.err, at: s.at, tracks: C.lib.data.order.length });
      if (line && line !== last) { last = line; console.log('HUB:', line); }
    },
  });
  client.auto();
  return client;
}

module.exports = { client: start() };
