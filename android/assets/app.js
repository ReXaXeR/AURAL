'use strict'
const $=s=>document.querySelector(s), by=id=>document.getElementById(id)
const paths={
 play:'M6 4L20 12 6 20Z',pause:'M6 4h4v16H6zM14 4h4v16h-4z',
 next:'M5 5L16 12 5 19ZM19 5v14',prev:'M19 5L8 12 19 19ZM5 5v14',
 mix:'M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3q2 0 4-3M14 9q2-3 4-3h3m-3-3 3 3-3 3',
 repeat:'M3 11V8a2 2 0 0 1 2-2h15l-3-3m0 6 3-3M21 13v3a2 2 0 0 1-2 2H4l3 3m0-6-3 3',
 folder:'M2 5h8l2 3h10v12H2zM12 11v6m-3-3h6',
 search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',
 settings:'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4h4v4H8zM14 10h4v4h-4zM6 16h4v4H6z',
 wave:'M2 12h4l3-8 5 16 3-8h5',volume:'M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12'
}
const icon=k=>'<svg viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>'
document.querySelectorAll('[data-icon]').forEach(b=>b.innerHTML=icon(b.dataset.icon))
const esc=v=>String(v||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
const time=v=>Math.floor(v/60)+':'+String(Math.floor(v%60)).padStart(2,'0')
const db=Object.assign({songs:{},library:[],likes:[],lists:[],queue:[],history:[],theme:0,mode:0,volume:100,mix:false,repeat:0,wave:true,offset:0},JSON.parse(Phone.read()))
const save=()=>Phone.write(JSON.stringify(db))
const main=$('main'), query=by('q'), seek=by('seek'), mask=by('mask')
let view=0, list=-1, rows=[], results=[], state={}, current='', selected='', attaching='', searchId=0, busy=false, dragging=false, timer, lines=[], line=-1, error='', searchText='', follow=0
const tabs=['Библиотека','Лайки','Плейлисты','Очередь','История','На диске','Поиск','Текст','Офлайн-микс']
const themes=['Терминал','Неон','Океан','Мята','Закат','Роза','Рубин','Графит','Свой цвет','По обложке']
const colors=['#5fe8c0','#9b5cff','#4d8dff','#3ddc84','#ff8a3d','#ff5fa8','#ff4d5e','#ececf1']
const light=['#087658','#7c3aed','#2563eb','#16a34a','#c2410c','#db2777','#be185d','#1c1c22']
let coverColor=''
function theme(){
 const palette=db.mode===1?['#f6f8fb','#17202d','#546075','#d6dee9','#e7ecf4']:[db.mode?'#000':'#0c131e','#eaf1f9','#8da1b9','#223040','#131f2e']
 const a=(db.mode===1?light:colors)[db.theme]||(db.theme===8?db.custom:coverColor)||(db.mode===1?light:colors)[0]
 ;['bg','fg','dim','line','panel','a'].forEach((k,i)=>document.documentElement.style.setProperty('--'+k,palette.concat(a)[i]))
}
function toast(s){clearTimeout(timer);by('toast').hidden=false;by('toast').textContent=s;timer=setTimeout(()=>by('toast').hidden=true,3000)}
function sheet(title,body){
 mask.hidden=false
 by('sheet').innerHTML='<div class="bar"><strong class="grow ell">'+esc(title)+'</strong><button onclick="closeSheet()">✕</button></div>'+body
 by('sheet').scrollTop=0
}
function closeSheet(){mask.hidden=true}
function back(){if(!mask.hidden)closeSheet();else if(view!==0)tab(view===2&&list>=0?2:0);else return false;return true}
const choice=(label,fn)=>'<button class="choice" onclick="'+fn+'">'+esc(label)+'</button>'
function options(){
 Phone.options(db.volume,db.repeat,db.mix,db.wave)
 by('mix').className=db.mix?'on':''
 by('repeat').className=db.repeat?'on':''
 by('repeat').innerHTML=icon('repeat')+(db.repeat===1?'¹':'')
 by('wave').className=db.wave?'on':''
 by('wave').innerHTML=icon('wave')+' Волна'
 by('volume').innerHTML=icon('volume')+' '+db.volume+'%'
}
function option(k){db[k]=k==='repeat'?(db[k]+1)%3:!db[k];options();save();if(view===3)render();toast(k==='repeat'?['Повтор выключен','Повтор трека','Повтор очереди'][db.repeat]:(k==='mix'?'Микс':'Волна')+(db[k]?' включена':' выключена'))}
function settings(){
 sheet('НАСТРОЙКИ','<div class="bar">Звук<input type="range" value="'+db.volume+'" style="--progress:'+db.volume+'%" oninput="db.volume=+this.value;this.style.setProperty(\'--progress\',this.value+\'%\');options()" onchange="save()"></div>'+
 choice('↻ Обновления · '+updates.version+(updates.latest?' → '+updates.latest:''),'updateMenu()')+
 choice('⇄ Синхронизация с ПК','pcSettings()')+choice('↓ Мой офлайн-микс','closeSheet();tab(8)')+
 choice('Фон · '+['Тёмный','Светлый','Чёрный'][db.mode],'db.mode=(db.mode+1)%3;theme();save();settings()')+
 choice('Тема · '+themes[db.theme],'themesMenu()')+choice('Загрузить аудиофайлы','closeSheet();Phone.pick(false)')+
 choice('Импорт плейлиста Linkbox','closeSheet();Phone.playlist()')+
 choice('Текст песни и синхронизация','closeSheet();tab(7)')+
 choice('Остановить плеер','cmd(\'stop\');closeSheet()')+
 '<p class="muted">Поиск · yt: YouTube, sc: SoundCloud, ym: YouTube Music, text: по словам, lib: в библиотеке. Вставьте публичную ссылку для импорта. Нажмите ⋮ рядом с треком для сохранения.</p>')
}
function themesMenu(){
 sheet('ТЕМА',themes.map((v,i)=>choice((db.theme===i?'● ':'○ ')+v,'db.theme='+i+';theme();save();themesMenu()')).join('')+
 '<input type="color" style="width:100%;height:48px" value="'+(db.custom||colors[0])+'" onchange="db.custom=this.value;db.theme=8;theme();save();themesMenu()">')
}
function tab(n,i=-1){
 view=n;list=i;main.scrollTop=0
 $('nav').innerHTML=tabs.map((s,j)=>'<button class="'+(n===j?'active':'')+'" onclick="tab('+j+')">'+s+'</button>').join('')
 $('nav .active').scrollIntoView({block:'nearest',inline:'nearest'})
 render()
}
function render(){
 if(view===7){renderLyrics();return}
 if(view===8&&!offlineBusy)updateOffline()
 if(view===2&&list<0){
    main.innerHTML=choice('↓ Мой офлайн-микс · '+db.mixIds.length,'tab(8)')+choice('＋ Создать плейлист','nameList(false)')+db.lists.map((l,i)=>choice(l.name+' · '+l.ids.length,'tab(2,'+i+')')).join('')
    return
 }
 rows=[db.library,db.likes,list>=0?db.lists[list].ids:[],db.queue,db.history,db.library.filter(id=>db.songs[id].saved),results,[],db.mixIds][view]
 let head=view===2?choice('‹  '+db.lists[list].name,'tab(2)'):''
 if(view===8)head=choice(offlineBusy?'Загрузка · осталось '+(offlineJobs.length+1):'↓ Обновить офлайн-микс · '+rows.length+' / 30','offlineMenu()')
 if(view===6&&busy){main.innerHTML='<div class="empty">Ищу записи…</div>';return}
 if(!rows.length){
    main.innerHTML=head+'<div class="empty">'+(view===0?'<strong>Добавьте первую песню</strong><p>Введите исполнителя и название<br>или вставьте ссылку выше.</p><button class="primary" onclick="Phone.pick(false)">＋ Файлы с телефона</button>':view===6?esc(error||'Введите запрос для поиска'):'Здесь пока пусто')+'</div>'
    return
 }
 if(view===6)head+=choice('＋ Импортировать список · '+rows.length,'nameList(true)')
 main.innerHTML=head+rows.map((id,i)=>{
    const t=db.songs[id], active=current===id&&(view!==3||i===state.index)
    return '<div class="row '+(active?'active':'')+'"><span class="num">'+(active?'▶':String(i+1).padStart(2,'0'))+'</span><button class="grow" onclick="play('+i+')"><b class="ell">'+esc(t.title)+'</b><small class="ell">'+esc(t.artist||'Без исполнителя')+'</small></button><small>'+(db.likes.includes(id)?'♥ ':'')+(t.seconds?time(t.seconds):'')+'</small><button aria-label="Действия" onclick="menu('+i+')" style="font-size:22px">⋮</button></div>'
 }).join('')
 if(view===3&&db.wave&&!db.repeat&&!db.mix&&upcoming.length){
    main.insertAdjacentHTML('beforeend','<div class="row"><strong>ДАЛЬШЕ · ВОЛНА</strong></div>'+upcoming.map((id,i)=>choice('＋ '+db.songs[id].title+' · '+db.songs[id].artist,'enqueuePick('+i+')')).join(''))
 }
}
function enqueuePick(i){selected=upcoming[i];if(selected)act(2)}
function add(id){if(!db.library.includes(id)){db.songs[id].added=Date.now();db.library.unshift(id)}}
function menu(i){
 selected=rows[i]
 const t=db.songs[selected]
 sheet(t.title,choice(db.likes.includes(selected)?'♡ Убрать из избранного':'♥ Нравится','act(0)')+choice('＋ В библиотеку','act(1)')+choice('＋ В очередь','act(2)')+choice('＋ В плейлист','chooseList()')+(!t.saved?choice('↓ Скачать на телефон','act(3)'):'')+(view===2?choice('Убрать из плейлиста','db.lists[list].mt=Date.now();db.lists[list].ids.splice('+i+',1);save();closeSheet();render()'):''))
}
function act(n){
 closeSheet()
 if(n===0){db.songs[selected].lt=Date.now();db.likes=db.likes.includes(selected)?db.likes.filter(id=>id!==selected):[selected,...db.likes];add(selected)}
 if(n===1)add(selected)
 if(n===2){db.queue.push(selected);Phone.append(pack(selected));toast('В очереди')}
 if(n===3){Phone.request('download',pack(selected),'download:'+selected);toast('Скачивание…')}
 refreshProfile();render()
}
function chooseList(){sheet('В ПЛЕЙЛИСТ',choice('＋ Новый плейлист','nameList(false,true)')+db.lists.map((l,i)=>choice(l.name,'putList('+i+')')).join(''))}
function putList(i){db.lists[i].mt=Date.now();db.lists[i].ids.push(selected);add(selected);save();closeSheet();render();toast('Добавлено')}
function nameList(all,one=false){
 sheet('НОВЫЙ ПЛЕЙЛИСТ','<input type="text" id="name" style="width:100%;margin:10px 0" placeholder="Название" value="'+esc(all&&!searchText.startsWith('https:')?searchText:'')+'"><button class="primary" onclick="createList('+all+','+one+')">Сохранить</button>')
 if(all){
    by('sheet').insertAdjacentHTML('beforeend','<p><label><input type="checkbox" id="unique"> Без повторов</label></p><p><label><input type="checkbox" id="newOnly"> Только новые</label></p><p><label><input type="checkbox" id="offline"> Скачать выбранные</label></p><button onclick="selectRows(true)">Все</button><button onclick="selectRows(false)">Снять выбор</button>'+results.map((id,i)=>'<label class="row"><input class="check" type="checkbox" checked value="'+i+'"><span class="ell">'+esc(db.songs[id].title)+'</span></label>').join(''))
 }
 by('name').focus()
}
function selectRows(flag){document.querySelectorAll('.check').forEach(el=>el.checked=flag)}
function createList(all,one){
 const name=by('name').value.trim();if(!name)return
 let ids=one?[selected]:[]
 if(all){
    ids=Array.from(document.querySelectorAll('.check:checked'),el=>results[+el.value])
    if(by('unique').checked)ids=[...new Set(ids)]
    if(by('newOnly').checked)ids=ids.filter(id=>!db.library.includes(id))
    if(!ids.length)return toast('Нет выбранных треков')
    if(by('offline').checked)for(const id of new Set(ids))if(!db.songs[id].saved)Phone.request('download',pack(id),'download:'+id)
 }
 ids.forEach(add);db.lists.push({name,ids,gid:uid(),mt:Date.now()});save();closeSheet();tab(2,db.lists.length-1)
}
function pack(id){const {title,artist,url,seconds}=db.songs[id];return JSON.stringify({id,title,artist,url,seconds})}
function start(i){profile();Phone.play('['+db.queue.map(pack).join(',')+']',i)}
function play(i){db.offlinePlaying=view===8;db.queue=rows.slice();save();start(i)}
function cmd(action,v=0){Phone.command(action,Math.round(v))}
function togglePlay(){if(current)cmd('toggle');else if(db.queue.length)start(0);else if(rows.length&&view!==7&&!(view===2&&list<0))play(0);else query.focus()}
function skip(n){cmd('seek',(state.pos||0)+n*1000)}
seek.oninput=()=>{dragging=true;progress(+seek.value)}
seek.onchange=()=>{cmd('seek',+seek.value);dragging=false}
seek.ontouchcancel=()=>dragging=false
function progress(v){seek.style.setProperty('--progress',100*v/Math.max(1,+seek.max)+'%');by('elapsed').textContent=time(v/1000)}
by('find').onsubmit=e=>{
 e.preventDefault();const q=query.value.trim();if(!q)return
 query.blur();searchText=q;searchId++;results=[];busy=false;error=''
 if(/^\/?\d+$/.test(q)&&view===2&&list>=0){let i=+q.replace('/','')-1;if(rows[i])play(i);else toast('Нет такого номера');return}
 if(q.startsWith('lib:'))results=db.library.filter(id=>(db.songs[id].title+' '+db.songs[id].artist).toLowerCase().includes(q.slice(4).trim().toLowerCase()))
 else{busy=true;Phone.request('search',q,'search:'+searchId)}
 tab(6)
}
function remember(t){db.songs[t.id]=Object.assign({},t,db.songs[t.id])}
function receive(tag,value){
 if(tag==='update')return updateState(JSON.parse(value))
 if(tag==='library'||tag==='pcError')return finishPC(tag,value)
 if(tag.startsWith('mixfile:'))return gotMix(tag.slice(8),value)
 let [kind,id]=tag.split(':')
 if(kind==='search'&&+id===searchId){
    busy=false;results=(value?JSON.parse(value):[]).map(t=>{remember(t);return t.id})
    error=value?'Ничего не найдено':'Не удалось загрузить список. Проверьте сеть и ссылку.'
    if(view===6)render()
 }
 if(kind==='playlist'){
    const packet=JSON.parse(value)
    searchId++;busy=false;searchText=packet.name
    results=packet.tracks.map(t=>{remember(t);return t.id})
    tab(6);nameList(true)
 }
 if(kind==='file'){let t=JSON.parse(value);remember(t);add(t.id);save();tab(0)}
 if(kind==='error')toast(value)
 if(kind==='download'){
    if(!value)return toast('Не удалось скачать')
    db.songs[id].saved=true;add(id);refreshProfile();render();toast('Сохранено на диске')
 }
 if(kind==='queue'){
    const q=JSON.parse(value)
    if(q.length){db.queue=q.map(t=>{remember(t);return t.id});profile();save();if(current&&pendingTrack&&db.songs[current])track();else if(view===3)render()}
 }
 if(kind==='history'){db.history=[...new Set([...JSON.parse(value),...db.history])].slice(0,200);save();profile();if(view===4)render()}
 if(kind==='lrc'&&attaching){db.songs[attaching].lyrics=value;save();if(current===attaching)parse(value)}
 if(kind==='lyrics'&&db.songs[id]&&!db.songs[id].lyrics){
    let text=value?JSON.parse(value):''
    if(text){db.songs[id].lyrics=text;save()}
    if(id===current)parse(text)
 }
}
let waiting=false
function parse(text){
 waiting=false;lines=[];line=-1
 for(let s of text.split(/\r?\n/)){
    const re=/\[(\d+):(\d+(?:[.,]\d+)?)\]/g
    let m
    while((m=re.exec(s)))lines.push([+m[1]*60000+Number(m[2].replace(',','.'))*1000,s.replace(/\[[^\]]+\]/g,'').trim()])
 }
 lines.sort((a,b)=>a[0]-b[0])
 if(!lines.length&&text.trim())lines=[[-1,text]]
 if(view===7)renderLyrics()
 syncLyrics()
}
function renderLyrics(){
 main.innerHTML='<div class="bar"><button onclick="shift(-100)">−0.1</button><span class="grow">'+db.offset+' мс</span><button onclick="shift(100)">+0.1</button><button onclick="attach()">＋ LRC</button></div><div id="lines">'+
 (lines.length?lines.map(([ms,s])=>ms<0?'<div class="plain">'+esc(s)+'</div>':'<button onclick="cmd(\'seek\','+(ms-db.offset)+')">'+esc(s)+'</button>').join(''):
 '<div class="empty">'+(!current?'Выберите трек':waiting?'Ищу текст…':'Текст не найден. Прикрепите файл .lrc или .txt.')+'</div>')+'</div>'
 line=-1;follow=0;syncLyrics()
}
function attach(){if(!current)return toast('Сначала выберите песню');attaching=current;Phone.pick(true)}
function shift(n){db.offset+=n;save();renderLyrics()}
main.ontouchstart=()=>follow=Date.now()+4500
function syncLyrics(){
 let i=-1
 while(i+1<lines.length&&lines[i+1][0]<=state.pos+db.offset)i++
 by('caption').textContent=i>=0&&lines[i][0]>=0&&lines[i][1]?lines[i][1]:'Текст песни →'
 if(view!==7||i===line)return
 const el=by('lines')
 if(el&&lines.length&&lines[0][0]>=0){
    if(line>=0&&el.children[line])el.children[line].className=''
    if(i>=0){el.children[i].className='now';if(Date.now()>follow)el.children[i].scrollIntoView({block:'center',behavior:'smooth'})}
 }
 line=i
}
let pendingTrack=false
function track(){
 const t=db.songs[current]
 pendingTrack=!!current&&!t
 by('title').textContent=t?t.title:'Выберите трек'
 by('artist').textContent=t?t.artist||'Без исполнителя':db.queue.length?'В очереди · '+db.queue.length:'Очередь пуста'
 by('disc').innerHTML='';coverColor='';theme()
 if(t&&/^(https:\/\/|data:image\/jpeg;base64,)/.test(t.art)){
    let img=new Image()
    img.onload=()=>{
        if(!img.isConnected)return
        try{
            const c=document.createElement('canvas').getContext('2d')
            c.drawImage(img,0,0,1,1)
            let [r,g,b]=c.getImageData(0,0,1,1).data
            coverColor='rgb('+[r,g,b].map(n=>Math.round(db.mode===1?n*.6:110+n*.55)).join(',')+')';theme()
        }catch(e){}
    }
    if(t.art.startsWith('https:'))img.crossOrigin='anonymous'
    img.onerror=()=>{if(img.crossOrigin){img.removeAttribute('crossorigin');img.src=t.art}else img.remove()}
    img.src=t.art;by('disc').append(img)
 }
 lines=[];line=-1;waiting=false
 if(t){
    if(t.lyrics)parse(t.lyrics)
    else{waiting=true;Phone.request('lyrics',pack(current),'lyrics:'+current)}
 }
 render()
}
function tick(){
 const prev=state
 state=JSON.parse(Phone.state())
 let id=state.id||''
 if(state.counted&&!prev.counted)refreshProfile()
 if(id!==current||prev.index!==state.index||prev.loading!==state.loading){
    if(id)Phone.sync()
    if(id!==current){current=id;track()}else if(view===3)render()
 }
 if(state.error&&prev.error!==state.error)toast(state.error)
 by('status').textContent=state.error?'ОШИБКА':state.loading?'ЗАГРУЗКА':state.playing?'ИГРАЕТ':id?'ПАУЗА':'ГОТОВ'
 by('disc').style.animationPlayState=state.playing&&!state.loading?'running':'paused'
 by('play').innerHTML=icon(state.playing?'pause':'play')
 if(!dragging){seek.max=state.duration||1;seek.value=state.pos||0;progress(state.pos||0)}
 by('total').textContent=time((state.duration||0)/1000)
 syncLyrics()
}
