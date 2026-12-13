'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
test('Only the folder picked in this browser session can be saved with a download format',async()=>{
  const settings={musicDir:'Music',downloadFormat:'original'},tab={};
  const core={S:{win:{webContents:{}}},settings:()=>settings,send(){},HANDLERS:new Map([
    ['dialog:dir',()=> 'Disk/Music'],['settings:set',(_,p)=>Object.assign(settings,p)],
    ['phone:status',()=>({})],['hotkeys:get',()=>({})],['cache:size',()=>0]
  ])};
  const ctx={module:{exports:{}},require:id=>id==='./core'?core:require(id)};
  vm.runInNewContext(fs.readFileSync(require.resolve('../main/preferences'),'utf8'),ctx);
  const {request,clean}=ctx.module.exports;
  const downloadDir=await request(tab,'chooseDownload',{});
  assert.equal(settings.downloadDir,undefined);
  await assert.rejects(request({},'configure',{downloadDir}));
  const result=await request(tab,'configure',{downloadDir,downloadFormat:'mp3'});
  assert.equal(result.values.downloadDir,'Disk/Music');
  assert.equal(result.values.downloadFormat,'mp3');
  assert.equal(clean({downloadFormat:'unknown'}).downloadFormat,undefined);
  assert.equal((await request(tab,'configure',{downloadDir:''})).values.downloadDir,'');
});
