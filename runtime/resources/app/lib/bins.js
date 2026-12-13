// Где лежат внешние программы. Сначала — своя копия в bin/ (в сборке для Windows там ffmpeg.exe),
// потом — системная из PATH (Linux: ffmpeg из пакетов).
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
// Папки со своими программами: рядом с кодом; в папке установленной программы (LBX_BASE — когда код обновился
// и лежит отдельно, см. main/update.js); в resources сборки
const BIN_DIRS = [...new Set([ROOT, process.env.LBX_BASE, process.resourcesPath, process.resourcesPath && path.join(process.resourcesPath, 'app')]
  .filter(Boolean).map(d => path.join(d, 'bin')))];
const exeName = name => (WIN ? name + '.exe' : name);
// Своя копия программы (или null)
function ownBin(name) { return BIN_DIRS.map(d => path.join(d, exeName(name))).find(p => fs.existsSync(p)) || null; }
// Своя копия, иначе — просто имя (ищется в PATH)
function bin(name) { return ownBin(name) || exeName(name); }
// Своя копия или найденная в PATH и запускаемая (или null)
function findBin(name, extra = []) {
  const c = [ownBin(name), ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => path.join(d, exeName(name))), ...extra].filter(Boolean);
  return c.find(p => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) || null;
}
const FFMPEG = bin('ffmpeg');

const timeoutText = ms => `не уложился в ${Math.round(ms / 1000)} с — остановил`;

// Длительность звукового файла в секундах (0 — не удалось). ffmpeg -i без выхода печатает «Duration: 00:03:21.50»
function durationOf(file) {
  return new Promise(res => {
    let err = '';
    const p = CP.apply(spawn(FFMPEG, ['-hide_banner', '-i', file], { windowsHide: true }));
    p.stderr.on('data', d => { err += d; if (err.length > 1e5) p.kill(); });
    p.on('error', () => res(0));
    p.on('close', () => {
      const m = err.match(/Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/);
      res(m ? Math.round(+m[1] * 3600 + +m[2] * 60 + +m[3]) : 0);
    });
  });
}

module.exports = { bin, ownBin, findBin, FFMPEG, durationOf, BIN_DIRS };
