const {chromium}=require('playwright-core');
const fs=require('fs'),assert=require('assert/strict');
(async()=>{
 const base=process.argv[2],url=fs.readFileSync(base+'/tab','utf8');
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 const page=await browser.newPage({viewport:{width:935,height:792}});
 const errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,160))});
 page.setDefaultTimeout(12000);
 const snap=name=>page.screenshot({path:'browser-test/'+name+'.png',fullPage:true});
 await page.goto(fs.readFileSync(base+'/settings','utf8'));
 await page.waitForSelector('#opt-wave:enabled');
 assert.ok(await page.isChecked('#opt-wave'));
 await page.uncheck('#opt-wave');
 await page.click('#apply');await page.waitForFunction(()=>document.querySelector('#prefStatus').textContent.includes('сохранены'));
 await page.reload();await page.waitForSelector('#opt-wave:enabled');assert.ok(!await page.isChecked('#opt-wave'));
 await page.check('#opt-wave');await page.click('#apply');await page.waitForFunction(()=>document.querySelector('#prefStatus').textContent.includes('сохранены'));
 await snap('preferences');
 for(let i=1;i<8;i++)await page.locator('#categories button').nth(i).click();
 console.log('PREFERENCES PASS');
 await page.goto('about:blank');
 await page.goto(url);await page.waitForSelector('#client:enabled');
 await page.waitForFunction(()=>document.querySelector('#copy').textContent.includes('callback'));
 assert.equal(new URL(page.url()).hash,'');
 await snap('account');
 const origin=new URL(url).origin,headers={origin,'Content-Type':'application/json'};
 for(const authorization of ['bad',url.split('.').at(-1)]){
  assert.equal((await fetch(origin+'/rpc',{method:'POST',headers:{...headers,authorization},body:'{}'})).status,403);
 }
 for(const path of ['/main.js','/app/player.js','/track/1'])assert.equal((await fetch(origin+path)).status,404);
 assert.ok(await page.evaluate(()=>rpc('control',['play']).then(()=>false,()=>true)));
 await page.goto('about:blank');
 await page.goto(fs.readFileSync(base+'/full','utf8'));await page.waitForSelector('#url:enabled');
 await page.reload();await page.waitForSelector('#url:enabled');
 assert.equal(await page.locator('audio,video,#bPlay').count(),0);
 await page.waitForTimeout(300);await snap('import');
 await page.click('#example');
 assert.equal(await page.locator('.item').count(),8);
 await page.click('#fresh');
 assert.equal(await page.locator('.item input:checked').count(),7);
 await page.click('#fresh');
 await page.setViewportSize({width:390,height:830});await snap('import-mobile');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.setViewportSize({width:1024,height:805});
 await page.click('#fileTab');await page.waitForSelector('#archive');
 await page.click('#linkTab');
 await page.fill('#url','https://open.spotify.com/playlist/37i9dQZF1DWXRqgorJj26U?si=test');
 await page.click('#urlForm button');
 console.log('PASS UI');
 await page.waitForFunction(()=>document.querySelectorAll('.item').length>100||document.querySelector('.error'),null,{timeout:135000});
 console.log('STATUS',await page.textContent('#result'));
 await snap('loaded');const n=await page.locator('.item input:checked').count();assert.ok(n>100);
 await page.click('#save');
 await page.waitForFunction(()=>document.querySelector('#result').textContent.includes('Сохранено'));
 console.log('PASS SAVED',n,await page.textContent('#result'));assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
