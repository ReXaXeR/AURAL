// Spotify: вход и импорт любимых и плейлистов, импорт из архива данных Spotify (без входа и без Premium).
'use strict';
const { ipcMain, dialog, shell } = require('electron');
const path = require('path');
const R = require('../lib/resolve');
const { Spotify, parseExport } = require('../lib/spotify');
const { lib, send, S, USER, showWin, settings } = require('./core');
const DL = require('./downloads');
const META = require('./meta');
const TR = require('./tracks');

const spotify = new Spotify(path.join(USER, 'spotify.json'), () => (settings().spotifyClientId || '').trim());
R.setPlaylistReader(id=>spotify.resolvePlaylist({id},(done,total)=>send('spotify:progress',{text:'Spotify',done,total})));
// подписчики исполнителя на его странице — если человек вошёл в Spotify (lib/artstats.js)
require('../lib/artstats').useSpotify(p => (spotify.status().loggedIn ? spotify.api(p, 1) : Promise.reject(new Error('не вошли'))));
let spPlaylists = [], spBusy = false;
ipcMain.handle('spotify:status', () => spotify.status());
ipcMain.handle('spotify:login', async (e) => { const st = await spotify.login(u => shell.openExternal(u)); if(!e.browser)showWin(); return st; });
ipcMain.handle('spotify:logout', () => { spotify.logout(); return spotify.status(); });
ipcMain.handle('spotify:list', async () => {
  const [pls, likedTotal] = await Promise.all([spotify.playlists(), spotify.api('/me/tracks?limit=1').then(d => d.total || 0)]);
  spPlaylists = pls;
  const imported = new Set(lib.data.playlists.filter(p => p.spotifyId).map(p => p.spotifyId));
  return { likedTotal, likedAt: settings().spotifyLikedAt || 0, playlists: pls.map(p => ({ ...p, imported: imported.has(p.id) })) };
});
// Импорт из архива данных Spotify — без входа и без Premium
ipcMain.handle('spotify:importExport', async () => {
  const pick = await dialog.showOpenDialog(S.win, {
    title: 'Архив данных Spotify (my_spotify_data.zip) или файлы YourLibrary.json, Playlist1.json',
    properties: ['openFile', 'multiSelections'], filters: [{ name: 'Архив Spotify', extensions: ['zip', 'json'] }],
  });
  if (pick.canceled || !pick.filePaths.length) return null;
  const d = parseExport(pick.filePaths);
  const sum = { liked: d.liked.length, likedNew: 0, playlists: [], errors: [] };
  for (const p of d.playlists) {
    lib.addList(p.tracks);
    TR.upsertPlaylist({ name: p.name, ids: p.tracks.map(t => t.id), src: `spotify-export:${p.name}` });
    sum.playlists.push({ name: p.name, n: p.tracks.length });
  }
  const had = new Set(Object.keys(lib.data.tracks));
  lib.addList(d.liked); // любимые — последними, чтобы были наверху
  for (const t of d.liked) { const x = lib.data.tracks[t.id]; if (!x.liked) { x.liked = true; x.lt = Date.now(); } }
  lib.setSettings({ spotifyLikedAt: Date.now() });
  sum.likedNew = d.liked.filter(t => !had.has(t.id)).length;
  // В архиве нет обложек — подтянем через oEmbed Spotify в фоне
  META.fillMeta([...d.liked, ...d.playlists.flatMap(p => p.tracks)].map(t => lib.data.tracks[t.id]));
  DL.scheduleOffline();
  return sum;
});
ipcMain.handle('spotify:import', async (_e, { liked = false, playlists = [] } = {}) => {
  if (spBusy) throw new Error('Импорт уже идёт');
  spBusy = true;
  const prog = (text, done = 0, total = 0) => send('spotify:progress', { text, done, total });
  const sum = { liked: 0, likedNew: 0, playlists: [], errors: [] };
  try {
    for (const id of playlists) {
      const p = spPlaylists.find(x => x.id === id); if (!p) continue;
      prog(`Плейлист «${p.name}»`, 0, p.total);
      try {
        const r = await spotify.resolvePlaylist(p, (d, t) => prog('Плейлист «'+p.name+'»', d, t));
        if (r.warning) sum.errors.push(p.name+' · '+r.warning);
        lib.addList(r.tracks);
        const ids = r.tracks.map(t => t.id);
        const ex = lib.data.playlists.find(x => x.spotifyId === p.id || x.src===r.url);
        TR.upsertPlaylist({name:p.name,ids,cover:r.cover,src:r.url});
        sum.playlists.push({ name: p.name, n: ids.length, updated: !!ex });
      } catch (e) { sum.errors.push(`«${p.name}»: ${R.humanError(e)}`); }
    }
    // Любимые — последними, чтобы оказались на самом верху библиотеки
    if (liked) {
      prog('Любимые треки');
      const list = await spotify.liked((d, t) => prog('Любимые треки', d, t));
      const had = new Set(Object.keys(lib.data.tracks));
      lib.addList(list); // самые свежие лайки — наверху библиотеки
      for (const t of list) { const x = lib.data.tracks[t.id]; if (!x.liked) { x.liked = true; x.lt = Date.now(); } }
      lib.setSettings({ spotifyLikedAt: Date.now() }); // заодно сохраняет библиотеку
      sum.liked = list.length; sum.likedNew = list.filter(t => !had.has(t.id)).length;
    }
    return sum;
  } finally { spBusy = false; DL.scheduleOffline(); }
});
