'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('mini',{
  action:key=>ipcRenderer.send('mini:action',key),
  listen:fn=>ipcRenderer.on('mini:update',(_,data)=>fn(data))
});
