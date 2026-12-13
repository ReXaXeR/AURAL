'use strict';
// The other deck is prepared silently. Only Windows can confirm the pause.
const mediaTransfer=(()=>{
 const norm=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'").replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const signature=x=>JSON.stringify([x.key,x.title,x.artist]);
 function match(library,x,preferred){
   const name=norm(x.title),artist=norm(x.artist);
   if(!name||!artist||x.position<0||x.duration<5000||x.position>=x.duration-2000)return;
   const settings=library.settings;
   if(settings.syncMusic===false||!['Spotify','SoundCloud','browser'].includes(x.service))return;
   const web=x.service==='browser';
   if(web&&settings.syncWeb===false)return;
   let best;
   for(const p of library.playlists){
     for(let i=0;i<p.tracks.length;i++){
       const t=library.tracks[p.tracks[i]];
       if(!t||t.unavail||norm(t.title)!==name)continue;
       const credit=norm(t.artist);
       const primary=v=>norm(v.split(/,|;| feat\.? | ft\.? /i)[0]);
       if(credit!==artist && (web||!primary(x.artist)||primary(t.artist)!==primary(x.artist)))continue;
       const source=[p.src,t.url,t.source,p.spotifyId?'spotify':''].join(' ').toLowerCase();
       const supported=/spotify|soundcloud/.test(source);
       if(web&&!supported)continue;
       const gap=t.duration?Math.abs(t.duration*1000-x.duration):0;
       if(gap>(web?2500:4500))continue;
       const rank=(credit===artist?100:0)+(p.id===preferred?20:0)+(source.includes(x.service.toLowerCase())?10:0)+(t.duration?5:0)-gap/1000;
       if(!best||rank>best.rank)best={p,t,i,rank};
     }
   }
   return best;
 }
 function attach({notice,currentPlaylist,show}){
   let last='',pending=null,token=0,latest,failed='',mutedKey='',stable=0;
   const tell=notice;
   function dispose(job){
     if(pending===job)pending=null;
     clearTimeout(job.timer);
     if(job.el!==audio&&job.el.src===job.src){
       job.el.removeAttribute('src');job.el.load();
     }
   }
   function abort(text){
     if(!pending)return;
     const job=pending;
     failed=job.key;
     if(job.waiting){job.cancelled=true;return;}
     dispose(job);
     if(text)tell(text);
   }
   function request(job,resume=false,position=0){
     const x=job.x;
     lbx.terminal({event:'handoff',key:x.key,title:x.title,artist:x.artist,position:resume?position:latest.position,token:job.token,resume});
   }
   function valid(j){
     return !j.cancelled&&j.el!==audio&&j.el.src===j.src&&j.gen===qGen&&!xfading&&L.settings.syncMusic!==false&&
       L.playlists.some(p=>p.id===j.p.id&&p.tracks[j.i]===j.t.id);
   }
   function ready(j){
     if(j!==pending||j.waiting)return;
     if(!valid(j)||!latest||signature(latest)!==j.key)return abort();
     const el=j.el;
     if(el.error)return abort('Синхронизация · не удалось открыть запись');
     if(!Number.isFinite(el.duration)||el.readyState<1)return;
     if(Math.abs(el.duration*1000-latest.duration)>5000||el.duration*1000-latest.position<1500)
       return abort('Синхронизация · другая версия трека, оставляю исходный звук');
     if(el.seeking)return;
     if(Math.abs(el.currentTime-latest.position/1000)>1){
       el.currentTime=latest.position/1000;return;
     }
     if(el.readyState<3)return;
     j.waiting=true;
     request(j);
   }
   function observe(list){
     const candidates=list.filter(x=>x.service!=='browser'||L.settings.syncWeb!==false);
     const x=candidates.find(s=>s.current)||(candidates.length===1?candidates[0]:null);
     const key=x?signature(x):'';
     latest=x;
     if(key!==last){
       if(pending&&(!pending.waiting||key))abort();
       last=key;failed='';stable=0;
       if(!key)mutedKey='';
     }
     if(pending){ready(pending);return;}
     if(!x||failed===key||mutedKey===key||xfading||++stable<2||L.settings.syncMusic===false)return;
     const found=match(L,x,currentPlaylist());
     if(!found||!playableNow(found.t)){failed=key;return;}
     const deck=1-FX.cur,el=audioEls[deck];
     const j=pending={...found,deck,el,gen:qGen,token:++token,key,x};
     tell('Синхронизация · готовлю «'+found.t.title+'»');
     el.src=trackSrc(j.t.id);j.src=el.src;
     j.timer=setTimeout(()=>{
       if(j!==pending)return;
       if(j.waiting){j.cancelled=true;dispose(j);}
       else abort('Синхронизация · истекло время ожидания');
     },35000);
     el.load();
   }
   async function result(d){
     const j=pending;
     if(!j||j.token!==d.token||!j.waiting)return;
     clearTimeout(j.timer);pending=null;
     failed=j.key;mutedKey=last===j.key?j.key:'';
     if(!d.ok){dispose(j);tell('Сервис не подтвердил паузу · звук не переключён');return;}
     const el=j.el;
     try{
       if(!valid(j)||el.error||d.position/1000>=el.duration)throw Error();
       el.currentTime=d.position/1000;
       FX.fade(j.deck,0,0);
       await Promise.race([el.play(),new Promise((_,reject)=>setTimeout(reject,6000))]);
       if(!valid(j))throw Error();
       const old=audio;
       old.pause();
       audio=el;FX.cur=j.deck;FX.fade(j.deck,1,0);
       const items=j.p.tracks.filter(id=>T(id));
       qGen++;
       Q.base=[...items];Q.ids=items;Q.idx=j.p.tracks.slice(0,j.i).filter(id=>T(id)).length;
       Q.waveIds=new Set();Q.ctx=null;Q.shuffle=false;
       $('#bShuffle').classList.remove('on');
       applyLoud(j.deck,j.t);afterSwitch(j.t);wantPlay=true;
       $('#bPlay').classList.remove('wait');show(j.p,Q.idx);
       tell('Подхвачено · '+(j.x.service==='browser'?'Браузер':j.x.service)+' · '+j.p.name);
     }catch{
       if(audio!==el){dispose(j);request(j,true,d.position);}
       tell('Не удалось перенести воспроизведение');
     }
   }
   return {observe,result,cancel:()=>abort(),reset:()=>{failed='';if(L.settings.syncMusic===false||pending?.x.service==='browser'&&L.settings.syncWeb===false)abort();}};
 }
 return {attach,match};
})();
if(typeof module!=='undefined')module.exports=mediaTransfer;
