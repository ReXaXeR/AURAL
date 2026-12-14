'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('Search can save a track to one of two same-name lists, without leaving results',async()=>{
 const events=[],handlers={},saved=[],song={id:'song',title:'Title'};
 const playlists=['a','b'].map(id=>({id,name:'Mix',tracks:[]}));
 const lbx={on:(key,fn)=>handlers[key]=fn,terminal:d=>events.push(d),hotkeysGet:async()=>({list:[]}),searchYouTube:async()=>[song]};
 const ctx={window:{lbxReady:Promise.resolve()},lbx,L:{order:[],tracks:{},settings:{},playlists},
   Q:{ids:[],idx:-1},T:id=>id?song:null,mediaTransfer:{attach:()=>({})},terminalThemes:{spectrum(){},publish(){}},
   audio:{paused:true},on(){},vol:{value:10,addEventListener(){}},muted:false,waveOn:()=>true,turntable:{update(){}},
   setInterval(){},isUrlText:()=>false,remember1(){},ensureInLib:async()=>song,errText:String,
   addToPlaylist:async(id,ids)=>{saved.push(id);playlists.find(p=>p.id===id).tracks.push(...ids);}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/app/terminal'),'utf8'),ctx);
 await new Promise(resolve=>setImmediate(resolve));
 const run=handlers['terminal:in'];
 await run({action:'input',value:'yt: track'});
 const rows=events.filter(e=>e.event==='rows').at(-1);
 assert.equal(rows.mode,'result');
 const add={action:'playlistById',index:0,version:rows.version,value:rows.destinations[1].id};
 await run(add);await run(add);
 assert.deepEqual(saved,['b']);
 assert.deepEqual(playlists[1].tracks,['song']);
 assert.equal(events.filter(e=>e.event==='rows').at(-1).mode,'result');
});
