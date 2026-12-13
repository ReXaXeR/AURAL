// Песня из каталога/Spotify → видео на YouTube. Что нашли (ссылка + запасные из того же поиска) — помним 30 дней
// на диске: второй раз песня включается без поиска, и после перезапуска тоже. Один поиск на песню: заранее
// (окно готовит песни на экране) и по нажатию — общий. Найденное нами видео не отдаётся (18+, удалено,
// не в этой стране) — сразу следующее из того же поиска, без нового поиска.
'use strict';
const fs = require('fs');
const path = require('path');

function makeFinder({ file, R, onUrl = () => { }, onMissing = () => { } }) {
  const FOUND = new Map();
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) if (v && v.url && Date.now() - v.at < 30 * 864e5) FOUND.set(k, v); } catch { }
  let saveT = 0;
  function remember(id, url, alts, ok = false) {
    FOUND.delete(id); FOUND.set(id, { url, alts: alts.filter(x => x !== url).slice(0, 4), at: Date.now(), ...(ok ? { ok } : {}) });
    if (FOUND.size > 4000) for (const k of FOUND.keys()) { FOUND.delete(k); if (FOUND.size <= 3500) break; }
    if (saveT) return;
    saveT = setTimeout(() => {
      saveT = 0;
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(FOUND))); fs.renameSync(file + '.tmp', file); } catch { }
    }, 2000);
  }
  const setUrl = (t, url) => { t.url = url; onUrl(t, url); };
  const busy = new Map();
  // quiet — готовим заранее (фон): не нашлось — это ещё не повод отправлять трек в «Недоступные», решит настоящее включение
  async function trackUrl(t, { quiet = false } = {}) {
    if (t.needsSource) throw new Error('Для этой записи нужно выбрать версию');
    if (t.exactSource && !t.alt && !t.url) throw new Error('Нет ссылки на выбранную запись');
    if (t.alt) return t.alt; // замена для недоступного ролика
    if (t.url) return t.url;
    const f = FOUND.get(t.id);
    if (f) { setUrl(t, f.url); return f.url; }
    if (!t.search) return R.ensureUrl(t); // «У трека нет ссылки»
    if (!busy.has(t.id)) busy.set(t.id, (async () => {
      const [artist, ...rest] = t.search.split(' - ');
      const list = await R.findOnYouTubeAll(artist, rest.join(' - '), t.duration);
      remember(t.id, list[0], list);
      if (!t.url) setUrl(t, list[0]);
      return t.url;
    })().finally(() => busy.delete(t.id)));
    try { return await busy.get(t.id); } catch (e) { if (!quiet) onMissing(t, e); throw e; }
  }
  // race — нажали на песню, а найденный ролик ещё не проверяли: два запасных спрашиваем сразу, не дожидаясь,
  // окажется ли первый 18+ (бывает, что и второй тоже) — лишние запросы, зато без ожидания ошибок
  async function directFor(t, { race = false, quiet = false } = {}) {
    const url = await trackUrl(t, { quiet });
    const f0 = FOUND.get(t.id), ours = !t.exactSource && !t.alt && f0 && f0.url === url;
    if (race && ours && !f0.ok && f0.alts.length && !(R.hasDirect && R.hasDirect(url))) for (const u of f0.alts.slice(0, 2)) R.directUrl(u).catch(() => { });
    try {
      const d = await R.directUrl(url);
      if (ours && !f0.ok && FOUND.get(t.id) === f0) remember(t.id, url, [url, ...f0.alts], true);
      return { url, d };
    } catch (e) {
      const f = FOUND.get(t.id);
      if (t.exactSource || t.alt || !f || f.url !== url || !R.unavailableKind(e.message) || !f.alts.length) throw e;
      // запасные проверяем все сразу (бывает, что и второе 18+), берём лучшее из рабочих
      const tries = f.alts.slice(0, 3).map(u => R.directUrl(u).then(d => ({ u, d }), err => ({ u, err })));
      let other = null;
      for (const p of tries) {
        const r = await p;
        if (r.d) { remember(t.id, r.u, f.alts, true); setUrl(t, r.u); return { url: r.u, d: r.d }; }
        if (!R.unavailableKind(r.err.message)) other = other || r.err; // сеть и т. п.
      }
      throw other || e;
    }
  }
  return { trackUrl, directFor, FOUND };
}
module.exports = { makeFinder };
