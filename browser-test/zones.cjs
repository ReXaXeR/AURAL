const {chromium}=require('playwright-core'),assert=require('assert/strict'),fs=require('fs');
(async()=>{
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
const p=await browser.newPage({viewport:{width:1280,height:720}});
p.setDefaultTimeout(4000);p.on('pageerror',e=>console.log(e.message));
await p.route('http://127.0.0.1:14567/**',r=>r.fulfill({contentType:r.request().url().endsWith('.js')?'text/javascript':r.request().url().endsWith('.css')?'text/css':'text/html',path:'lyrics-cli-0.1.0/dist'+new URL(r.request().url()).pathname}));
await p.addInitScript(()=>{window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async name=>name==='subscribe_overlay'?{visibility:'Editing',windowGeneration:1,protocolVersion:1,seq:1,renderer:'canvas2d',opacity:1,scale:1,showRecord:false}:null};});
await p.goto('http://127.0.0.1:14567/overlay.html');
const zone=p.locator('.zone');await zone.first().waitFor();
const positions=()=>zone.evaluateAll(els=>els.map(b=>[b.offsetLeft,b.offsetTop]));
const before=await positions();
for(let i=0;i<2;i++){
 const [x,y]=before[i];await p.mouse.move(x+50,y+50);await p.mouse.down();
 await p.mouse.move(x+140,y+120,{steps:6});await p.mouse.up();
}
const after=await positions();assert.deepEqual(after,before.map(([x,y])=>[x+90,y+70]));
await p.click('#done');await p.reload();await zone.first().waitFor();
assert.deepEqual(await positions(),after);
await p.click('#reset');assert.deepEqual(await positions(),before);
await p.click('#cancel');assert.deepEqual(await positions(),after);
console.log('PASS drag, save, reload, reset, cancel',after);
}finally{await browser.close();}
})()
