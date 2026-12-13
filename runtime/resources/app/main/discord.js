// Discord: в профиле «Слушает …» — название, исполнитель, обложка, полоска времени и кнопка «Открыть трек».
// Протокол и поведение — lib/discord-rpc.js; здесь — настройки (Application ID вписывают в Настройках) и связь с окном.
'use strict';
const { ipcMain } = require('electron');
const RPC = require('../lib/discord-rpc');
const { settings, send } = require('./core');

const P = new RPC.Presence({
  id: () => settings().discordId,
  enabled: () => settings().discord !== false,
  onStatus: st => send('discord:status', st),
});

ipcMain.on('now', (_e, d) => P.now(d));
ipcMain.handle('discord:status', () => P.status());
ipcMain.handle('discord:reconnect', () => { P.restart(); return P.status(); });
const settingsChanged = () => P.restart();
function start() { if (P.on) setTimeout(() => P.connect(), 3000); }

Object.assign(module.exports, { start, settingsChanged, presence: P });
