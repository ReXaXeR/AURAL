'use strict';
// v2 solo playlist packet: metadata only, no local IDs/paths/likes/private notes.
const {safeUrl,effectiveSource}=require('./portable-core');
const SCHEMA='linkbox-playlist-share', VERSION=2, MAX=5000;
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const hash=s=>{let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(36);};
function bodyFromPlaylist(data,id,now=Date.now()){
 const p=Array.isArray(data?.playlists)&&data.playlists.find(x=>x&&(x.id===id||x.gid===id||x.pcId===id));
 if(!p||!Array.isArray(p.tracks)||[p.id,p.gid,p.pcId].some(k=>typeof k==='string'&&own(data.removedPl||{},k)))throw Error('Плейлист не найден');
 if(!p.tracks.length)throw Error('Плейлист пуст — делиться пока нечем');
 if(p.tracks.length>MAX)throw Error('Плейлист слишком большой');
 const tracks=[],localIds=[],sourcePositions=[];
 for(let i=0;i<p.tracks.length;i++){
   const id0=p.tracks[i],t=typeof id0==='string'&&!own(data.removed||{},id0)&&data.tracks?.[id0];if(!t||typeof t!=='object')continue;
   const title=clean(t.title,300),artist=clean(t.artist,300);if(!title&&!artist)continue;
   const x={title:title||'Без названия',artist,duration:Number.isFinite(+t.duration)?Math.max(0,Math.min(86400,Math.round(+t.duration))):0};
   const url=effectiveSource(t);if(url)x.sourceUrl=url;
   tracks.push(x);localIds.push(id0);sourcePositions.push(i);
 }
 if(!tracks.length)throw Error('В плейлисте нет треков с названием или исполнителем');
 const indexById=new Map();for(let i=0;i<localIds.length;i++)if(!indexById.has(localIds[i]))indexById.set(localIds[i],i);
 for(let i=0;i<localIds.length;i++){const t=data.tracks[localIds[i]],parent=t&&(t.parent||t.giftRemixOf);if(typeof parent==='string'&&parent!==localIds[i]){if(indexById.has(parent)&&indexById.get(parent)!==i)tracks[i].remixOf=indexById.get(parent);else if(!/(версия|ремикс|remix)/i.test(tracks[i].title))tracks[i].title+=' (версия)';}}
 const name=clean(p.name,120)||'Плейлист';
 for(let i=0;i<tracks.length;i++){const saved=data.tracks[localIds[i]].giftSlotId;tracks[i].slotKey=validSlot(saved)?saved:makeSlotKey(name,sourcePositions[i],tracks[i]);}
 return {schema:SCHEMA,version:VERSION,createdAt:new Date(+now).toISOString(),name,tracks};
}
function inspect(packet,now=Date.now()){
 const allowed=['schema','version','createdAt','name','tracks','checksum'];
 if(!obj(packet)||Object.keys(packet).some(k=>!allowed.includes(k))||packet.schema!==SCHEMA||packet.version!==VERSION||typeof packet.createdAt!=='string'||typeof packet.name!=='string'||!clean(packet.name,120)||!Array.isArray(packet.tracks)||!packet.tracks.length||packet.tracks.length>MAX)throw Error('Это не одиночный плейлист Linkbox v2');
 const created=Date.parse(packet.createdAt);if(!Number.isFinite(created)||created>+now+60000||+now-created>180*864e5)throw Error('Срок действия пакета истёк или дата некорректна');
 const tracks=[],trackKeys=['title','artist','duration','sourceUrl','remixOf','slotKey'];
 for(let i=0;i<packet.tracks.length;i++){
  const t=packet.tracks[i];if(!obj(t)||Object.keys(t).some(k=>!trackKeys.includes(k))||typeof t.title!=='string'||typeof t.artist!=='string'||!Number.isFinite(t.duration)||t.duration<0||t.duration>86400)throw Error('Некорректный трек в подарке');
  const title=clean(t.title,300),artist=clean(t.artist,300);if(!title&&!artist)throw Error('В подарке есть трек без названия и исполнителя');
  let url='';if(t.sourceUrl!==undefined){url=safeUrl(t.sourceUrl);if(typeof t.sourceUrl!=='string'||!url)throw Error('В подарке есть небезопасная ссылка');}
  let remixOf=null;if(t.remixOf!==undefined){if(!Number.isInteger(t.remixOf)||t.remixOf<0||t.remixOf>=packet.tracks.length||t.remixOf===i)throw Error('Некорректная связь ремикса');remixOf=t.remixOf;}
  const duration=Math.round(t.duration),slotKey=t.slotKey===undefined?makeSlotKey(clean(packet.name,120),i,{title,artist,duration,...(url?{sourceUrl:url}:{}),...(remixOf!==null?{remixOf}:{})}):t.slotKey;
  if(!validSlot(slotKey))throw Error('Некорректный идентификатор слота подарка');
  tracks.push({id:`gift-${slotKey}`,slotKey,title:title||'Без названия',artist,...(url?{url}:{}),duration,needsSource:!url,exactSource:true,...(remixOf!==null?{remixOf}:{})});
 }
 for(let i=0;i<tracks.length;i++){const target=tracks[i].remixOf;if(Number.isInteger(target))tracks[i].remixSlotKey=tracks[target].slotKey;}
 return {name:clean(packet.name,120),tracks};
}
function project(data,packet,now=Date.now()){
 const gift=inspect(packet,now),original=JSON.parse(JSON.stringify(data)),result=JSON.parse(JSON.stringify(data));
 result.tracks=result.tracks||{};result.order=result.order||[];result.playlists=result.playlists||[];
 const summary={status:'ready',addedTracks:[],addedPlaylists:[],conflicts:[],skippedTracks:[],skippedPlaylists:[],errors:[]};
 const abort=()=>{summary.addedTracks=[];summary.addedPlaylists=[];return {summary,result:original,gift};};
 const ids=[],slots=new Map(),urls=new Map();
 const addUrl=(url,id)=>{const list=urls.get(url)||[];if(!list.includes(id))list.push(id);urls.set(url,list);};
 for(const id of result.order){const t=result.tracks[id];if(!t)continue;if(t.exactSource===true&&validSlot(t.giftSlotId)&&!slots.has(t.giftSlotId))slots.set(t.giftSlotId,id);const url=effectiveSource(t);if(t.exactSource===true&&url)addUrl(url,id);}
 for(const x of gift.tracks){
  let slot=x.slotKey,id=slots.get(slot);
  if(id&&(!sameGiftMetadata(result.tracks[id],x)||(x.url&&effectiveSource(result.tracks[id])!==x.url))){slot=variantSlot(x.slotKey,x);id=slots.get(slot);}
  if(!id&&x.url)id=(urls.get(x.url)||[]).find(candidate=>sameGiftMetadata(result.tracks[candidate],x));
  if(!id){
   id=`gift-${slot}`;const baseId=id;
   if(own(result.removed||{},id)){summary.conflicts.push({kind:'track',id,reason:'local-deletion'});return abort();}
   let suffix=0;while(own(result.tracks,id)){id=baseId+'-'+(++suffix);if(own(result.removed||{},id)){summary.conflicts.push({kind:'track',id,reason:'local-deletion'});return abort();}}
   const host=x.url?new URL(x.url).hostname.toLowerCase():'';
   const cleanTrack={id,title:x.title,artist:x.artist,duration:x.duration,source:host.includes('soundcloud')?'SoundCloud':(x.url?'YouTube':'Подарок друга'),exactSource:true,giftSlotId:slot,...(x.remixSlotKey?{giftRemixSlotKey:x.remixSlotKey}:{})};
   if(x.url)cleanTrack.url=x.url;else cleanTrack.needsSource=true;
   // Deliberately no search/url for unresolved placeholders: playback must wait for explicit user selection.
   result.tracks[id]=cleanTrack;result.order.push(id);summary.addedTracks.push(id);slots.set(slot,id);if(x.url)addUrl(x.url,id);
  }
  ids.push(id);
 }
 for(let i=0;i<gift.tracks.length;i++){const target=gift.tracks[i].remixOf;if(Number.isInteger(target)&&result.tracks[ids[i]]&&summary.addedTracks.includes(ids[i])){result.tracks[ids[i]].giftRemixOf=ids[target];result.tracks[ids[i]].giftRemixSlotKey=gift.tracks[target].slotKey;}}
 const key=`gift-playlist-${hash(gift.name+'|'+ids.join('|'))}`;
 const prev=result.playlists.find(p=>p&&(p.id===key||p.gid===key||p.pcId===key));
 if(prev||own(result.removedPl||{},key)){summary.conflicts.push({kind:'playlist',id:key,reason:prev?'exists':'local-deletion'});return abort();}
 result.playlists.push({id:key,name:gift.name,tracks:ids});summary.addedPlaylists.push(key);
 return {summary,result,gift};
}
function validSlot(v){return typeof v==='string'&&/^s[a-z0-9]+-[a-z0-9]+$/i.test(v)&&v.length<=48;}
function variantSlot(slot,x){const index=slot.slice(0,slot.indexOf('-'));return `${index}-${hash(`${slot}|${clean(x.title,300)}|${clean(x.artist,300)}|${x.duration}|${x.url||''}|${x.remixSlotKey||''}`)}`;}
function sameGiftMetadata(t,x){if(!t||t.exactSource!==true||clean(t.title,300)!==x.title||clean(t.artist,300)!==x.artist||Number(t.duration||0)!==x.duration)return false;const relation=typeof t.giftRemixSlotKey==='string'?t.giftRemixSlotKey:'';return relation===(x.remixSlotKey||'')&&(relation||(!t.giftRemixOf&&!t.parent));}
function makeSlotKey(name,index,t){const url=safeUrl(t.sourceUrl||t.url)||'',remix=Number.isInteger(t.remixOf)?t.remixOf:'';return `s${index.toString(36)}-${hash(`${name}|${clean(t.artist,300)}|${clean(t.title,300)}|${Number(t.duration)||0}|${url}|${remix}`)}`;}
module.exports={SCHEMA,VERSION,bodyFromPlaylist,inspect,project};
