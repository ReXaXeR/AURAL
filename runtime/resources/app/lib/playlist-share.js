'use strict';
const { buildBody, effectiveSource } = require('./portable-core');
const { bodyFromPlaylist } = require('./portable-playlist');

// A selected playlist is not a library export: start from its ordered IDs, never the whole library.
function selectPlaylist(data, id) {
  const playlist = typeof id === 'string' && id && data.playlists.find(p => p?.id === id);
  if (!playlist || !Array.isArray(playlist.tracks) || [playlist.id,playlist.gid,playlist.pcId].some(k=>typeof k==='string'&&Object.prototype.hasOwnProperty.call(data.removedPl||{},k))) throw Error('Плейлист не найден');
  if (!playlist.tracks.length) throw Error('Плейлист пуст — делиться пока нечем');
  if (playlist.tracks.length > 10000) throw Error('Плейлист слишком большой');
  const order = [...new Set(playlist.tracks)], projectedTracks={...data.tracks};
  for(const trackId of order){const t=projectedTracks[trackId];if(t&&typeof t==='object')projectedTracks[trackId]={...t,url:effectiveSource(t)};}
  // Reuse v1 ID/tombstone/title rules while honoring an explicit, safe selected alternate.
  const body = buildBody({ tracks: projectedTracks, order, playlists: [playlist], removed: data.removed, removedPl: data.removedPl });
  const solo=bodyFromPlaylist(data,id), eligible=new Set(playlist.tracks.filter(x=>typeof x==='string'&&!Object.prototype.hasOwnProperty.call(data.removed||{},x)&&data.tracks?.[x]&&(String(data.tracks[x].title||'').trim()||String(data.tracks[x].artist||'').trim())));
  const missing=solo.tracks.filter(t=>!t.sourceUrl).length,repeated=solo.tracks.length>eligible.size;
  const carriesRelations=playlist.tracks.some(trackId=>{const t=typeof trackId==='string'&&data.tracks?.[trackId];return !!(t&&(t.parent||t.giftRemixOf||t.giftRemixSlotKey||t.giftSlotId));});
  const needsV2=!!(missing||repeated||carriesRelations);
  const p = body.playlists[0];
  if (!p) throw Error('Этот плейлист недоступен для отправки');
  const tracks = Object.create(null);
  for (const t of body.tracks) tracks[t.id] = { ...t, liked: false };
  const ids = [...new Set(p.tracks)];
  return { name: p.name, count: ids.length, skipped: order.length - ids.length, total:solo.tracks.length, missing, repeated, needsV2, playlistId:id,
    library: { tracks, order: ids, playlists: [{ id: p.id, name: p.name, tracks: ids }] } };
}
module.exports = { selectPlaylist };
