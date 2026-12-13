'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const HK=require('../src/hotkeys');
function setup(config) {
  const calls=[], handlers=new Map();
  const vol={value:'80',dispatchEvent:ev=>calls.push(ev.type)};
  const player={vol,Event};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/app/hotkeys'),'utf8'),player);
  const ipcMain={handle(){},on(){}};
  const globalShortcut={
    unregisterAll(){handlers.clear();},
    register(acc,fn){handlers.set(acc,fn);return true;}
  };
  const core={ROOT:__dirname,settings:()=>config,lib:{setSettings:p=>Object.assign(config,p)},
    S:{win:{isDestroyed:()=>false,webContents:{executeJavaScript:src=>vm.runInNewContext(src,player)}}}};
  const ctx={module:{exports:{}},process:{env:{LBX_CLI:'test'}},
    require:id=>({electron:{app:{on(){}},globalShortcut,ipcMain},path:require('node:path'),'../src/hotkeys':HK,'./core':core}[id])};
  vm.runInNewContext(fs.readFileSync(require.resolve('../main/hotkeys'),'utf8'),ctx);
  ctx.module.exports.start();
  return {vol,handlers,calls};
}
test('Only volume is enabled on upgrade, 5% steps, bounded and saved',()=>{
  const config={hotkeysOn:false,hotkeys:{}};
  const {vol,handlers,calls}=setup(config);
  assert.deepEqual([...handlers.keys()],['Ctrl+Alt+Up','Ctrl+Alt+Down']);
  handlers.get('Ctrl+Alt+Up')();
  assert.equal(vol.value,85);
  handlers.get('Ctrl+Alt+Down')();
  assert.equal(vol.value,80);
  assert.deepEqual(calls,['input','change','input','change']);
  for(let i=0;i<30;i++)handlers.get('Ctrl+Alt+Down')();
  assert.equal(vol.value,0);
  for(let i=0;i<25;i++)handlers.get('Ctrl+Alt+Up')();
  assert.equal(vol.value,100);
  config.hotkeysOn=false;
  assert.equal(setup(config).handlers.size,0);
});
test('Custom hotkeys are retained',()=>{
  const config={hotkeysOn:true,hotkeys:{volDown:'Ctrl+F10',volUp:'Ctrl+F11'}};
  const {vol,handlers}=setup(config);
  handlers.get('Ctrl+F10')();assert.equal(vol.value,75);
  handlers.get('Ctrl+F11')();assert.equal(vol.value,80);
  assert.equal(handlers.has('Ctrl+Alt+Up'),false);
});

