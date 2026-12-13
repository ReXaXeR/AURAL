'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm');
const code=fs.readFileSync(require.resolve('../main/browser'),'utf8');
async function save(url, download){
  const ids=[],tab={},tracks=['a','b','b','c','d'].map(id=>({id,title:id}));
  const ctx=vm.createContext({lib:{data:{tracks:{}}},nonce:()=> 'key',send(){},
    call:async(channel,data)=>{
      if(channel==='link:resolve') return {tracks};
      if(channel==='link:add') return data.resolved;
      assert.equal(channel,'track:download');
      ids.push(data);
      if(data==='b')throw Error('unavailable');
      return {file:'saved.opus'};
    }});
  vm.runInContext('let busy=false,progress=null;'+code.slice(code.indexOf('async function exclusive'),code.indexOf('function serve(')),ctx);
  const p=await ctx.invoke(tab,'preview',{url});
  const result=await ctx.invoke(tab,'save',{key:p.key,indexes:[0,1,2,4],download});
  return {ids,result};
}
test('Download selected songs once and continue after a failed track',async()=>{
  for(const url of ['https://on.soundcloud.com/example','https://music.youtube.com/playlist?list=test']){
    const {ids,result}=await save(url,true);
    assert.deepEqual(ids,['a','b','d']);
    assert.match(result,/На диске 2 из 3/);
    assert.match(result,/unavailable/);
    assert.deepEqual((await save(url,false)).ids,[]);
  }
  assert.deepEqual((await save('https://soundcloud.com.example.org/a',true)).ids,[]);
});
