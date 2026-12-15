'use strict'
let updates=JSON.parse(Phone.updates())
function updateState(next){
 updates=next
 const banner=by('newVersion')
 banner.hidden=!next.latest||!['available','ready'].includes(next.stage)
 banner.textContent='AURAL '+next.latest+(next.stage==='ready'?' · Установить обновление →':' · Доступно обновление →')
 if(!mask.hidden&&by('updatePanel'))updateMenu()
}
function updateMenu(){
 const u=updates
 const size=(u.bytes/1048576).toFixed(1)
 const status={
   idle:'Установлена версия '+u.version,
   checking:'Проверяю выпуски GitHub…',
   current:'Установлена последняя версия',
   available:'Доступна версия '+u.latest+' · '+size+' МБ',
   downloading:'Скачиваю обновление · '+u.progress+'%',
   ready:'Версия '+u.latest+' готова к установке'
 }
 const busy=['checking','downloading'].includes(u.stage)
 sheet('ОБНОВЛЕНИЯ','<div id="updatePanel"><p class="accent">'+esc(status[u.stage])+'</p>'+
   (u.error?'<p>'+esc(u.error)+'</p>':'')+
   (u.stage==='ready'?'<p class="muted">Сохраните изменения. Android запросит подтверждение и закроет плеер при установке. Если появится запрос, разрешите установку для AURAL.</p>'+choice('Установить обновление',"Phone.update('install')"):'')+
   (u.stage==='available'?choice('Скачать сейчас · '+size+' МБ',"Phone.update('download')"):'')+
   choice((u.auto?'● ':'○ ')+'Автообновление по Wi-Fi',"Phone.update('toggle')")+
   choice((u.notifications?'● Уведомления о версиях':'○ Разрешить уведомления'),"Phone.update('notifications')")+
   '<p class="muted">При включённом автообновлении AURAL проверяет версии в фоне примерно каждые 12 часов. Загрузка APK начнётся при открытии приложения по безлимитному Wi-Fi. Вручную можно скачать через мобильную сеть.</p>'+
   (!busy?choice('Проверить сейчас',"Phone.update('check')"):'')+
   '<p class="muted">AURAL '+esc(u.version)+(u.last?'<br>Последняя проверка · '+new Date(u.last).toLocaleString('ru'):'')+'</p></div>')
}
function autoUpdate(){
 if(!document.hidden&&updates.auto)Phone.update('auto')
}
updateState(updates)
setTimeout(autoUpdate,2500)
setInterval(autoUpdate,15*60*1000)
document.addEventListener('visibilitychange',autoUpdate)
