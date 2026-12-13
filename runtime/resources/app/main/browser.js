'use strict';
// A private desktop tab, separate from the optional phone server. No LAN
// binding, cookies, URL query credentials or general-purpose IPC endpoint.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {app, shell} = require('electron');
const {ROOT, HANDLERS, S, lib, settings, onSend, send} = require('./core');
const SRC = path.join(ROOT,'src');
const nonce = () => crypto.randomBytes(32).toString('hex');
const tickets=new Map(),sessions=new Map();
const types={'.png':'image/png','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2'};
const content=fs.readFileSync(path.join(SRC,'import.html'));
let starting,progress=null,busy=false;
onSend((ch,d)=>{if(ch==='spotify:progress'&&busy)progress=d;});
const call=(channel,...args)=>HANDLERS.get(channel)({sender:S.win.webContents,browser:true},...args);
async function exclusive(fn){
  if(busy)throw Error('Дождитесь завершения текущего импорта');
  busy=true;progress=null;
  try{return await fn();}finally{busy=false;progress=null;}
}
function imported(text){
  send('terminal:in',{action:'imported',value:text});
  return text;
}
// Import and typed preferences only. The browser never receives the playback state,
// library, OAuth tokens or access to generic renderer IPC.
async function invoke(tab,name,a={}){
  switch(name){
    case 'progress':return tab.downloadProgress||progress;
    case 'status':return {...await call('spotify:status'),id:settings().spotifyClientId||''};
    case 'login':return exclusive(async()=>{
      if(!/^[a-z0-9]{32}$/i.test(a.id))throw Error('Проверьте Client ID. Нужно 32 символа.');
      await call('settings:set',{spotifyClientId:a.id});
      return call('spotify:login');
    });
    case 'logout':return exclusive(()=>call('spotify:logout'));
    case 'lists':return call('spotify:list');
    case 'spotify':case 'archive':return exclusive(async()=>{
      const r=name==='archive'?await call('spotify:importExport'):await call('spotify:import',{
        liked:a.liked===true, playlists:[...new Set(a.playlists)].filter(id=>/^[a-z0-9]{22}$/i.test(id))});
      if(!r)return '';
      const count=r.playlists.reduce((sum,p)=>sum+p.n,0);
      const msg='Spotify · плейлистов '+r.playlists.length+' · треков '+count+' · любимых '+r.liked;
      return imported(msg)+(r.errors?.length?'\n'+r.errors.join('\n'):'');
    });
    case 'file':return exclusive(async()=>{
      const r=await call('playlist:import');
      return r?imported('Импортирован «'+r.playlist.name+'» · '+r.playlist.tracks.length):'';
    });
    case 'preview':return exclusive(async()=>{
      const url=String(a.url||'').trim();
      if(url.length>8192||!(/^(https?:\/\/\S+|spotify:playlist:[a-z0-9]{22})$/i.test(url)))throw Error('Вставьте полную ссылку на музыку');
      const r=await call('link:resolve',url);
      if(!r.tracks.length)throw Error('Нет доступных записей');
      if(r.tracks.length>10000)throw Error('Разделите плейлист на части по 10 000 треков');
      tab.result=r;tab.key=nonce();
      tab.canDownload=/^https?:\/\/(?:(?:[\w-]+\.)*soundcloud\.com|music\.youtube\.com|(?:www\.)?youtube\.com|youtu\.be)\//i.test(url);
      return {key:tab.key,canDownload:tab.canDownload,name:r.name||r.tracks[0].title,warning:r.warning,
        tracks:r.tracks.map(t=>({id:t.id,title:t.title,artist:t.artist,duration:t.duration,had:!!lib.data.tracks[t.id]}))};
    });
    case 'save':return exclusive(async()=>{
      const r=tab.result;
      if(!r||tab.key!==a.key)throw Error('Загрузите список ещё раз');
      const set=new Set(a.indexes);
      const tracks=r.tracks.filter((_,i)=>set.has(i));
      if(!tracks.length)throw Error('Выберите хотя бы один трек');
      const partial=tracks.length!==r.tracks.length;
      const title=String(a.title||r.name||tracks[0].title).trim().slice(0,180);
      const data={...r,tracks,name:title};
      // A selection must never overwrite a previously imported full playlist.
      if(partial){data.url='';delete data.playlists;}
      const x=await call('link:add',{resolved:data,asPlaylist:!!a.playlist});
      if(x.playlist && x.playlist.tracks.length!==tracks.length){
        const ids=tracks.map(t=>t.id);
        if(ids.every(id=>Object.hasOwn(lib.data.tracks,id))){
          x.playlist.tracks=ids;
          lib.save();
        }
      }
      tab.result=null;
      const text=imported('Сохранено · '+tracks.length+(x.playlist?' в «'+x.playlist.name+'»':' в библиотеке'));
      const ids=a.download===true && tab.canDownload ? [...new Set(x.tracks.map(t=>t.id))] : [];
      return {text,ids};
    }).then(async ({text,ids})=>{
      if(!ids.length)return text;
      let ok=0,failed=0,reason='';
      try{
        for(const id of ids){
          tab.downloadProgress={text:'Скачиваю на диск',done:ok+failed,total:ids.length};
          try{
            const t=await call('track:download',id);
            if(!t?.file)throw Error('Загрузка отменена');
            ok++;
          }catch(e){failed++;reason ||= String(e.message).slice(0,180);}
        }
      }finally{tab.downloadProgress=null;}
      return imported(text+' · На диске '+ok+' из '+ids.length+(failed?' · Ошибок '+failed+' · '+reason:''));
    });
    default:return require('./preferences').request(tab,name,a);
  }
}
function serve(req,res) {
  const host='127.0.0.1:'+req.socket.localPort;
  const origin='http://'+host;
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; img-src 'self' data: blob:; font-src 'self' data:; media-src 'none'; worker-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cache-Control','no-store');
  const reply=(status,data='',mime='text/plain')=>{
    res.writeHead(status,{'Content-Type':mime});res.end(data);
  };
  const json=data=>reply(200,JSON.stringify(data),'application/json');
  if(req.headers.host!==host || !req.url.startsWith('/') || req.url.startsWith('//')) return reply(403);
  const url=new URL(req.url,origin), p=url.pathname;
  if(req.method==='POST' && p==='/rpc'){
    const token=req.headers.authorization;
    if(req.headers.origin!==origin || req.headers['content-type']!=='application/json') return reply(403);
    if(tickets.get(token)>Date.now()){
      tickets.delete(token);
      const session=nonce();sessions.set(session,{});
      if(sessions.size>20) sessions.delete(sessions.keys().next().value);
      return json({session});
    }
    if(!sessions.has(token)) return reply(403);
    const parts=[];let bytes=0;
    req.on('data',b=>{bytes+=b.length;if(bytes<=1024*1024)parts.push(b);});
    req.on('end',async()=>{
      if(bytes>1024*1024) return reply(413);
      try{
        const {name,args}=JSON.parse(Buffer.concat(parts).toString('utf8'));
        json({result:await invoke(sessions.get(token),name,args)});
      }catch(e){json({error:String(e.message||e)});}
    });
    return;
  }
  if(req.method!=='GET')return reply(405);
  if(p==='/')return reply(200,content,'text/html; charset=utf-8');
  if(!/^\/(icon-32\.png|(import|preferences)\.(css|js)|fonts\/inter-(latin|cyrillic)(-ext)?\.woff2)$/.test(p))return reply(404);
  fs.readFile(path.join(SRC,p),(err,b)=>err?reply(404):reply(200,b,types[path.extname(p)]));
}
function start(){
  const server=http.createServer((req,res)=>{try{serve(req,res);}catch{res.writeHead(400);res.end();}});
  server.on('clientError',(_e,s)=>s.destroy());
  app.once('before-quit',()=>{server.close();server.closeAllConnections();});
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port+'/'));
  });
}
async function open(page){
  const base=await (starting ||= start().catch(e=>{starting=null;throw e;}));
  const ticket=nonce();
  for(const [k,end] of tickets)if(end<Date.now())tickets.delete(k);
  tickets.set(ticket,Date.now()+90000);
  await shell.openExternal(base+'#'+page+'.'+ticket);
}
module.exports={open};
