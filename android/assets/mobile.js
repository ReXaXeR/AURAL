'use strict'
const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(8)),n=>n.toString(16).padStart(2,'0')).join('')
db.device=db.device||uid()
db.lists.forEach(l=>{if(!l.gid){l.gid=uid();l.mt=Date.now()}})
let upcoming=[],sent=null,manual=false,offlineJobs=[],offlineBusy=false,failed=0
const counts=()=>JSON.parse(Phone.counts())
function profile(){
 const c=counts()
 const at=id=>Math.max(c['at:'+id]||0,db.songs[id]?.remote?.lastPlayed||0)
 db.history=[...new Set([...db.history,...db.library.filter(id=>at(id))])].sort((a,b)=>at(b)-at(a)).slice(0,200)
 const picks=Library.rank(db,c,db.queue).filter(id=>!db.offlinePlaying||db.songs[id].saved)
 const favorites=Library.rank(db,c,[],true).map(id=>db.songs[id].artist).filter(Boolean)
 const seed=favorites.length?favorites[db.queue.length%Math.min(favorites.length,4)]:''
 upcoming=picks.slice(0,8)
 Phone.recommend('['+picks.map(pack).join(',')+']',!!db.offlinePlaying,seed)
}
function pcSettings(){
 const host=Phone.pc()
 sheet('СИНХРОНИЗАЦИЯ С ПК','<p class="muted">'+(host?'Подключено · '+esc(host)+'<br>Последний обмен · '+(db.lastSync?new Date(db.lastSync).toLocaleString('ru'):'—'):'На ПК откройте F10 → Подключения. Включите телефон по сети, сохраните и нажмите «Связать с AURAL для Android».')+'</p>'+
 (host?choice('↻ Синхронизировать сейчас',"exchangePC('',true)")+choice((db.autoSync?'● ':'○ ')+'Обмен каждые 5 минут','db.autoSync=!db.autoSync;save();pcSettings()')+choice('Отвязать на телефоне','Phone.unlink();db.lastSync=0;db.autoSync=false;save();pcSettings()'):'')+
 '<p>Код подключения с ПК</p><input id="pcCode" type="text" style="width:100%" autocapitalize="off" autocomplete="off" placeholder="192.168.…:8790/…"><p class="muted">Скопируйте строку из QR-кода камерой телефона. Объединятся треки, лайки, история и плейлисты. Локальные файлы останутся на своих устройствах.</p><button class="primary" onclick="connectPC()">Связать и объединить</button>')
}
function connectPC(){
 const code=by('pcCode').value.trim()
 if(!code)return toast('Введите код с ПК')
 exchangePC(code,true)
}
function exchangePC(code='',explicit=false){
 if(sent)return
 if(!explicit&&(!db.autoSync||!Phone.pc()||document.hidden))return
 sent=Library.exportView(db,counts());manual=explicit
 Phone.exchange(code,JSON.stringify(sent))
 if(explicit){closeSheet();toast('Объединяю библиотеки…')}
}
function finishPC(tag,value){
 if(tag==='pcError'){sent=null;if(manual)toast(value);return}
 try{
    Library.apply(db,JSON.parse(value),sent)
    db.lastSync=Date.now()
    if(db.autoSync===undefined)db.autoSync=true
    refreshProfile()
    if(view===2)tab(2);else render()
    if(manual)toast('Синхронизировано · '+db.library.length+' треков')
 }catch(e){toast('Не удалось прочитать библиотеку ПК')}
 finally{sent=null}
}
function mixIds(){return Library.rank(db,counts(),[],true).slice(0,30)}
function updateOffline(){
 const ranked=mixIds(),check=[...new Set([...ranked,...(db.mixIds||[])])]
 const saved=new Set(JSON.parse(Phone.saved(JSON.stringify(check))))
 for(const id of check)if(db.songs[id])db.songs[id].saved=saved.has(id)
 db.mixIds=check.filter(id=>saved.has(id)).slice(0,30)
}
function offlineMenu(){
 const ids=mixIds()
 sheet('МОЙ ОФЛАЙН-МИКС','<p>Готово · '+db.mixIds.length+' треков</p><p class="muted">До 30 песен по истории, лайкам и знакомым плейлистам. В миксе только доступные без сети записи. Загрузка расходует трафик. Старые файлы останутся в разделе «На диске».</p>'+
 (offlineBusy?choice('Остановить после текущей песни','offlineJobs=[];closeSheet()'):
 ids.length?choice('↓ Обновить и скачать · '+ids.filter(id=>!db.songs[id].saved).length,'beginMix()'):'<p>Послушайте несколько треков или добавьте лайки.</p>'))
}
function beginMix(){
 closeSheet();failed=0
 offlineJobs=mixIds().filter(id=>!db.songs[id].saved)
 nextMix()
}
function nextMix(){
 updateOffline();save()
 offlineBusy=offlineJobs.length>0
 if(view===8||view===2||view===5)render()
 if(!offlineBusy)return toast('В миксе · '+db.mixIds.length+(failed?' · Не скачано '+failed:''))
 const id=offlineJobs.shift()
 Phone.request('download',pack(id),'mixfile:'+id)
}
function gotMix(id,result){
 if(result){db.songs[id].saved=true;add(id)}else failed++
 nextMix()
}
function refreshProfile(){
 profile()
 if(!offlineBusy)updateOffline()
 save()
 if(view===8||view===2||view===4)render()
}
profile();updateOffline();save()
setInterval(()=>exchangePC(),300000)
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden){
    refreshProfile()
    if(Date.now()-(db.lastSync||0)>300000)exchangePC()
 }
})
if(Date.now()-(db.lastSync||0)>300000)exchangePC()
theme();options();tab(0);tick();setInterval(tick,300)
