const assert=require('node:assert/strict'),fs=require('node:fs'),cp=require('node:child_process')
const run=require('node:util').promisify(cp.execFile)
const Library=require('./assets/library')
process.env.LBX_PHONE_PORT='39843'
const {createPhoneServer}=require('../runtime/resources/app/lib/phone')
const {directPeer}=require('../runtime/resources/app/lib/direct-peer')
const song=(id,artist)=>({id,title:'Трек '+id,artist,url:'https://soundcloud.com/test/'+id})
const data={tracks:{a:{...song('a','X'),plays:4,lastPlayed:15},b:song('b','X'),c:song('c','Y')},order:['a','b','c'],playlists:[{id:'pc',name:'Тест',tracks:['a','b','a']}],settings:{}}
const lib={data,save(){}}
const server=createPhoneServer({cacheDir:'out',loopbackOnly:true,lib,...directPeer(lib)})
const db={device:'mobile11',songs:{alias:{...song('a','X'),id:'alias',saved:true},z:song('z','Z'),local:{id:'local',saved:true}},library:['alias','z','local'],lists:[{name:'Android',gid:'android',ids:['z','local','alias']}],likes:['alias'],history:['alias']}
const counts={alias:2,'at:alias':Date.now()}
async function test(){
 fs.mkdirSync('out/test',{recursive:true})
 const src=fs.readFileSync('java/AuralSync.java','utf8').replace('(10\\\\.','(127\\\\.|10\\\\.')
 fs.writeFileSync('out/test/AuralSync.java',src)
 fs.writeFileSync('out/test/Driver.java','package io.rexaxer.lyricscli; public class Driver {public static void main(String[] a)throws Exception{System.out.print(AuralSync.exchange(a[0],Long.parseLong(a[1]),java.nio.file.Files.readString(java.nio.file.Paths.get("out/test/view.json"))));}}')
 cp.execFileSync('javac',['-encoding','UTF-8','-cp','sdk/json.jar','-d','out/test','out/test/Driver.java','out/test/AuralSync.java'])
 server.start()
 let code='127.0.0.1:'+server.PORT+'/'+server.androidCode()
 async function sync(seq){
    const view=Library.exportView(db,counts)
    fs.writeFileSync('out/test/view.json',JSON.stringify(view))
    const result=await run('java',['-Dfile.encoding=UTF-8','-cp','sdk/json.jar;out/test','io.rexaxer.lyricscli.Driver',code,String(seq)])
    const response=JSON.parse(result.stdout)
    if(response.credential)code=code.split('/')[0]+'/'+response.credential
    Library.apply(db,response,view)
 }
 await sync(1)
 assert.equal(data.tracks.a.liked,true)
 assert.equal(data.tracks.a.plays,6)
 assert.equal(data.order.length,4)
 assert.equal(db.library.length,5)
 assert.deepEqual(db.lists.find(l=>l.gid==='pc').ids,['alias','b','alias'])
 assert.deepEqual(db.lists.find(l=>l.gid==='android').ids,['z','local','alias'])
 assert.equal(db.songs.alias.saved,true)
 assert.equal(Library.rank(db,counts,['alias'])[0],'b')
 assert.equal(Library.rank(db,counts,[],true)[0],'alias')
 db.likes=[];db.songs.alias.lt=Date.now()
 await sync(2)
 assert.equal(data.tracks.a.liked,false)
 assert.equal(data.tracks.a.plays,6)
 assert.equal(data.playlists.length,2)
 assert.equal(data.settings.devices.length,1)
 await assert.rejects(sync(2))
 server.forget(data.settings.devices[0].id)
 await assert.rejects(sync(3))
 console.log('Java ↔ PC sync, recommendation, replay and unlink checks OK')
}
test().finally(()=>server.stop())
