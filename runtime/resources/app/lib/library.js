// Библиотека: треки, плейлисты, настройки. Один JSON-файл, запись с задержкой и через временный файл.
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  downloadDir: '', downloadFormat: 'original',
  musicDir: '',          // заполняется в main.js (~/Музыка)
  cacheLimitMb: 2048,
  // Оформление — как на телефоне: тема light | dark | black, цвет (neon, ocean, mint, sun, rose, ruby, mono или custom + оттенок),
  // «Цвет от обложки». Старые theme/accent (до 0.5.0) переносятся в migrateLook
  lookMode: 'dark',
  lookTheme: 'neon',
  lookHue: 265,
  lookCover: false,
  accentWhere: 'all',    // где цвет темы: all — везде, main — только play, прогресс и выбранный пункт меню, mono — нигде (src/app/look.js)
  fontSize: 14,
  font: 'Inter',
  bgMode: 'none',        // none | blur | image — картинка за окном
  bgImage: '',
  bgOpacity: 0.35,
  queueOpen: false,      // очередь справа (или где она по раскладке) открыта — так и после перезапуска
  win: null,             // размер и место окна: { x, y, width, height, max } (main/window.js, lib/winstate.js)
  volume: 0.8,
  fx: null,              // текущие эффекты (см. src/fx.js FX_DEFAULT)
  fxPresets: [],         // свои пресеты эффектов
  closeToTray: true,     // крестик прячет окно в трей
  wave: false,            // автоволна: после конца очереди — похожие треки
  lastfmKey: '',         // ключ Last.fm (необязательно) — добавляет похожие из Last.fm
  shazamAuto: true,      // ссылки из TikTok/Instagram/Shorts сразу узнавать через Shazam
  acoustidKey: '',       // ключ AcoustID (необязательно) — запасное узнавание трека, если Shazam не справился
  spotifyClientId: '',   // Client ID своего приложения на developer.spotify.com (для входа и импорта)
  spotifyLikedAt: 0,     // когда последний раз импортировали любимые
  lyricsTranslate: false, // показывать перевод под строками
  autoDownload: false,    // офлайн: каждый трек библиотеки сам скачивается в <папка музыки>/Linkbox/Библиотека
  likedOffline: false,    // офлайн: лайки скачиваются, даже если «всё на диск» выключено
  offlinePaused: false,  // фоновое скачивание на паузе
  offlineFolders: true,  // раскладывать по папкам Библиотека / Лайки / Плейлисты
  phoneServer: false,     // веб-приложение для телефона (lib/phone.js)
  devices: [],           // подключённые телефоны: { id, name, hash ключа, added, seen }
  ytdlpCheckedAt: 0,     // когда последний раз проверяли обновление yt-dlp
  recentSearches: [],    // последние запросы в поиске (подсказки под полем)
  discord: false,         // показывать в Discord, что играет (нужен discordId)
  discordId: '',         // Application ID своего приложения на discord.com/developers
  loudV2: false,         // выравнивание громкости переделано (LUFS) — один раз включаем его всем
  gameMode: false,       // игровой режим (main/game.js): без визуала и фоновых задач, пониженный приоритет
  gameNoGpu: false,      // в игровом режиме — без видеокарты (после перезапуска)
  preloadNext: true,     // следующий трек целиком в кэш, пока играет текущий (main/stream.js)
  profileName: '',       // имя в профиле (слева внизу и на экране «Я»); пусто — «Мой профиль»
  profileAva: '',        // аватарка профиля — data:image/jpeg (256×256), пусто — первая буква имени
  hotkeysOn: false,      // клавиши «везде» — в любой программе (main/hotkeys.js)
  hotkeys: {},           // свои сочетания для них: { действие: 'Ctrl+Alt+…' } — только изменённые ('' — без сочетания)
  layout: null,          // раскладка окна (src/layout.js): где меню, очередь и плеер и их размер; null — как всегда
  sideStyle: 'normal',   // вид меню: normal — «островок», light — лёгкий, tiles — плитки, capsule — капсула (src/app/look.js)
  follows: [],           // подписки на исполнителей: { id в каталоге Deezer, name, pic, at } — о их релизах уведомления (lib/releases.js)
  releasesNotify: true,  // уведомления о новых релизах (подписки есть — только о них)
};

const KEEP_BACKUPS = 7; // ежедневные копии library.json — последние 7 дней
// Для синхронизации телефона и компьютера (lib/sync.js): когда трек правили (mt), лайкали (lt), добавили (libAt);
// удалённые треки и плейлисты — removed / removedPl (id → когда). Эти поля правку не означают:
const NOT_EDIT = new Set(['liked', 'lt', 'mt', 'plays', 'pd', 'p0', 'lastPlayed', 'libAt', 'file', 'dlError', 'dlFailAt', 'dlFails', 'lufs']);
const TOMB_MS = 180 * 864e5;

