// Запись звука для «Что играет?» (src/app/listen.js): смешиваем каналы в моно, уменьшаем частоту до 16 кГц
// (усредняя соседние отсчёты — простой фильтр от «призраков» высоких частот) и отдаём кусками по 0,25 с в int16.
class LbxPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0; this.acc = 0; this.n = 0;
    this.out = new Int16Array(4000); this.k = 0;
  }
  process(inputs) {
    const inp = inputs[0];
    if (!inp || !inp.length || !inp[0]) return true;
    const chs = inp.length, len = inp[0].length;
    for (let i = 0; i < len; i++) {
      let v = 0;
      for (let c = 0; c < chs; c++) v += inp[c][i];
      this.acc += v / chs; this.n++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = this.acc / this.n; this.acc = 0; this.n = 0;
        this.out[this.k++] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
        if (this.k === this.out.length) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.out = new Int16Array(4000); this.k = 0; }
      }
    }
    return true;
  }
}
registerProcessor('lbx-pcm', LbxPcm);
