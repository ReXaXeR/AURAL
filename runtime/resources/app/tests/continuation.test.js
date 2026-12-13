'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../src/app/player'),'utf8');
const next=source.slice(source.indexOf('function next(auto'),source.indexOf('function reloadIfCurrent'));
function setup(enabled=true){
 const events=[];
 const ctx=vm.createContext({Q:{idx:1,ids:['a','b'],repeat:'off'},audio:{pause:()=>events.push('pause')},qGen:1,
 waveOn:()=>enabled,playableNow:()=>true,T:id=>id,load:()=>events.push(ctx.Q.idx)});
 vm.runInContext(next,ctx);
 return {ctx,events};
}
test('Continuation plays a new song, or starts over if suggestions are unavailable',async()=>{
 for(const ok of [true,false]){
  const {ctx,events}=setup();
  ctx.waveExtend=async()=>{if(ok)ctx.Q.ids.push('c');return ok;};
  ctx.next(true);await Promise.resolve();assert.deepEqual(events,[ok?2:0]);
 }
});
test('Disabled continuation and replacement of queue during lookup',async()=>{
 const off=setup(false);off.ctx.next(true);assert.deepEqual(off.events,['pause']);
 const {ctx,events}=setup();ctx.waveExtend=async()=>false;ctx.next(true);ctx.qGen++;await Promise.resolve();assert.deepEqual(events,[]);
});

const wave=fs.readFileSync(require.resolve('../src/app/wave'),'utf8').split('async function startMyWave')[0];
test('Prefetch follows the final ten queue entries, even in a short queue with duplicates',async()=>{
 for(const ids of [Array.from({length:15},(_,i)=>String(i)),['a','b','a'],['a']]){
  let query;
  const Q={ids:[...ids],base:[...ids],idx:Math.max(0,ids.length-3),waveIds:new Set()};
  const ctx=vm.createContext({Q,L:{settings:{},tracks:{}},qGen:2,netOnline:true,hist:['other'],T:id=>id,
    tmp:new Map(),renderQueue(){},saveQueue(){},lbx:{waveMore:async p=>{query=p;return [{id:'new'}];}}});
  vm.runInContext(wave,ctx);
  assert.equal(await ctx.waveExtend(),true);
  assert.deepEqual([...query.seeds],[...new Set(ids.slice(-10).reverse())]);
  assert.equal(query.n,10);
  assert.ok(query.excludeIds.includes('other'));
  assert.equal(Q.ids.at(-1),'new');
 }
});
test('All ten seeds contribute in order and one provider failure does not stop the others',async()=>{
 const code=fs.readFileSync(require.resolve('../main/discover'),'utf8');
 let handler,active=0,peak=0;
 const ctx=vm.createContext({ipcMain:{handle:(_,fn)=>{handler=fn;}},findTrack:id=>({id}),remember:x=>x,
   simOpts:()=>({}),SIM:{trackKey:t=>t.id,similar:async t=>{
    peak=Math.max(peak,++active);await Promise.resolve();active--;
    if(t.id===3)throw Error('offline');
    return [{id:'s'+t.id}];
   }}});
 vm.runInContext(code.slice(code.indexOf("ipcMain.handle('wave:more'"),code.indexOf('const HOME_FILE')),ctx);
 const seeds=Array.from({length:10},(_,i)=>i);
 const result=await handler(null,{seeds,n:10,excludeIds:['s2']});
 assert.deepEqual(Array.from(result,t=>t.id),['s0','s1','s4','s5','s6','s7','s8','s9']);
 assert.ok(peak<=4);
});
