// История прослушиваний: файл history.jsonl, по строке на прослушивание:
//   { at — начало (мс), id — трек, s — сколько секунд реально звучал, t — название, a — исполнитель, d — длительность,
//     u — ссылка, th — обложка (чтобы включить из истории и трек не из библиотеки), src — 'pc' | 'phone' }
// Название и исполнитель хранятся прямо в строке — статистика не пропадёт, даже если трек удалят из библиотеки.
// Строки только дописываются в конец (быстро и надёжно); целиком файл переписывается лишь при объединении дублей.
'use strict';
const fs = require('fs');
const path = require('path');

const firstArtist = a => String(a || '').split(/\s*(?:,|&|×| feat\.? | ft\.? )\s*/i)[0].trim();
const pad = n => String(n).padStart(2, '0');
const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const monthKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const hourKey = ms => { const d = new Date(ms); return `${dayKey(ms)} ${pad(d.getHours())}`; };

class History {
  constructor(file) { this.file = file; this.list = null; }

  load() {
    if (this.list) return this.list;
    let text = '';
    try { text = fs.readFileSync(this.file, 'utf8'); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    const list = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { const e = JSON.parse(line); if (e && e.at > 0 && e.id) list.push(e); } catch { /* оборванная строка */ }
    }
    this.list = list.sort((a, b) => a.at - b.at);
    return this.list;
  }

  add({ id, at, s, t = '', a = '', d = 0, u = '', th = '', src = 'pc' }) {
    s = Math.round(+s || 0); at = Math.round(+at || 0); d = Math.round(+d || 0);
    if (!id || !(at > 0) || !(s > 0) || s > 86400) return null;
    const web = x => (/^https?:\/\//.test(x || '') ? String(x).slice(0, 500) : '');
    const e = { at, id: String(id), s, t: String(t).slice(0, 300), a: String(a).slice(0, 200), ...(d > 0 ? { d } : {}), ...(web(u) ? { u: web(u) } : {}), ...(web(th) ? { th: web(th) } : {}), src: src === 'phone' ? 'phone' : 'pc' };
    let list;
    try {
      list = this.load();
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, (this.endsBroken() ? '\n' : '') + JSON.stringify(e) + '\n');
    } catch (err) { require('./warn').warn('history:add', err); return null; }
    list.push(e);
    if (list.length > 1 && list[list.length - 2].at > e.at) list.sort((x, y) => x.at - y.at);
    return e;
  }
  // Последняя строка оборвана (выключили свет посреди записи) — новую начинаем с новой строки, иначе пропадёт и она
  endsBroken() {
    try {
      const fd = fs.openSync(this.file, 'r');
      try {
        const size = fs.fstatSync(fd).size; if (!size) return false;
        const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1);
        return b[0] !== 10;
      } finally { fs.closeSync(fd); }
    } catch { return false; }
  }

  // Треки объединили (дубли) — прослушивания убранных копий переходят к оставленной
  remap(map) {
    let n = 0;
    const updated = this.load().map(e => {
      if (!Object.hasOwn(map, e.id) || !map[e.id] || map[e.id] === e.id) return e;
      n++;
      return { ...e, id: map[e.id] };
    });
    if (n) {
      fs.writeFileSync(this.file + '.tmp', updated.map(e => JSON.stringify(e)).join('\n') + '\n');
      fs.renameSync(this.file + '.tmp', this.file);
      this.list = updated;
    }
    return n;
  }

  recent(n = 50) { return this.load().slice(-n).reverse(); }

  // Статистика за [from, to): всего, по дням (или месяцам), топ треков и исполнителей
  stats({ from = 0, to = Date.now(), top = 10 } = {}) {
    const all = this.load();
    const list = all.filter(e => e.at >= from && e.at < to);
    const first = all.length ? all[0].at : 0;
    const start = Math.max(from, first || to);
    // Сегодня — по часам, до двух месяцев — по дням, дальше — по месяцам
    const unit = from > 0 && to - from <= 86400e3 ? 'hour' : to - start > 62 * 86400e3 ? 'month' : 'day';
    const key = { hour: hourKey, day: dayKey, month: monthKey }[unit];
    // Пустые часы/дни/месяцы тоже показываем — чтобы на графике были провалы
    const buckets = new Map();
    if (list.length || from > 0) {
      const d = new Date(from > 0 ? from : start);
      if (unit === 'hour') d.setMinutes(0, 0, 0); else d.setHours(0, 0, 0, 0);
      if (unit === 'month') d.setDate(1);
      for (let guard = 0; d.getTime() < to && guard < 400; guard++) {
        buckets.set(key(d.getTime()), { key: key(d.getTime()), at: d.getTime(), sec: 0, plays: 0 });
        if (unit === 'month') d.setMonth(d.getMonth() + 1); else if (unit === 'hour') d.setHours(d.getHours() + 1); else d.setDate(d.getDate() + 1);
      }
    }
    const tracks = new Map(), artists = new Map();
    let sec = 0;
    for (const e of list) {
      sec += e.s;
      const b = buckets.get(key(e.at)); if (b) { b.sec += e.s; b.plays++; }
      const tr = tracks.get(e.id) || { id: e.id, t: e.t, a: e.a, u: '', th: '', plays: 0, sec: 0, last: 0 };
      tr.plays++; tr.sec += e.s; if (e.at >= tr.last) { tr.last = e.at; tr.t = e.t || tr.t; tr.a = e.a || tr.a; tr.u = e.u || tr.u; tr.th = e.th || tr.th; }
      tracks.set(e.id, tr);
      const an = firstArtist(e.a);
      if (an) {
        const k = an.toLowerCase(), ar = artists.get(k) || { a: an, plays: 0, sec: 0, ids: new Set() };
        ar.plays++; ar.sec += e.s; ar.ids.add(e.id);
        artists.set(k, ar);
      }
    }
    const rank = (x, y) => y.plays - x.plays || y.sec - x.sec;
    return {
      from, to, first, unit,
      total: { sec, plays: list.length, tracks: tracks.size, artists: artists.size },
      buckets: [...buckets.values()],
      topTracks: [...tracks.values()].sort(rank).slice(0, top),
      topArtists: [...artists.values()].sort(rank).slice(0, top).map(x => ({ a: x.a, plays: x.plays, sec: x.sec, tracks: x.ids.size })),
    };
  }
}

module.exports = { History, dayKey, firstArtist };