// Оформление до 0.5.0 (theme: mono-dark | mono-light | cover, accent: цвет) → как на телефоне (lookMode, lookTheme, lookHue, lookCover).
// Белый/чёрный акцент → «Графит», остальные — «свой цвет» с тем же оттенком
function migrateLook(s) {
  if (!s || s.lookMode || !('theme' in s || 'accent' in s)) return s;
  const out = { ...s, lookMode: s.theme === 'mono-light' ? 'light' : 'dark', lookCover: s.theme === 'cover' };
  const h = String(s.accent || '').replace('#', ''), n = parseInt(h, 16);
  const [r, g, b] = h.length === 6 && !isNaN(n) ? [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => v / 255) : [0, 0, 0];
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dd = mx - mn;
  if (!h || dd / (mx || 1) < 0.2) { out.lookTheme = h ? 'mono' : 'neon'; out.lookHue = 265; return out; }
  const x = mx === r ? ((g - b) / dd) % 6 : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
  out.lookTheme = 'custom'; out.lookHue = Math.round((x * 60 + 360) % 360);
  return out;
}

const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'];
const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);

// Прочитанная library.json → как её видит Linkbox (меняет d на месте): битые записи выброшены (один испорченный трек
// не роняет запуск), служебные ключи (__proto__ и т. п.) не попадают в словари, старые отметки об удалении забыты,
// источник SoundCloud — одним словом, умные плейлисты — списком. Отдельно — чтобы предпросмотр (lib/sync-preview.js) видел то же
function normalize(d, now = Date.now()) {
  const tracks = {};
  for (const [id, t] of Object.entries(isRecord(d.tracks) ? d.tracks : {})) {
    if (RESERVED_KEYS.includes(id) || !isRecord(t) || typeof t.id !== 'string') continue;
    tracks[id] = t;
  }
  d.tracks = tracks;
  d.order = (Array.isArray(d.order) ? d.order : []).filter(id => own(tracks, id));
  d.playlists = (Array.isArray(d.playlists) ? d.playlists : []).filter(isRecord);
  for (const p of d.playlists) p.tracks = (Array.isArray(p.tracks) ? p.tracks : []).filter(id => own(tracks, id));
  for (const k of ['removed', 'removedPl']) {
    if (!isRecord(d[k])) d[k] = {};
    for (const r of RESERVED_KEYS) if (Object.prototype.hasOwnProperty.call(d[k], r)) delete d[k][r];
    for (const [id, at] of Object.entries(d[k])) if (!(at > now - TOMB_MS)) delete d[k][id];
  }
  for (const t of Object.values(d.tracks)) if (/^soundcloud/i.test(t.source || '') && t.source !== 'SoundCloud') t.source = 'SoundCloud';
  if (!Array.isArray(d.smart)) d.smart = [];
  return d;
}

