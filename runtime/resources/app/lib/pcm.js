// Звук для «Что играет?» (main/listen.js): 16 кГц моно int16 — склейка кусков, громкость, WAV для Whisper.
'use strict';
const SR = 16000;

// Куски байтов → отсчёты int16. Поток (parec, ffmpeg) режет где придётся: нечётный байт на стыке переносим
// в следующий кусок — иначе все отсчёты дальше съедут на байт и превратятся в шум
function joiner() {
  let rest = null;
  return chunk => {
    let b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (rest) { b = Buffer.concat([rest, b]); rest = null; }
    if (b.length & 1) { rest = Buffer.from(b.subarray(b.length - 1)); b = b.subarray(0, b.length - 1); }
    if (b.byteOffset & 1) b = Buffer.from(b); // Int16Array — только с чётного места в памяти
    return new Int16Array(b.buffer, b.byteOffset, b.length >> 1);
  };
}

// Громкость кусочка 0…1 (для полоски уровня и чтобы не слать Shazam тишину)
function levelOf(x) {
  let s = 0;
  for (let i = 0; i < x.length; i += 4) s += x[i] * x[i];
  return Math.min(1, Math.sqrt(s / Math.max(1, x.length / 4)) / 6000);
}

// 16 кГц моно int16 → WAV
function wavOf(pcm, sr = SR) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { SR, joiner, levelOf, wavOf };
