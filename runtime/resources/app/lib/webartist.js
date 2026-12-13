// Исполнитель, которого нет в каталоге Deezer (или там у него пусто — так бывает с теми, кто выкладывается
// только на YouTube и SoundCloud): профиль собираем сами. Песни — из поиска YouTube и SoundCloud, где он автор
// («Исполнитель - Песня» или канал с его именем, написание может чуть отличаться: «ДИМИТРИЙ»/«ДМИТРИЙ»);
// картинка и подписчики — с его канала YouTube или страницы SoundCloud. Остальное из поиска — «Ещё на YouTube».
'use strict';
const R = require('./resolve');

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/\s*-\s*topic$/, '').replace(/[^\p{L}\p{N}]+/gu, '');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// То же имя: совпадает после нормализации или отличается на букву-две (у длинных имён)
function near(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return false;
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  return n >= 6 && lev(a, b) <= Math.max(1, Math.floor(n / 8));
}
// Ключ песни для сверки: «я люблю тебя давно» и «ja ljublju tebja davno» — одна песня (каталог часто пишет
// русские названия латиницей); пометки в скобках и «feat. …» не в счёт
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const songKey = s => String(s || '').normalize('NFC').toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s(feat|ft)\.?\s.*$/i, '')
  .replace(/[а-яё]/g, c => CYR[c]).normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/kh/g, 'h').replace(/ts/g, 'c').replace(/j/g, 'y').replace(/[^\p{L}\p{N}]+/gu, '');
const sameSong = (a, b) => !!a && !!b && (a === b || near(a, b));

// «A, B feat. C» → [A, B, C]
const artistParts = s => String(s || '').split(/\s*(?:,|&|;|\/|\s[xх×]\s|\sfeat\.?\s|\sft\.?\s|\swith\s|\sи\s)\s*/i).map(x => x.trim()).filter(Boolean);
const byArtist = (artist, name) => near(artist, name) || artistParts(artist).some(p => near(p, name));

// Картинки каналов YouTube отдаются любого размера: «=s176-…» → «=s900-…» (во всю ширину экрана маленькая — мыло)
const bigYt = u => /^https:\/\/yt\d\.(ggpht|googleusercontent)\.com\//.test(u || '') ? String(u).replace(/=s\d+(?=-|$)/, '=s900') : u || '';
function avatarOf(d) {
  const th = (d && d.thumbnails) || [];
  const a = th.find(x => /avatar/i.test(x.id || '')) || th.find(x => x.width && x.width === x.height) || (th.length === 1 ? th[0] : null);
  return a ? bigYt(a.url) : '';
}