class Library {
  // opts.fields — прототип сведения «по полям» для нескольких устройств (lib/sync.js joinF): плейлисты ведут отметки
  // состава и названия (e, nt), порядок библиотеки — по libAt. По умолчанию выключено: Linkbox работает как раньше
  constructor(file, opts = {}) {
    this.file = file;
    this.fields = !!(opts && opts.fields);
    this.backupDir = path.join(path.dirname(file), 'backups');
    this.data = { tracks: {}, order: [], playlists: [], smart: [], settings: { ...DEFAULT_SETTINGS }, removed: {}, removedPl: {} };
    this.recovered = null; // { from, broken } — библиотека была испорчена и восстановлена из копии
    this.onError = null;   // (e) => …: не получилось записать (диск полон и т. п.)
    let d = null;
    if (fs.existsSync(file)) {
      try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
      // испорченный файл / чужой JSON: совсем не тот вид — берём резервную копию
      if (!d || typeof d !== 'object' || !d.tracks || typeof d.tracks !== 'object' || Array.isArray(d.tracks)) {
        // Файл испорчен (например, выключили свет во время записи) — не затираем его, а берём свежую копию
        const broken = `${file}.broken-${Date.now()}`;
        try { fs.renameSync(file, broken); } catch { }
        for (const b of this.backups()) {
          try { d = JSON.parse(fs.readFileSync(b, 'utf8')); if (d && d.tracks) { this.recovered = { from: b, broken }; break; } } catch { }
          d = null;
        }
        if (!this.recovered) this.recovered = { from: '', broken };
      }
    } else {
      // Файла нет, хотя библиотека была: запись оборвалась между «убрать старый» и «положить новый» (так было на Android)
      // или файл удалили. Берём недописанный library.json.tmp, если он целый, иначе — свежую копию из backups/
      for (const b of [file + '.tmp', ...this.backups()]) {
        try { d = JSON.parse(fs.readFileSync(b, 'utf8')); if (d && typeof d === 'object' && d.tracks) { this.recovered = { from: b, broken: '', missing: true }; break; } } catch { }
        d = null;
      }
    }
    this.data = normalize(d ? { ...this.data, ...d, settings: { ...DEFAULT_SETTINGS, ...migrateLook(d.settings || {}) } } : this.data);
    this.timer = null;
    this.lastBackup = 0;
    if (this.syncLikes()) this.save();
    if (this.recovered && this.recovered.from) this.flush();
  }
  // Копии от новой к старой
  backups() {
    try { return fs.readdirSync(this.backupDir).filter(n => /^library-\d{4}-\d\d-\d\d\.json$/.test(n)).sort().reverse().map(n => path.join(this.backupDir, n)); } catch { return []; }
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }
  flush() {
    clearTimeout(this.timer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      const json = JSON.stringify(this.data);
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, this.file);
      this.backup(json);
    } catch (e) { if (this.onError) this.onError(e); else console.error('library', e.message); }
  }
  // Раз в день — копия в backups/library-ГГГГ-ММ-ДД.json; пустую библиотеку поверх копий не кладём
  backup(json) {
    if (Date.now() - this.lastBackup < 3600e3 || !this.data.order.length) return;
    this.lastBackup = Date.now();
    const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const f = path.join(this.backupDir, `library-${day}.json`);
    if (fs.existsSync(f)) return;
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      fs.writeFileSync(f + '.tmp', json); fs.renameSync(f + '.tmp', f);
      for (const old of this.backups().slice(KEEP_BACKUPS)) fs.rmSync(old, { force: true });
    } catch { }
  }
  // A dedicated marker keeps user-created playlists with the same name independent.
  syncLikes() {
    const {playlists,tracks,order}=this.data;
    let p=playlists.find(x=>x.autoLikes===true);
    const ids=[...new Set(order.filter(id=>tracks[id]?.liked))];
    if (!p && !ids.length) return false;
    if (!p) {
      p=this.createPlaylist('Понравившиеся',ids);
      p.autoLikes=true;
      return true;
    }
    if (ids.length===p.tracks.length && ids.every((id,i)=>p.tracks[i]===id)) return false;
    this.updatePlaylist(p.id,{tracks:ids});
    return true;
  }
  snapshot() { this.syncLikes(); return this.data; }

  addTracks(tracks) {
    const added = [], now = Date.now();
    let k = 0;
    for (const t of tracks) {
      const old = this.data.tracks[t.id];
      if (old) { added.push(old); continue; }
      // По полям порядок библиотеки — по libAt: добавленные одной пачкой расходятся на доли миллисекунды (последний — выше)
      this.data.tracks[t.id] = { liked: false, plays: 0, file: '', ...t, libAt: this.fields ? now + (k++) / 1000 : Date.now() };
      delete this.data.removed[t.id];
      this.data.order.unshift(t.id);
      added.push(this.data.tracks[t.id]);
    }
    this.save();
    return added;
  }
  // Список в порядке сайта (первый — самый новый): ставим его наверх библиотеки в том же порядке.
  // Уже имеющиеся треки тоже переезжают наверх — так повторное добавление чинит порядок.
  addList(tracks) {
    const ids = [];
    for (const t of tracks) {
      if (!this.data.tracks[t.id]) { this.data.tracks[t.id] = { liked: false, plays: 0, file: '', ...t, libAt: Date.now() }; delete this.data.removed[t.id]; }
      ids.push(t.id);
    }
    const top = new Set(ids);
    this.data.order = [...top, ...this.data.order.filter(id => !top.has(id))];
    // По полям порядок — по libAt: «наверх» значит «добавлен сейчас», первый в списке — выше всех
    if (this.fields) { const now = Date.now(), list = [...top]; list.forEach((id, i) => { this.data.tracks[id].libAt = now + (list.length - 1 - i) / 1000; }); }
    this.save();
    return [...top].map(id => this.data.tracks[id]);
  }
  update(id, patch) {
    const t = own(this.data.tracks, id);
    if (!t) return null;
    const now = Date.now();
    if ('liked' in patch && !!patch.liked !== !!t.liked) t.lt = now;
    if (Object.keys(patch).some(k => !NOT_EDIT.has(k) && JSON.stringify(patch[k]) !== JSON.stringify(t[k]))) t.mt = now;
    Object.assign(t, patch);
    if ('liked' in patch && !this.deferLikes) this.syncLikes();
    this.save();
    return t;
  }
  // Послушали трек: +1 на этом устройстве (lib/plays.js — свой счётчик у каждого устройства, сводятся без потерь)
  played(id) {
    const t = own(this.data.tracks, id);
    if (!t) return null;
    return this.update(id, { ...require('./plays').bump(t, require('./plays').devId(this)), lastPlayed: Date.now() });
  }
  remove(id) {
    const now = Date.now();
    if (own(this.data.tracks, id)) this.data.removed[id] = now;
    delete this.data.tracks[id];
    this.data.order = this.data.order.filter(x => x !== id);
    for (const p of this.data.playlists) {
      // По полям: из плейлистов — с отметкой «убран» (вернут трек в библиотеку — в плейлисты он сам не вернётся)
      if (this.fields && p.tracks.includes(id)) { const e = this.entries(p), x = e[id] || [1, 0, 0]; e[id] = [-now, x[1], x[2]]; }
      p.tracks = p.tracks.filter(x => x !== id);
    }
    this.save();
  }
  // По полям: отметки состава плейлиста; у плейлиста старого формата — из списка (все «добавлены» в момент 1)
  entries(p) {
    if (!p.e) p.e = require('./sync').legacyEntries(p.tracks);
    return p.e;
  }

  createPlaylist(name, ids = []) {
    const p = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name || 'Новый плейлист', tracks: [...new Set(ids)], created: Date.now(), mt: Date.now() };
    if (this.fields) { p.nt = p.created; p.e = {}; p.tracks.forEach((id, i) => { p.e[id] = [p.created, i + 1, p.created]; }); }
    this.data.playlists.push(p);
    this.save();
    return p;
  }
  updatePlaylist(id, patch) {
    const p = this.data.playlists.find(x => x.id === id);
    if (!p) return null;
    if (this.fields) return this.updatePlaylistF(p, patch);
    if (patch.add) p.tracks.push(...[...new Set(patch.add)].filter(id => !p.tracks.includes(id)));
    if (patch.removeTrack) p.tracks = p.tracks.filter(x => x !== patch.removeTrack);
    if (patch.name) p.name = patch.name;
    if (patch.tracks) p.tracks = patch.tracks;
    if (patch.add || patch.removeTrack || patch.name || patch.tracks) p.mt = Date.now();
    this.save();
    return p;
  }
  // По полям: каждая правка — с отметкой времени (добавлен / убран / место / название); mt — только если что-то поменялось
  updatePlaylistF(p, patch) {
    const now = Date.now(), e = this.entries(p);
    let changed = false;
    if (patch.add) {
      const fresh = [...new Set(patch.add)].filter(id => !p.tracks.includes(id));
      let top = p.tracks.reduce((m, id) => Math.max(m, e[id] ? e[id][1] : 0), 0);
      for (const id of fresh) e[id] = [now, ++top, now];
      if (fresh.length) { p.tracks = [...p.tracks, ...fresh]; changed = true; }
    }
    if (patch.removeTrack && p.tracks.includes(patch.removeTrack)) {
      const x = e[patch.removeTrack] || [1, 0, 0];
      e[patch.removeTrack] = [-now, x[1], x[2]];
      p.tracks = p.tracks.filter(x => x !== patch.removeTrack);
      changed = true;
    }
    if (patch.name && patch.name !== p.name) { p.name = patch.name; p.nt = now; changed = true; }
    if (patch.tracks && require('./sync').relist(p, patch.tracks, now)) changed = true;
    if (changed) p.mt = now;
    this.save();
    return p;
  }
  deletePlaylist(id) {
    const p = this.data.playlists.find(x => x.id === id);
    if (p) this.data.removedPl[p.pcId || p.id] = Date.now();
    this.data.playlists = this.data.playlists.filter(x => x.id !== id);
    this.save();
  }
  // Умные плейлисты (src/smart.js): свои (id «s…») и поправленные готовые (id готового, «b-…»). Удалённые отмечаются
  // в removedPl — как плейлисты: так удаление доходит и до телефона
  saveSmart(def) {
    const SMART = require('../src/smart');
    const c = SMART.clean(def), now = Date.now();
    const want = def && typeof def.id === 'string' && /^(s[a-z0-9]{4,24}|b-[a-z]{1,20})$/.test(def.id) ? def.id : '';
    if (want.startsWith('b-') && !SMART.isBuiltin(want)) return null;
    let s = want && this.data.smart.find(x => x.id === want);
    if (s) Object.assign(s, c, { mt: now });
    else {
      s = { id: want || 's' + now.toString(36) + Math.random().toString(36).slice(2, 6), ...c, created: now, mt: now };
      this.data.smart.push(s);
    }
    delete this.data.removedPl[s.id];
    this.save();
    return s;
  }
  deleteSmart(id) {
    const had = this.data.smart.some(x => x.id === id);
    this.data.smart = this.data.smart.filter(x => x.id !== id);
    if (had) this.data.removedPl[id] = Date.now();
    this.save();
    return had;
  }
  setSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
    return this.data.settings;
  }
}

module.exports = { Library, migrateLook, normalize, DEFAULT_SETTINGS };
