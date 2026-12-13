'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID,webcrypto}=require('node:crypto');
const {createReviews}=require('../lib/portable-review');
const {makePacket}=require('../lib/portable-exchange');
const LIMIT=32*1024*1024;
function readPacket(file){
  if(!fs.lstatSync(file).isFile()) throw Error('Выберите обычный файл');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const stat=fs.fstatSync(fd);if(!stat.isFile()||!stat.size||stat.size>LIMIT) throw Error('Недопустимый размер файла');
    const buf=Buffer.alloc(stat.size);let n=0;
    while(n<buf.length){const k=fs.readSync(fd,buf,n,buf.length-n,null);if(!k)throw Error('Файл изменился');n+=k;}
    if(fs.readSync(fd,Buffer.alloc(1),0,1,null))throw Error('Файл изменился');
    return new TextDecoder('utf-8',{fatal:true}).decode(buf);
  }finally{fs.closeSync(fd);}
}
// A fresh temp in the same private profile directory; the original survives failed write/rename.
function replacePrivate(file,text){
  const tmp=path.join(path.dirname(file),'.portable-'+randomUUID()+'.tmp');
  const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(tmp,file);
}
function createController({getLibrary,chooseOpen,chooseSave,clock=Date.now}){
 const session=createReviews(()=>getLibrary().data,(before,after)=>{
   const file=getLibrary().file;replacePrivate(file+'.before-portable',before);replacePrivate(file,after);
 },clock,webcrypto);
 let busy=false,last=null;
 async function choose(fn){if(busy)throw Error('Диалог уже открыт');busy=true;try{return await fn();}finally{busy=false;}}
 return {
   open(){return choose(async()=>{if(last){session.cancel(last);last=null;}const file=await chooseOpen();if(!file)return null;const review=await session.review(readPacket(file));last=review.token;return review;});},
   apply(token){return session.apply(token);},cancel(token){return session.cancel(token);},
   exportFile(){return choose(async()=>{const file=await chooseSave();if(!file)return {saved:false};const text=JSON.stringify(makePacket(getLibrary().data,clock()));
     if(Buffer.byteLength(text)>LIMIT)throw Error('Пакет слишком велик');
     try{fs.writeFileSync(file,text,{flag:'wx',mode:0o600});}catch(e){if(e.code==='EEXIST')throw Error('Файл уже существует — выберите новое имя');throw e;}return {saved:true};});}
 };
}
module.exports={createController};
