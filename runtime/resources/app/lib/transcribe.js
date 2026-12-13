// Распознавание слов из песни: whisper.cpp (whisper-cli) + модель large-v3-turbo → синхронный текст (LRC).
'use strict';
const { spawn } = require('child_process');
const CP = require('./childprio'); // в игровом режиме — ниже обычного
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLrc } = require('./lyrics');

const MODEL = 'ggml-large-v3-turbo-q5_0.bin';
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL}`;
const ROOT = path.join(__dirname, '..');

const whisperBin = () => require('./bins').findBin('whisper-cli');

class Transcriber {
  constructor(modelDir) { this.dir = modelDir; this.model = path.join(modelDir, MODEL); this.busy = null; }
  status() { return { bin: !!whisperBin(), model: fs.existsSync(this.model), modelMb: 574, script: path.join(ROOT, 'tools', 'build-whisper.sh'), win: process.platform === 'win32' }; }

  async downloadModel(onProgress) {
    if (fs.existsSync(this.model)) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const r = await fetch(MODEL_URL);
    if (!r.ok) throw new Error(`Не скачалась модель: ${r.status}`);
    const total = +r.headers.get('content-length') || 574e6;
    const part = this.model + '.part', f = fs.createWriteStream(part);
    let got = 0, last = 0;
    for await (const chunk of r.body) {
      got += chunk.length;
      if (!f.write(chunk)) await new Promise(res => f.once('drain', res));
      const pct = got / total * 100;
      if (pct - last >= 1) { last = pct; onProgress && onProgress(pct); }
    }
    await new Promise((res, rej) => f.end(err => (err ? rej(err) : res())));
    fs.renameSync(part, this.model);
  }

  // src — аудиофайл; lang — 'auto' | 'ru' | 'en' …; onProgress(stage, pct); minLines — меньше строк = «слов не разобрать»
  async run(src, lang, onProgress, { minLines = 2 } = {}) {
    const bin = whisperBin();
    if (!bin) throw Object.assign(new Error('Распознавание ещё не установлено'), { code: 'NO_WHISPER' });
    if (!fs.existsSync(this.model)) await this.downloadModel(p => onProgress('model', p));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lbx-asr-'));
    try {
      onProgress('prepare', 0);
      const wav = path.join(tmp, 'a.wav');
      // Моно 16 кГц, срезаем самый низ (бочка, бас) и верх — голос остаётся
      await exec(require('./bins').FFMPEG, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-af', 'highpass=f=90,lowpass=f=7500', '-c:a', 'pcm_s16le', wav]);
      const out = path.join(tmp, 'out');
      const threads = String(Math.max(2, Math.min(8, os.cpus().length - 2)));
      await exec(bin, ['-m', this.model, '-f', wav, '-l', lang || 'auto', '-t', threads, '-mc', '0', '-ml', '60', '-sow', '-pp', '-olrc', '-of', out],
        line => { const m = line.match(/progress\s*=\s*(\d+)%/); if (m) onProgress('recognize', +m[1]); }, 15 * 60e3);
      const lines = clean(parseLrc(fs.readFileSync(out + '.lrc', 'utf8')));
      if (lines.filter(l => l[1]).length < minLines) throw new Error('Слов не разобрать — возможно, это инструментал или вокал слишком тихий');
      return lines;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
}

// Типичные «галлюцинации» Whisper на музыке и зацикливания
const JUNK = /(субтитр|продолжение следует|dimatorzok|редактор|корректор|amara\.org|thanks for watching|спасибо за просмотр|подписывайтесь|ставьте лайк|♪\s*$|^\s*\[.*\]\s*$|^\s*\(.*\)\s*$)/i;
function clean(lines) {
  const out = [];
  let run = 0;
  for (const [t, raw] of lines) {
    const tx = raw.replace(/\s+/g, ' ').trim();
    if (!tx || JUNK.test(tx)) continue;
    const prev = out[out.length - 1];
    run = prev && prev[1].toLowerCase() === tx.toLowerCase() ? run + 1 : 0;
    if (run >= 3) continue; // одна и та же строка больше 3 раз подряд — зацикливание
    out.push([t, tx]);
  }
  return out;
}

function exec(cmd, args, onLine, timeout = 300e3) {
  return new Promise((resolve, reject) => {
    const p = CP.apply(spawn(cmd, args, { windowsHide: true }));
    let err = '', buf = '';
    const t = setTimeout(() => { p.kill(); reject(new Error('Слишком долго — остановил')); }, timeout);
    const feed = d => {
      buf += d; const parts = buf.split(/\r?\n|\r/); buf = parts.pop();
      for (const l of parts) { if (onLine) onLine(l); err = (err + l + '\n').slice(-4000); }
    };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      // Windows: 0xC0000135 — нет нужной .dll. whisper.cpp для Windows нужен «Microsoft Visual C++ Redistributable»
      if (code === 3221225781 || code === -1073741515) return reject(Object.assign(new Error('Для распознавания нужен пакет Microsoft Visual C++ (бесплатно, от Microsoft): https://aka.ms/vs/17/release/vc_redist.x64.exe — установите и попробуйте снова'), { code: 'NO_VCRT' }));
      code === 0 ? resolve() : reject(new Error(err.trim().split('\n').slice(-2).join(' ').slice(0, 300) || `${path.basename(cmd)}: код ${code}`));
    });
  });
}

module.exports = { Transcriber, whisperBin };
