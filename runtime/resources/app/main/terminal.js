'use strict';
// Private JSON-lines channel to the parent console. No listening port.
const {app, ipcMain} = require('electron');
const {send, lib, USER, S} = require('./core');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function local(input) {
  const file = input.trim().replace(/^"(.+)"$/, '$1');
  const ext = path.extname(file).toLowerCase();
  if (!/^[a-z]:[\\/]/i.test(file) || !/^\.(mp3|wav|flac|ogg|opus|m4a|aac|webm)$/.test(ext) || !(await fs.stat(file)).isFile())
    throw Error('Нужен полный путь к аудиофайлу');
  const stat = await fs.stat(file);
  const id = 'local_' + crypto.createHash('sha256').update(JSON.stringify([file,stat.size,stat.mtimeMs])).digest('hex').slice(0,32);
  const dir = path.join(USER,'Audio');
  await fs.mkdir(dir,{recursive:true});
  const copy = path.join(dir,id + ext);
  if (path.resolve(file) !== copy) await fs.copyFile(file,copy);
  const parts = path.basename(file,path.extname(file)).split(' - ');
  const artist = parts.length > 1 ? parts.shift() : '';
  const [track] = lib.addList([{id,artist,title:parts.join(' - '),file:copy,duration:0,url:'',source:'Файл',added:Date.now()}]);
  if (track.file !== copy) lib.update(id,{file:copy});
  if (!track.thumb) await extractCover(track);
  return id;
}

// Only inspect the private audio copy. No caller-supplied input or output path.
async function extractCover(track){
  if (!/^local_[a-f0-9]{32}$/.test(track.id) || !track.file || track.thumb ||
      path.dirname(track.file)!==path.join(USER,'Audio')) return;
  const dir=path.join(USER,'covers');
  const file=path.join(dir,track.id+'.jpg');
  try {
    await fs.mkdir(dir,{recursive:true});
    const ff=require('../lib/bins').ownBin('ffmpeg');
    if (!ff) return;
    await require('node:util').promisify(require('node:child_process').execFile)(ff,[
      '-nostdin','-v','error','-protocol_whitelist','file','-i',track.file,
      '-map','0:v:0','-frames:v','1','-vf','scale=400:400:force_original_aspect_ratio=decrease',
      '-q:v','3','-y',file],{windowsHide:true,timeout:4500});
    if (lib.data.tracks[track.id] && !track.thumb && (await fs.stat(file)).size>0){
      const t=lib.update(track.id,{thumb:require('node:url').pathToFileURL(file).href});
      send('track:changed',t);
    }
  } catch { /* No embedded picture. Use the record label. */ }
}


exports.connect = function(win) {
  const browser=require('./browser');
  const mini=require('./mini');
  const net = require('node:net');
  const server = net.createServer();
  const queued = [];
  let socket;
  const out = data => {
    const row = JSON.stringify(data)+'\n';
    if (!socket) queued.push(row);
    else if (!socket.destroyed) socket.write(row);
  };
  const checked=new Set();
  let ready = false;
  const pending = [];
  const quit = () => { if (!S.quitting) { S.quitting = true; app.quit(); } };
  server.on('error',quit);
  ipcMain.on('terminal:out',(e,d)=>{
    if (e.sender !== win.webContents || !d) return;
    if(d.event==='state'||d.event==='cover')mini.update(d);
    out(d);
    if (d.event==='state' && d.id?.startsWith('local_') && !checked.has(d.id)){
      checked.add(d.id);
      const t=lib.data.tracks[d.id]; if (t && !t.thumb) void extractCover(t);
    }
    if (d.event === 'ready') {
      ready = true;
      for (const msg of pending.splice(0)) send('terminal:in',msg);
    }
  });
  win.webContents.on('render-process-gone',quit);
  win.webContents.on('did-start-loading',()=>{ready=false;});
  server.on('connection',peer=>{
    if (socket) return peer.destroy();
    socket=peer; server.close(); peer.on('error',quit);
    for(const row of queued.splice(0)) socket.write(row);
    const input = require('node:readline').createInterface({input:peer,terminal:false});
    input.on('close',quit);
    input.on('line',async line=>{
      try {
        const msg=JSON.parse(line);
        if (msg.action==='trayHover')return mini.hover(msg.phase);
        if (msg.action==='exit') return quit();
        if(['import','spotify','settings'].includes(msg.action)){
          await browser.open(msg.action);
          out({event:'notice',text:msg.action==='settings'?'Настройки в браузере':'Импорт в браузере · '+(msg.action==='spotify'?'Аккаунт Spotify':'Ссылка или файл')});
          return;
        }
        if (msg.action==='input' && /^"?[a-z]:[\\/]/i.test(msg.value)) {
          msg.value = await local(msg.value);
          msg.action = 'local';
        }
        if (ready) send('terminal:in',msg); else pending.push(msg);
      } catch(e) { out({event:'notice',text:e.message}); }
    });
  });
  server.listen('\\\\.\\pipe\\lyrics-cli-'+process.env.LBX_CLI);
  setTimeout(()=>{ if (!socket) quit(); },30000).unref();
  out({event:'boot'});
};

