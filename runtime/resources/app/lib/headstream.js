// Начало трека заранее («голова»): навели мышь на песню, она видна в списке или следующая в очереди — первые
// ~320 КБ звука (15–20 с) ложатся в память. Нажали — звук идёт сразу из памяти, а остальное в это время уже
// догружается с сайта (main/stream.js). Через VPN каждый запрос к YouTube — 0,3–1 с; так нажатие их не ждёт.
// Здесь — только то, что не зависит от Electron: что отдать на запрос Range и как склеить голову с остальным.
'use strict';
const HEAD_BYTES = 320 * 1024;
const MAX_HEADS = 24; // ~7,5 МБ памяти

// Что отдать из головы h ({ buf, total, type }) на заголовок Range запроса. null — голова не подходит (перемотка
// дальше начала, неизвестная длина) — тогда запрос идёт на сайт как обычно.
// → { status, start, end, fromHead } : fromHead — весь ответ помещается в голову (сеть не нужна)
function plan(range, h) {
  if (!h || !h.buf || !h.buf.length || !(h.total > 0)) return null;
  const last = h.total - 1;
  if (!range) return { status: 200, start: 0, end: last, fromHead: h.buf.length >= h.total };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!m || m[1] === '') return null; // «последние N байт» — не из головы
  const start = +m[1], end = m[2] === '' ? last : Math.min(+m[2], last);
  if (start !== 0 || end < start) return null;
  return { status: 206, start, end, fromHead: end < h.buf.length };
}

// Заголовки ответа по плану
function headers(h, p) {
  const o = { 'Content-Type': h.type || 'application/octet-stream', 'Content-Length': String(p.end - p.start + 1), 'Accept-Ranges': 'bytes' };
  if (p.status === 206) o['Content-Range'] = `bytes ${p.start}-${p.end}/${h.total}`;
  return o;
}

// Тело ответа: сначала голова, потом остальное — openRest(from, to) → Promise<Response> (сайт, Range from-to).
// Остальное запрашиваем сразу, пока играет голова, а не когда она кончится. Отменили (переключили трек) — обрываем
// и запрос к сайту.
function body(h, p, openRest) {
  const headEnd = Math.min(p.end + 1, h.buf.length);
  const head = h.buf.subarray(p.start, headEnd);
  let rest = null, reader = null, sent = false, got = 0;
  const need = p.end + 1 - headEnd; // сколько байт ждём с сайта
  if (need > 0) { rest = Promise.resolve().then(() => openRest(headEnd, p.end)); rest.catch(() => { }); }
  return new ReadableStream({
    async pull(ctl) {
      if (!sent) { sent = true; ctl.enqueue(new Uint8Array(head)); if (!rest) ctl.close(); return; }
      if (!reader) {
        const r = await rest;
        if (!(r && (r.status === 206 || (r.status === 200 && headEnd === 0)))) { try { r && r.body && r.body.cancel(); } catch { } throw new Error(`Сайт ответил ${r ? r.status : 'пусто'} на продолжение трека`); }
        reader = r.body.getReader();
      }
      const { done, value } = await reader.read();
      if (done) { if (got < need) throw new Error('Продолжение трека оборвалось'); ctl.close(); return; }
      const v = got + value.length > need ? value.subarray(0, need - got) : value; // лишнего не отдаём
      got += v.length; ctl.enqueue(v);
      if (got >= need) { try { reader.cancel(); } catch { } ctl.close(); }
    },
    cancel(why) {
      if (reader) reader.cancel(why).catch(() => { });
      else if (rest) rest.then(r => r && r.body && r.body.cancel()).catch(() => { });
    },
  });
}

// Прочитать из ответа не больше max байт (остальное обрываем) → Buffer
async function readUpTo(res, max = HEAD_BYTES) {
  const rd = res.body.getReader(), parts = [];
  let n = 0;
  try {
    while (n < max) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(Buffer.from(value)); n += value.length;
    }
  } finally { if (n >= max) rd.cancel().catch(() => { }); }
  const b = Buffer.concat(parts);
  return b.length > max ? b.subarray(0, max) : b;
}

// Длина всего файла из ответа на Range: «bytes 0-327679/4123456» → 4123456; 200 — Content-Length
function totalOf(res) {
  const cr = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
  if (cr) return +cr[1];
  return res.status === 200 ? +res.headers.get('content-length') || 0 : 0;
}

// Голова от этого источника? Запись могли сменить («Выбрать другую»): в памяти начало прежней — играть её нельзя.
// url — адрес страницы, с которого качалась голова (main/stream.js warmHead)
const forSource = (h, url) => !!h && !!url && h.url === url;

// Хранилище голов: id → { buf, total, type, url, d, until }; самые старые уходят, просроченные не отдаются
class Heads {
  constructor(max = MAX_HEADS) { this.max = max; this.m = new Map(); }
  get(id, now = Date.now()) { const h = this.m.get(id); if (h && h.until > now) return h; if (h) this.m.delete(id); return null; }
  set(id, h) { this.m.delete(id); this.m.set(id, h); while (this.m.size > this.max) this.m.delete(this.m.keys().next().value); }
  drop(id) { this.m.delete(id); }
  dropIf(id, h) { if (this.m.get(id) === h) this.m.delete(id); } // только эту: на её месте могла лечь новая
  dropUrl(url) { for (const [k, h] of this.m) if (h.d && h.d.url === url) this.m.delete(k); }
  get size() { return this.m.size; }
}

module.exports = { HEAD_BYTES, MAX_HEADS, plan, headers, body, readUpTo, totalOf, forSource, Heads };
