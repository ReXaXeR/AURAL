'use strict';
const {ipcMain,dialog}=require('electron'),C=require('./core');
const {createController}=require('./portable-controller');
const filters=[{name:'Пакет Linkbox',extensions:['lbxshare','json']}];
const ctl=createController({getLibrary:()=>C.lib,
  chooseOpen:async()=>{const r=await dialog.showOpenDialog(C.S.win,{title:'Открыть пакет библиотеки',filters,properties:['openFile']});return r.canceled?null:r.filePaths[0];},
  chooseSave:async()=>{const r=await dialog.showSaveDialog(C.S.win,{title:'Сохранить новый пакет библиотеки',defaultPath:'Linkbox.lbxshare',filters});return r.canceled?null:r.filePath;}
});
for(const [channel,fn] of Object.entries({open:()=>ctl.open(),export:()=>ctl.exportFile(),apply:t=>ctl.apply(t),cancel:t=>ctl.cancel(t)})){
 ipcMain.handle('portable:'+channel,(e,...args)=>{
   const wc=C.S.win?.webContents;
   if(!wc||!e||e.sender!==wc||!e.senderFrame||e.senderFrame!==wc.mainFrame||e.senderFrame.url!=='lbx://app/index.html')throw Error('Доступно только в окне приложения');
   return fn(...args);
 });
}
