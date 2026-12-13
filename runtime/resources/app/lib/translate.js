// Перевод текста песни на русский через бесплатный Google-переводчик (построчно, для показа под строками).
'use strict';

const isRussian = lines => {
  const s = lines.join(' ');
  const cyr = (s.match(/[а-яё]/gi) || []).length, lat = (s.match(/[a-z]/gi) || []).length;
  const other = (s.match(/[^\s\p{P}\p{N}a-zа-яё]/giu) || []).length; // корейский, японский и т.п.
  return cyr > 0 && cyr >= (lat + other) * 1.5;
};

async function googleChunk(lines) {
  const q = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: 'ru', dt: 't', q: lines.join('\n') });
  let r;
  try { r = await fetch(`https://translate.googleapis.com/translate_a/single?${q}`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw e.name === 'TimeoutError' ? new Error('Google-переводчик долго не отвечает — проверьте интернет') : e; }
  if (!r.ok) throw new Error(`Google-переводчик ответил ${r.status}`);
  const d = await r.json();
  return (d[0] || []).map(seg => seg[0] || '').join('').split('\n').map(s => s.trim());
}
async function viaGoogle(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i += 20) {
    const part = lines.slice(i, i + 20);
    const idx = part.map((l, k) => (l.trim() ? k : -1)).filter(k => k >= 0);
    let tr = idx.length ? await googleChunk(idx.map(k => part[k])) : [];
    if (tr.length !== idx.length) tr = await Promise.all(idx.map(k => googleChunk([part[k]]).then(x => x.join(' ')))); // не совпало — по одной
    const res = part.map(() => '');
    idx.forEach((k, j) => { res[k] = tr[j] || ''; });
    out.push(...res);
  }
  return out;
}

// lines — строки текста; возвращает { lines, engine }.
// Claude для этого не используем: тексты песен под авторским правом, и перевод целиком он делать не станет.
async function translate(lines) {
  return { lines: await viaGoogle(lines), engine: 'Google' };
}

// Строка не на русском (переводим её): иностранных букв ≥ 6 и их заметно больше, чем русских. Короткие вставки
// («yeah», «oh») — не в счёт: под ними перевод только мешал бы. Так в русской песне с английским припевом
// переводится именно припев, а в иностранной — всё
const isForeignLine = l => {
  const s = String(l || '');
  const cyr = (s.match(/[а-яё]/gi) || []).length;
  const fr = (s.match(/[a-z]/gi) || []).length + (s.match(/[^\s\p{P}\p{N}\p{S}a-zа-яё]/giu) || []).length;
  return fr >= 6 && fr > cyr * 1.5;
};
const foreignIdx = lines => lines.map((l, i) => (isForeignLine(l) ? i : -1)).filter(i => i >= 0);

module.exports = { translate, isRussian, isForeignLine, foreignIdx };
