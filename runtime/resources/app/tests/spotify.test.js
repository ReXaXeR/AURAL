'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=require('../lib/resolve');
const {Spotify}=require('../lib/spotify');
const id='0123456789012345678901';
const api='https://api.spotify.com/v1';
const path='/playlists/'+id+'/items?limit=50';
const session=()=>{
  const sp=new Spotify('',()=> 'test');
  sp.status=()=>({loggedIn:true});
  return sp;
};
for(const total of [1,50,99,100,101,200,237,1000,10000]) {
 test('Порядок, повторы и пагинация ссылки, позиций '+total,async()=>{
    const sp=session();
    const seen=[];
    sp.api=async url=>{
      if(url.includes('?fields='))return {name:'Тест'};
      const offset=Number(new URL(url.startsWith('https')?url:api+url).searchParams.get('offset')||0);
      assert.equal(offset,seen.length*50);
      seen.push(offset);
      const items=Array.from({length:Math.min(50,total-offset)},(_,j)=>{
        const i=offset+j===100?0:offset+j;
        const t={type:'track',uri:'spotify:track:'+i,name:'Песня '+i,artists:[{name:'Имя'}]};
        return j%2?{track:t}:{item:t};
      });
      const next=offset+50<total && offset!==50?api+path+'&offset='+(offset+50):null;
      return {total,items,offset,next};
    };
    R.setPlaylistReader(id=>sp.resolvePlaylist({id}));
    const r=await R.resolve('https://open.spotify.com/intl-uk/playlist/'+id+'?si=123');
    assert.equal(r.tracks.length,total);
    assert.equal(r.url,'https://open.spotify.com/playlist/'+id);
    assert.equal(seen.length,Math.ceil(total/50));
    r.tracks.forEach((t,i)=>assert.equal(t.title,'Песня '+(i===100?0:i)));
 });
}
test('Ошибки в середине списка не дают обрезанный результат',async()=>{
 const sp=session();
 for (const next of ['https://other.example/v1/me/tracks',api+path,api+path+'&offset=300']){
   sp.api=async()=>({items:[{}],total:3,next});
   await assert.rejects(sp.all(path),/последовательность/);
 }
 sp.api=async()=>({items:[],total:3,next:null});
 await assert.rejects(sp.all(path),/Пустая/);
 sp.api=async url=>{if(url!==path) throw Error('Нет сети');return {items:[{}],total:3,next:null}};
 await assert.rejects(sp.all(path),/Нет сети/);
});
test('Недоступные позиции не обрывают следующие страницы',async()=>{
 const sp=session();
 sp.api=async()=>({items:[null,{item:null},{track:{type:'episode'}},{item:{type:'track',uri:'spotify:track:test',name:'OK'}}],total:4});
 const r=await sp.resolvePlaylist({id,name:'Тест'});
 assert.equal(r.tracks.length,1);
 assert.match(r.warning,/3$/);
});

