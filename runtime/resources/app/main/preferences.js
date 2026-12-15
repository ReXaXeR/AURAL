'use strict';
const {settings,send,HANDLERS,S}=require('./core');
const HK=require('../src/hotkeys');
const flags='syncMusic syncWeb wave preloadNext gameMode gameNoGpu shazamAuto lyricsTranslate autoDownload likedOffline offlineFolders offlinePaused discord hotkeysOn releasesNotify lookCover phoneServer'.split(' ');
const choices={downloadFormat:['original','mp3','m4a','opus','flac','wav'],lookMode:['dark','light','black'],lookTheme:['neon','ocean','mint','sun','rose','ruby','mono','custom'],searchSource:['yt','sc'],accentWhere:['all','main','mono']};
const ranges={speed:[.5,2],bass:[0,15],reverb:[0,1],crossfade:[0,12],eightDRate:[.03,.5]};
const strings=['profileName','lastfmKey','acoustidKey','discordId'];
const keys=[...flags,...Object.keys(choices),...strings,'fx','lookHue','cacheLimitMb','musicDir','downloadDir','hotkeys','fxPresets'];
function clean(a){
 const p={};
 for(const k of flags)if(typeof a[k]==='boolean')p[k]=a[k];
 for(const [k,v] of Object.entries(choices))if(v.includes(a[k]))p[k]=a[k];
 for(const k of strings)if(typeof a[k]==='string')p[k]=a[k].trim().slice(0,128);
 if(Number.isInteger(a.lookHue)&&a.lookHue>=0&&a.lookHue<=359)p.lookHue=a.lookHue;
 if(Number.isInteger(a.cacheLimitMb)&&a.cacheLimitMb>=256&&a.cacheLimitMb<=10240)p.cacheLimitMb=a.cacheLimitMb;
 if(a.hotkeys){
   for(const v of Object.values(a.hotkeys))if(v&&!HK.normalize(v))throw Error('Проверьте сочетание клавиш');
   p.hotkeys=HK.clean(a.hotkeys);
 }
 if(a.fx){
   const f={...settings().fx};
   for(const [k,[lo,hi]] of Object.entries(ranges))if(Number.isFinite(a.fx[k]))f[k]=Math.max(lo,Math.min(hi,a.fx[k]));
   for(const k of ['keepPitch','normalize','eightD'])if(typeof a.fx[k]==='boolean')f[k]=a.fx[k];
   if(Array.isArray(a.fx.eq)&&a.fx.eq.length===10&&a.fx.eq.every(n=>Number.isFinite(n)&&Math.abs(n)<=12))f.eq=a.fx.eq;
   p.fx=f;
 }
 return p;
}
async function request(tab,name,a){
 const sender=S.win.webContents;
 const call=(ch,...args)=>HANDLERS.get(ch)({sender,senderFrame:sender.mainFrame,browser:true},...args);
 async function apply(p){
   await call('settings:set',p);
   if('offlinePaused' in p)await call('offline:pause',p.offlinePaused);
   send('terminal:in',{action:'preferences',patch:p});
 }
 switch(name){
  case 'preferences':break;
  case 'androidCode':{
    const {phone}=require('./phone'),st=phone.status();
    if(!st.on)throw Error('Включите подключение телефона и сохраните настройки');
    st.urls=st.urls.filter(s=>/^http:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s));
    if(!st.urls.length)throw Error('Подключитесь к домашней сети');
    const key=phone.androidCode(),qr=require('../lib/qr');
    return st.urls.map(url=>{
      const code=url.replace('http://','')+'/'+key;
      return {code,svg:qr.toSvg(qr.encode(code))};
    });
  }
  case 'configure':{
    const p=clean(a);
    if(a.downloadDir==='')p.downloadDir='';
    else if(a.downloadDir){
      if(a.downloadDir!==tab.chosenDir)throw Error('Выберите папку ещё раз');
      p.downloadDir=tab.chosenDir;
    }
    await apply(p);delete tab.chosenDir;break;
  }
  case 'chooseDownload':{
    const dir=await call('dialog:dir');
    if(dir)tab.chosenDir=dir;
    return dir;
  }
  case 'directory':{const dir=await call('dialog:dir');if(dir)await apply({musicDir:dir});break;}
  case 'clearCache':await call('cache:clear');break;
  case 'disconnect':await call('phone:forget',String(a.id));break;
  case 'export':return call('portable:export');
  case 'review':{const r=await call('portable:open');tab.review=r?.token;return r?.summary||null;}
  case 'applyReview':case 'cancelReview':{
    if(!tab.review)throw Error('Выберите пакет заново');
    const r=await call(name==='applyReview'?'portable:apply':'portable:cancel',tab.review);
    tab.review=null;if(r?.applied)send('terminal:in',{action:'imported',value:'Библиотека обновлена'});
    return r;
  }
  default:throw Error('Недоступная операция');
 }
 const s={syncMusic:true,syncWeb:true,...settings()};
 const phone=await call('phone:status');
 return {defaultDir:require("../lib/offline").roots(s.musicDir).lib,values:Object.fromEntries(keys.map(k=>[k,s[k]])),bindings:await call('hotkeys:get'),phone:{urls:phone.urls,devices:(phone.devices||[]).map(d=>({id:d.id,name:d.name}))},cache:await call('cache:size')};
}
module.exports={request,clean};
