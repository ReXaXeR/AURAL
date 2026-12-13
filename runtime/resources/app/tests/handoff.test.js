'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {match}=require('../src/app/handoff');
const x={title:'Поздний Вечер',artist:'Artist',duration:153000,position:29000,service:'Spotify'};
function library(){
 const tracks={song:{title:'поздний вечер',artist:'ARTIST',duration:153,source:'Spotify'}};
 return {tracks,settings:{},playlists:[{id:'a',tracks:['missing','song']},{id:'b',tracks:['song']}]};
}
test('Matches an imported playlist and preserves its position',()=>{
 const lib=library();
 for(const service of ['Spotify','SoundCloud','browser']){
  const m=match(lib,{...x,service},'a');
  assert.equal(m.i,1);assert.equal(m.p.id,'a');
  assert.equal(match(lib,{...x,service},'b').p.id,'b');
 }
 lib.playlists=[];assert.equal(match(lib,x),undefined);
});
test('Ignores a different artist, duration, non-music app and disabled sources',()=>{
 const lib=library();
 for(const p of [{artist:'Unknown'},{title:'Поздний вечер live'},{duration:185000},{position:152900},{service:'other'}]){
  assert.equal(match(lib,{...x,...p}),undefined);
 }
 lib.settings.syncWeb=false;
 assert.equal(match(lib,{...x,service:'browser'}),undefined);
 assert.ok(match(lib,x));
 lib.settings.syncMusic=false;assert.equal(match(lib,x),undefined);
});
test('Browser transfer requires Spotify or SoundCloud provenance',()=>{
 const lib=library();lib.tracks.song.source='File';
 assert.equal(match(lib,{...x,service:'browser'}),undefined);
 lib.playlists[0].src='https://soundcloud.com/test/sets/album';
 assert.ok(match(lib,{...x,service:'browser'}));
});
