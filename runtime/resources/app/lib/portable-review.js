'use strict';
// Portable review engine shared by the Android WebView and Electron main; persistence is injected.
const {buildBody,checksumText,project}=require('./portable-core');
const LIMIT=32*1024*1024;
const encoder=new TextEncoder();
function bounded(text){
  if(typeof text!=='string' || !text.length || text.length>LIMIT || encoder.encode(text).byteLength>LIMIT) throw Error('Недопустимый размер пакета');
  return text;
}
async function digest(body,provider=globalThis.crypto){
  const sum=await provider.subtle.digest('SHA-256',encoder.encode(checksumText(body)));
  return Array.from(new Uint8Array(sum),b=>b.toString(16).padStart(2,'0')).join('');
}
async function exportText(library,now){
  const body=buildBody(library,now);return bounded(JSON.stringify({...body,checksum:await digest(body)}));
}
async function exportPlaylistText(library,id,now){
  const body=require('./portable-playlist').bodyFromPlaylist(library,id,now);
  return bounded(JSON.stringify({...body,checksum:await digest(body)}));
}
function projectAny(library,packet,hash,now){
  if(packet?.schema==='linkbox-playlist-share'&&packet.version===2){
    if(!exactKeys(packet,['schema','version','createdAt','name','tracks','checksum'])||!Array.isArray(packet.tracks)||!packet.tracks.every(t=>exactKeys(t,['title','artist','duration','sourceUrl','remixOf','slotKey'])))throw Error('В пакете есть лишние поля: подарок содержит только общедоступные метаданные');
    if(packet.checksum!==hash)return {summary:{status:'invalid',errors:['checksum-mismatch']},result:library};
    return require('./portable-playlist').project(library,packet,now);
  }
  if(packet?.schema==='linkbox-playlist-share')throw Error('Одиночный плейлист v2 не поддерживается старым читателем Linkbox. Откройте его в новой версии.');
  return project(library,packet,hash,now);
}
async function previewText(library,text,now){
  const packet=JSON.parse(bounded(text));
  if(packet?.schema==='linkbox-playlist-share')throw Error('Одиночный плейлист v2 не поддерживается этим читателем. Откройте его через «Подарок → Просмотр» в новой версии.');
  const hash=await digest(packet),{summary}=project(library,packet,hash,now);
  if(summary.status!=='ready') throw Error('Пакет не принят: '+summary.errors.join(', '));
  return summary;
}
function exactKeys(value,allowed){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));}
async function inspectGiftText(text,now){
  const packet=JSON.parse(bounded(text)),hash=await digest(packet),solo=require('./portable-playlist');
  if(packet?.schema===solo.SCHEMA&&packet.version===solo.VERSION){
    if(!exactKeys(packet,['schema','version','createdAt','name','tracks','checksum'])||!Array.isArray(packet.tracks)||packet.tracks.some(t=>t&&typeof t==='object'&&!Array.isArray(t)&&!exactKeys(t,['title','artist','duration','sourceUrl','remixOf','slotKey'])))throw Error('В пакете есть лишние поля: подарок содержит только общедоступные метаданные');
    if(packet.checksum!==hash)throw Error('Контрольная сумма не совпала');
    const gift=solo.inspect(packet,now),body={schema:solo.SCHEMA,version:solo.VERSION,createdAt:packet.createdAt,name:gift.name,tracks:gift.tracks.map(t=>({title:t.title,artist:t.artist,duration:t.duration,...(t.url?{sourceUrl:t.url}:{}),...(Number.isInteger(t.remixOf)?{remixOf:t.remixOf}:{}),slotKey:t.slotKey}))};
    return {...gift,reviewText:bounded(JSON.stringify({...body,checksum:await digest(body)}))};
  }
  if(packet?.schema==='linkbox-portable-exchange'&&packet.version===1){
    const {safeUrl}=require('./portable-core'),stamp=Date.parse(packet.createdAt),current=+(now===undefined?Date.now():now);
    if(!exactKeys(packet,['schema','version','createdAt','tracks','playlists','checksum'])||packet.checksum!==hash||!Array.isArray(packet.tracks)||packet.tracks.length>5000||!Array.isArray(packet.playlists)||packet.playlists.length!==1||!Number.isFinite(stamp)||stamp>current+60000||current-stamp>180*864e5)throw Error('Подарок v1 должен содержать одну проверенную подборку без скрытой библиотеки');
    const playlist=packet.playlists[0];
    if(!exactKeys(playlist,['id','name','tracks'])||!Array.isArray(playlist.tracks)||!playlist.tracks.length||playlist.tracks.length>5000||new Set(playlist.tracks).size!==playlist.tracks.length||!packet.tracks.every(t=>t&&t.liked===false&&exactKeys(t,['id','title','artist','album','duration','liked','url','source'])))throw Error('Подарок v1 содержит дополнительные, повторные или личные данные');
    const ids=new Set(playlist.tracks);if(ids.size!==packet.tracks.length||packet.tracks.some(t=>!ids.has(t.id)))throw Error('Подарок v1 содержит треки вне видимой подборки');
    const blank={tracks:{},order:[],playlists:[]},validated=project(blank,packet,hash,now);
    if(validated.summary.status!=='ready'||validated.summary.skippedTracks.length||validated.summary.skippedPlaylists.length||validated.summary.addedTracks.length!==packet.tracks.length)throw Error('В подарке v1 есть некорректные треки');
    const byId=new Map(packet.tracks.map(t=>[t.id,t]));
    const body={schema:solo.SCHEMA,version:solo.VERSION,createdAt:packet.createdAt,name:playlist.name,tracks:playlist.tracks.map(id=>{const t=byId.get(id),url=safeUrl(t.url);return {title:t.title,artist:t.artist,duration:t.duration,...(url?{sourceUrl:url}:{})};})};
    const gift=solo.inspect(body,now),reviewPacket={...body,checksum:await digest(body)};
    return {...gift,reviewText:bounded(JSON.stringify(reviewPacket))};
  }
  throw Error('Неподдерживаемый формат подарочного плейлиста');
}
// One foreground review; never trust result objects or paths supplied by a renderer.
function createReviews(getData, persist, clock=Date.now, provider=globalThis.crypto){
  let pending=null, generation=0;
  async function review(text){
    const seq=++generation;pending=null;
    const packet=JSON.parse(bounded(text)), hash=await digest(packet,provider);
    if(seq!==generation) throw Error('Предпросмотр заменён');
    const local=getData(), now=clock(), {summary,result}=projectAny(local,packet,hash,now);
    if(summary.status!=='ready') throw Error('Пакет не принят: '+summary.errors.join(', '));
    const token=Array.from(provider.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
    const added=new Set(summary.addedPlaylists);
    const items={tracks:summary.addedTracks.slice(0,8).map(id=>({title:result.tracks[id].title,artist:result.tracks[id].artist,...(result.tracks[id].needsSource===true?{needsSource:true}:{})})),playlists:result.playlists.filter(p=>added.has(p.id)).slice(0,8).map(p=>({name:p.name}))};
    if(Array.isArray(packet.tracks)&&packet.schema==='linkbox-playlist-share')items.gift=require('./portable-playlist').inspect(packet,now);
    pending={token,until:Math.min(now+5*60e3,Date.parse(packet.createdAt)+180*864e5),before:JSON.stringify(local),result,summary};
    return {token,summary,items};
  }
  function cancel(token){if(pending && pending.token===token){pending=null;++generation;return true;}return false;}
  function apply(token){
    const p=pending;if(!p || p.token!==token)throw Error('Нужен новый предпросмотр');
    cancel(token);const local=getData();
    if(clock()>p.until || JSON.stringify(local)!==p.before)throw Error('Данные изменились или время истекло. Откройте файл заново');
    if(!p.summary.addedTracks.length && !p.summary.addedPlaylists.length)return {applied:false};
    // Synchronous commit: while writing, no other JS handler can change the library.
    persist(p.before,JSON.stringify(p.result));
    for(const id of p.summary.addedTracks){local.tracks[id]=p.result.tracks[id];local.order.push(id);}
    local.playlists.push(...p.result.playlists.slice(local.playlists.length));
    return {applied:true};
  }
  return {review,cancel,apply};
}
module.exports={exportText,exportPlaylistText,previewText,inspectGiftText,createReviews};
