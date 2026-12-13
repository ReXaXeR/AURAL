'use strict';
const {BrowserWindow,ipcMain,screen}=require('electron');
const path=require('path');
const {ROOT,send,S}=require('./core');
let win,showTimer,hideTimer,disposeTimer,inside=false,overIcon=false,ready=false;
let state={},cover={};
function hide(){
  clearTimeout(showTimer);clearTimeout(hideTimer);
  inside=false;
  if(!win)return;
  win.hide();
  clearTimeout(disposeTimer);
  disposeTimer=setTimeout(()=>win?.destroy(),15000);
}
function leave(){
  clearTimeout(hideTimer);
  hideTimer=setTimeout(()=>{if(!inside&&!overIcon)hide();},650);
}
function update(event){
  if(event.event==='state')state=event;
  else cover=event;
  if(win?.isVisible()&&ready)win.webContents.send('mini:update',event);
}
function reveal(){
  if(!ready||!win||!overIcon||S.quitting)return;
  clearTimeout(disposeTimer);
  const p=screen.getCursorScreenPoint(),area=screen.getDisplayNearestPoint(p).workArea;
  const [width,height]=win.getSize();
  const x=Math.max(area.x,Math.min(p.x-width/2,area.x+area.width-width));
  const y=p.y-height-10>=area.y?p.y-height-10:Math.min(p.y+10,area.y+area.height-height);
  win.setPosition(Math.round(x),Math.round(y));
  win.webContents.send('mini:update',cover);
  win.webContents.send('mini:update',state);
  win.showInactive();
}
function open(){
  if(win)return reveal();
  ready=false;
  win=new BrowserWindow({width:340,height:204,show:false,frame:false,resizable:false,
    skipTaskbar:true,alwaysOnTop:true,focusable:false,backgroundColor:'#16151d',
    webPreferences:{preload:path.join(__dirname,'mini-preload.js'),sandbox:true,contextIsolation:true}});
  win.setAlwaysOnTop(true,'pop-up-menu');
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.on('closed',()=>{win=null;ready=false;clearTimeout(disposeTimer);});
  win.webContents.once('did-finish-load',()=>{ready=true;reveal();});
  win.loadFile(path.join(ROOT,'src','mini.html')).catch(()=>win?.destroy());
}
function hover(phase){
  overIcon=phase==='enter';
  clearTimeout(showTimer);
  if(overIcon){
    clearTimeout(disposeTimer);
    clearTimeout(hideTimer);
    showTimer=setTimeout(open,240);
  }else if(phase==='close')hide();
  else leave();
}
ipcMain.on('mini:action',(event,key)=>{
  if(!win||event.sender!==win.webContents)return;
  if(key==='enter'){inside=true;clearTimeout(hideTimer);return;}
  if(key==='leave'){inside=false;leave();return;}
  if(key==='close')return hide();
  if(key==='back'||key==='forward')send('terminal:in',{action:'seek',value:key==='back'?'-10':'10'});
  if(['prev','toggle','next'].includes(key))send('terminal:in',{action:key});
});
module.exports={hover,update};
