'use strict';
const crypto=require('crypto');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const SY=require('./sync');

// A phone may already know the same URL under its Android cache ID.
function canonical(view,data){
  const local=SY.view(data), urls=new Map(), aliases={};
  const key=t=>{
    const url=t.url||'';
    const yt=url.match(/^https:\/\/(?:(?:www\.|music\.)?youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/);
    return yt?'yt:'+yt[1]:url||('search:'+String(t.search||'').trim().toLowerCase());
  };
  for(const id of local.order)urls.set(key(local.tracks[id]),id);
  const input=SY.clean(view), tracks={};
  for(const id of input.order){
    const t=input.tracks[id],k=key(t);
    if(!SY.playable(t))continue;
    const target=local.tracks[id]?id:urls.get(k)||id;
    urls.set(k,target);
    aliases[id]=target;
    const pc=local.tracks[target];
    const legacy=pc?Math.max(0,(pc.plays||0)-Object.values(pc.pd||{}).reduce((s,n)=>s+n,0)):0;
    tracks[target]={...t,id:target,p0:Math.max(t.p0||0,legacy)};
  }
  return {aliases,view:{v:1,richPositions:true,tracks,order:Object.keys(tracks),playlists:input.playlists.map(p=>({
    ...p,tracks:p.tracks.map(id=>aliases[id]).filter(Boolean)
  }))}};
}

function create(ctx){
  const pending=new Map();
  function issue(){
    const code=crypto.randomBytes(18).toString('base64url');
    const key=hash('aural:'+code),id=hash(key).slice(0,24);
    pending.clear();
    pending.set(id,{key,expires:Date.now()+600000});
    return code;
  }
  function exchange({id,iv,box}){
    if(!/^[a-f0-9]{24}$/.test(id))throw Error('id');
    const settings=ctx.lib.data.settings;
    let dev=(settings.devices||[]).find(d=>d.id===id&&d.auralKey);
    const invite=pending.get(id);
    if(!dev&&(!invite||invite.expires<Date.now()))throw Error('expired');
    const key=Buffer.from(dev?dev.auralKey:invite.key,'hex');
    const bytes=Buffer.from(box,'base64');
    const decoder=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64'));
    decoder.setAAD(Buffer.from('aural/request'));
    decoder.setAuthTag(bytes.subarray(-16));
    const {seq,view}=JSON.parse(Buffer.concat([decoder.update(bytes.subarray(0,-16)),decoder.final()]).toString('utf8'));
    if(!Number.isSafeInteger(seq)||seq<=(dev?.auralSeq||0)||view?.v!==1||!Array.isArray(view.order))throw Error('invalid');
    const input=canonical(view,ctx.lib.data);
    let credential;
    if(!dev){
      credential=crypto.randomBytes(18).toString('base64url');
      const auralKey=hash('aural:'+credential);
      dev={id:hash(auralKey).slice(0,24),name:'AURAL · Android',auralKey,added:Date.now(),seen:Date.now()};
      settings.devices=[...(settings.devices||[]),dev];
      pending.delete(id);
    }
    dev.auralSeq=seq;
    const merged=ctx.sync(input.view,dev);
    const nonce=crypto.randomBytes(12);
    const cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(Buffer.from('aural/response/'+iv));
    const result=JSON.stringify({view:merged.view,aliases:input.aliases,credential});
    return {iv:nonce.toString('base64'),box:Buffer.concat([cipher.update(result,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64')};
  }
  return {issue,exchange};
}
module.exports={create};