// Его страница SoundCloud (откуда песни у человека в библиотеке): все его треки. Чужая страница (перезалив) —
// только песни, где он указан исполнителем или которые человек у него уже слушает
// SoundCloud у некоторых провайдеров то отвечает, то виснет: короткое ожидание и ещё попытка
async function retry(fn, n = 2) { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i + 1 >= n) throw e; } } }
// Быстрый список yt-dlp (--flat-playlist) на компьютере отдаёт треки страницы SoundCloud без обложек и длины;
// полный — по запросу на трек, поэтому только для первых (их и видно сразу), параллельно с быстрым.
const sc500 = u => String(u || '').replace(/-(large|original|t\d+x\d+)\.(jpg|png)$/, '-t500x500.jpg');
async function scUserTracks(u, name, known) {
  const d = JSON.parse(await retry(() => R.run(['-J', '--flat-playlist', '--playlist-items', '1-40', `${u}/tracks`], { timeout: 11000 })));
  const bare = (d.entries || []).some(e => e && e.url && !e.duration && !e.thumbnail && !(e.thumbnails || []).length);
  if (bare) {
    const full = await within(R.run(['-J', '--ignore-no-formats-error', '--extractor-args', 'soundcloud:formats=none_none', '--playlist-items', '1-12', `${u}/tracks`], { timeout: 15000 }).then(JSON.parse), 15000, null);
    const by = new Map(((full && full.entries) || []).filter(Boolean).map(t => [String(t.webpage_url || '').split('?')[0], t]));
    for (const e of d.entries || []) {
      const t = e && by.get(String(e.url).split('?')[0]);
      if (!t) continue;
      if (!e.duration && t.duration) e.duration = t.duration;
      if (!e.thumbnail && t.thumbnail) e.thumbnail = sc500(t.thumbnail);
    }
  }
  const owner = String(d.title || '').replace(/\s*\((Tracks|Likes|Sets|Albums)\)$/, '');
  const slug = (u.match(/soundcloud\.com\/([^/]+)/) || [])[1] || '';
  const own = near(owner, name) || (norm(name).length >= 3 && norm(slug).startsWith(norm(name))) || near(slug, name);
  const out = [];
  for (const e of d.entries || []) {
    if (!e || !e.url || /\/sets\//.test(e.url)) continue;
    const t = R.trackFromInfo({ ...e, webpage_url: e.url, extractor_key: 'Soundcloud', uploader: e.uploader || (own ? name : owner) });
    const mine = byArtist(t.artist, name), plain = !t.artist || near(t.artist, owner); // в названии только песня
    if (!mine && !(own && plain) && !known.has(norm(t.title))) continue;
    if (!mine && plain) t.artist = name;
    out.push(t);
  }
  return { tracks: out, own, url: u };
}
// Не дольше ms: сайт повис — обходимся без него (сроки — в WAIT, тесты их укорачивают)
const WAIT = { yt: 40000, sc: 25000, pic: 15000 };
const within = (p, ms, fallback) => Promise.race([p.catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
const scSlug = u => (String(u || '').match(/^https:\/\/soundcloud\.com\/([^/?#]+)/) || [])[1] || '';

// titles — его песни у человека в библиотеке, sc — страницы SoundCloud, откуда они. С ними профиль не спутать
// с тёзкой: канал YouTube засчитываем, только если на нём есть хоть одна из этих песен
async function webArtist(name, { picture = '', fans = 0, titles = [], sc: scHint = [], yt: ytHint = [] } = {}) {
  const known = new Set((titles || []).map(norm).filter(Boolean));
  const knownIds = new Set((ytHint || []).filter(id => /^[\w-]{11}$/.test(id))); // его видео у человека в библиотеке
  // «имя + его песня»: находит его канал, если имя частое (пометки в скобках и значки поиску только мешают)
  const probe = [...(titles || [])].map(t => String(t).replace(/[([][^)\]]*[)\]]/g, ' ').replace(/[^\p{L}\p{N}\s'-]+/gu, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 1);
  const [ytRaw, sc, scPage, ...ytProbe] = await Promise.all([
    within(R.run(['-J', '--flat-playlist', `ytsearch25:${name}`], { timeout: WAIT.yt }).then(JSON.parse), WAIT.yt, { entries: [] }),
    within(retry(() => R.run(['-J', '--flat-playlist', `scsearch15:${name}`], { timeout: 11000 })).then(raw => R.scSearchResult(JSON.parse(raw), name).tracks), WAIT.sc, []),
    within((async () => { for (const u of (scHint || []).slice(0, 2)) { const r = await scUserTracks(u, name, known).catch(() => null); if (r && r.tracks.length) return r; } return null; })(), WAIT.sc, null),
    ...probe.map(t => within(R.run(['-J', '--flat-playlist', `ytsearch8:${name} ${t}`], { timeout: WAIT.yt }).then(JSON.parse), WAIT.yt, { entries: [] })),
  ]);
  for (const t of (scPage && scPage.tracks) || []) known.add(norm(t.title));
  // strict — есть его страница SoundCloud: из поиска берём только его песни; verify — есть хотя бы его песни
  // из библиотеки: каналы и страницы с его именем засчитываем, только если там нашлась одна из них
  const strict = !!(scPage && scPage.tracks.length >= 3), verify = !strict && known.size >= 1;
  const key = t => norm(t.title).replace(/(officialmusicvideo|officialvideo|musicvideo|officialaudio|lyrics?|клип|премьера)/g, '');
  const ytIdOf = t => (String(t.url).match(/[?&]v=([\w-]{11})/) || [])[1];
  const isKnown = t => known.has(norm(t.title)) || known.has(key(t)) || knownIds.has(ytIdOf(t));
  const probed = ytProbe.flatMap(d => d.entries || []);
  const raw = new Map([...(ytRaw.entries || []), ...probed].filter(e => e && e.id).map(e => [e.id, e]));
  const yt = R.ytSearchResult({ entries: [...(ytRaw.entries || []), ...probed.filter(e => e && e.id && !(ytRaw.entries || []).some(x => x && x.id === e.id))] }, { clean: true, q: name });
  const ytId = t => (String(t.url).match(/[?&]v=([\w-]{11})/) || [])[1];
  const chanOf = t => { const e = raw.get(ytId(t)) || {}; return e.channel_url || e.channel || ''; };
  const nearChan = t => { const e = raw.get(ytId(t)) || {}; return near(e.channel, name) || near(e.uploader, name); };
  const confirmed = new Set(yt.filter(t => nearChan(t) && isKnown(t)).map(chanOf));
  // редкое имя («ИГРАЮЩИЙ КАРТОН») тёзок почти не имеет — ему верим и без сверки; «Norman», «смерть» — нет.
  // Нашёлся канал с его песней — тогда и редкому имени не верим: берём этот канал (у «yvng shoot» есть тёзка)
  const distinct = norm(name).length >= 8 || /\d/.test(name);
  const trustName = !(strict || verify) || (distinct && !confirmed.size);
  const top = [], rest = [], seen = new Map();
  // одна песня — один раз; если первой попалась минутная нарезка, а есть полная версия — берём полную
  const add = t => {
    const k = key(t), i = seen.get(k);
    if (i === undefined) { seen.set(k, top.length); top.push(t); return; }
    const was = top[i].duration || 0, d = t.duration || 0;
    if (was && was <= 75 && d >= was + 30) top[i] = { ...t, artist: top[i].artist };
  };
  for (const t of (scPage && scPage.tracks) || []) add(t);
  let chan = '';
  for (const t of yt) {
    const e = raw.get(ytId(t)) || {};
    const nc = nearChan(t), own = nc && (trustName || confirmed.has(chanOf(t)));
    if (strict && !isKnown(t)) continue;
    if (nc && !own) continue; // канал тёзки
    if (own && !chan && e.channel_url) chan = e.channel_url;
    if (own || (byArtist(t.artist, name) && (trustName || isKnown(t)))) {
      if (own && !byArtist(t.artist, name)) t.artist = name; // свой канал, а в названии только песня
      add(t);
    } else if (trustName && norm(`${t.title} ${e.channel || ''}`).includes(norm(name))) rest.push(t); // имя хотя бы упомянуто (совместная, кавер)
  }
  const hinted = new Set((scHint || []).map(scSlug).filter(Boolean));
  let scUser = scPage && scPage.own ? scPage.url : '';
  // страница SoundCloud самого исполнителя (адрес — его ник), а не того, кто перезалил песню
  const ownSc = u => { const slug = norm(scSlug(u)), n = norm(name); return !!slug && n.length >= 3 && (slug.startsWith(n) || slug.endsWith(n) || near(slug, n)); };
  for (const t of sc) {
    if (!byArtist(t.artist, name)) continue;
    const from = hinted.has(scSlug(t.url));
    if ((strict || !trustName) && !from && !isKnown(t)) continue;
    if (!scUser && ownSc(t.url) && (trustName && !strict || from)) scUser = `https://soundcloud.com/${scSlug(t.url)}`;
    add(t);
  }
  // поиск его канал не нашёл (имя частое — «смерть»), но его видео есть в библиотеке: чей канал — того и профиль
  if (!chan && !strict && knownIds.size) {
    const v = await within(R.run(['-J', '--skip-download', '--ignore-no-formats-error', `https://www.youtube.com/watch?v=${[...knownIds][0]}`], { timeout: WAIT.yt }).then(JSON.parse), WAIT.yt, null);
    if (v && v.channel_url && (near(v.channel, name) || near(v.uploader, name))) {
      chan = v.channel_url;
      for (const t of R.ytSearchResult({ entries: [{ ...v, url: v.webpage_url || `https://www.youtube.com/watch?v=${v.id}` }] }, { clean: true, q: name })) { if (!byArtist(t.artist, name)) t.artist = name; add(t); }
    }
  }
  // его канал: загрузки (обычно это и есть его песни), аватарка и подписчики
  let fansKind = fans ? 'deezer' : '';
  if (chan) {
    const list = tab => within(R.run(['-J', '--flat-playlist', '--playlist-items', '1-30', chan.replace(/\/+$/, '') + tab], { timeout: WAIT.yt }).then(JSON.parse), WAIT.yt, null);
    const d = (await list('/videos')) || (await list('')); // вкладки «Видео» может не быть — тогда хоть аватарка и подписчики
    if (d) {
      if (!picture) picture = avatarOf(d);
      if (!fans && d.channel_follower_count) { fans = d.channel_follower_count; fansKind = 'youtube'; }
      for (const t of R.ytSearchResult(d, { clean: true, q: name })) {
        if (strict && !isKnown(t)) continue;
        const mine = byArtist(t.artist, name);
        if (!mine && t.artist && !near(t.artist, d.channel || d.uploader || name)) continue; // чужая песня у него на канале
        if (!mine) t.artist = name;
        add(t);
      }
    }
  }
  if (!picture && scUser) picture = await within(require('./meta').soundcloudImage(scUser), WAIT.pic, '');
  if (/placeholder|default_avatar/i.test(picture)) picture = ''; // у страницы нет своей картинки — SoundCloud отдаёт заглушку
  // его песни из библиотеки есть, а среди найденного — ни одной: нашёлся тёзка (у «yvng shoot» — испаноязычный
  // yvngshoot). Чужой профиль хуже, чем никакого — тогда покажем только его песни из библиотеки
  const keys = (titles || []).map(songKey).filter(Boolean);
  if (verify && top.length && !top.some(t => isKnown(t) || keys.some(k => sameSong(k, songKey(t.title))))) { top.length = 0; rest.length = 0; }
  if (!picture) picture = (top.find(t => /sndcdn\.com/.test(t.thumb || '')) || top[0] || {}).thumb || '';
  // у треков со страницы SoundCloud обложек может не быть (или вместо неё — серый человечек SoundCloud)
  for (const t of top) if (!t.thumb || /default_avatar|placeholder/i.test(t.thumb)) t.thumb = picture;
  return {
    artist: { id: 0, name, picture, fans, fansKind, web: true, youtube: chan, soundcloud: scUser },
    top: top.slice(0, 40), more: rest.slice(0, 15), albums: [], related: [],
  };
}

module.exports = { webArtist, near, byArtist, artistParts, norm, bigYt, songKey, sameSong, WAIT };
