'use strict';
const $=id=>document.getElementById(id);
const [entry,ticket]=location.hash.slice(1).split('.');
history.replaceState(null,'','/');
let session=sessionStorage.getItem('session'),view='link',rows=[],checked=new Set(),key='',busy=false,example=false,account=false;
function message(text,error=false){$('result').textContent=text;$('result').classList.toggle('error',error);}
async function rpc(name,args={},token=session){
  const r=await fetch('/rpc',{method:'POST',headers:{Authorization:token||'','Content-Type':'application/json'},body:JSON.stringify({name,args}),credentials:'omit'}).catch(()=>null);
  if(!r||!r.ok)throw Error('Откройте импорт заново клавишей F5 в терминале.');
  const d=await r.json();
  if(d.error)throw Error(d.error);
  return name==='open'?d.session:d.result;
}
const meter=document.querySelector('progress');
async function run(label,fn){
  if(busy)return;
  busy=true;message(label);meter.removeAttribute('value');
  document.querySelectorAll('button,input').forEach(b=>{if(!b.disabled&&!['helpBtn','close'].includes(b.id)){b.disabled=true;b.dataset.lock=1;}});
  let polling=false;
  const timer=setInterval(async()=>{
    if(polling)return;polling=true;
    try{
      const p=await rpc('progress');
      if(busy&&p){message(p.text+' · '+p.done+(p.total?' / '+p.total:''));if(p.total)meter.value=p.done/p.total;}
    }catch{}finally{polling=false;}
  },600);
  try{await fn();meter.value=rows.length||view==='file'?1:0;}
  catch(e){message(e.message,true);meter.value=0;}
  finally{
    clearInterval(timer);
    document.querySelectorAll('[data-lock]').forEach(b=>{b.disabled=false;delete b.dataset.lock;});
    busy=false;update();
  }
}
function update(){
  const total=rows.length,n=checked.size;
  $('all').checked=!!total&&n===total;$('all').indeterminate=n>0&&n<total;
  $('all').disabled=busy||!total;
  $('count').textContent='Выбрано '+n+' из '+total;
  const duration=rows.reduce((sum,t,i)=>sum+(checked.has(i)?Number(t.duration)||0:0),0);
  $('length').textContent=view==='spotify'?'Spotify':Math.round(duration/60)+' мин';
  $('title').disabled=busy||!$('asList').checked;
  $('save').hidden=view==='file'||(view==='spotify'&&!account);
  $('save').disabled=busy||example||!n||(!key&&view==='link');
  $('save').querySelector('b').textContent=n?'Импортировать ('+n+')':'Импортировать';
}
function render(){
  const block=$('tracks');block.replaceChildren();
  $('sleeve').hidden=!!rows.length;block.hidden=!rows.length;
  const frag=document.createDocumentFragment();
  rows.forEach((t,i)=>{
    const label=document.createElement('label');label.className='item';
    const c=document.createElement('input');c.type='checkbox';c.checked=checked.has(i);c.value=i;
    const box=document.createElement('div'),title=document.createElement('b'),line=document.createElement('small');
    title.textContent=t.title||'Без названия';line.textContent=t.artist||'';
    box.append(title,line);
    const end=document.createElement('small'),sec=Math.round(t.duration||0);
    end.textContent=t.had?'В библиотеке':sec?Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'):'';
    label.append(c,box,end);frag.append(label);
  });
  block.append(frag);block.scrollTop=0;update();
}
function choose(){
  const seen=new Set();checked.clear();
  rows.forEach((r,i)=>{
    if(view!=='spotify' && (($('fresh').checked&&r.had)||(!$('repeats').checked&&seen.has(r.id))))return;
    seen.add(r.id);checked.add(i);
  });
  render();
}
$('tracks').onchange=e=>{const i=Number(e.target.value);if(e.target.checked)checked.add(i);else checked.delete(i);update();};
$('all').onchange=()=>{checked=$('all').checked?new Set(rows.map((_,i)=>i)):new Set();render();};
$('asList').onchange=update;$('fresh').onchange=$('repeats').onchange=choose;
function reset(){
  rows=[];key='';example=false;$('downloadRow').hidden=true;$('download').checked=false;checked.clear();meter.value=0;
  $('heading').textContent=view==='spotify'?'Плейлисты Spotify':'Предпросмотр';
  $('example').hidden=view!=='link';$('example').textContent='Пример списка';
  message('');render();
}
function page(name){
  $('preferences').hidden=true;document.querySelector('main').hidden=false;$('settingsTab').setAttribute('aria-pressed','false');
  view=name;sessionStorage.setItem('view',view);
  const sp=name==='spotify',file=name==='file';
  $('direct').hidden=sp;$('spotify').hidden=!sp;
  $('urlForm').hidden=file;$('options').hidden=file;$('files').hidden=!file;
  for(const [id,state] of Object.entries({mainTab:!sp,spTab:sp,linkTab:!file,fileTab:file}))$(id).setAttribute('aria-pressed',state);
  reset();
}
$('example').onclick=()=>{
  if(example){reset();return;}
  reset();example=true;
  $('heading').textContent='Пример списка';$('example').textContent='Скрыть';
  rows=['Ночная линия','Тёплый свет','Другой берег','Следы на воде','Орбита','Маяк','Северный ветер','Рассвет'].map((title,id)=>({id,title,artist:['Контур','Луна 08','Волна'][id%3],duration:147+id*17,had:id===3}));
  choose();message('Это пример. Для импорта вставьте ссылку на свой плейлист.');
};
$('url').oninput=()=>{if(rows.length||key)reset();$('title').value='';};
$('urlForm').onsubmit=e=>{
  e.preventDefault();reset();
  run('Загружаю список…',async()=>{
    const r=await rpc('preview',{url:$('url').value});
    key=r.key;rows=r.tracks;$('downloadRow').hidden=!r.canDownload;$('heading').textContent=r.name;$('example').hidden=true;
    if(!$('title').value)$('title').value=r.name;
    choose();message(r.warning||'Список загружен. Проверьте выбор и нажмите «Импортировать».');
  });
};
async function lists(){
  const d=await rpc('lists');
  rows=[{title:'Любимые треки',artist:'Треков · '+d.likedTotal,id:'liked'},...d.playlists.map(p=>({title:p.name,artist:'Треков · '+p.total,id:p.id,had:p.imported}))];
  checked=new Set([0]);render();message('');
}
async function spotify(){
  page('spotify');
  const s=await rpc('status');account=s.loggedIn;
  $('loginForm').hidden=account;$('signed').hidden=!account;
  $('client').value=s.id;$('copy').textContent=s.redirect;
  $('user').textContent=s.user||'Spotify';
  if(account)await lists();
}
$('save').onclick=()=>run('Импортирую…',async()=>{
  let result;
  if(view==='spotify'){
    result=await rpc('spotify',{liked:checked.has(0),playlists:[...checked].filter(i=>i!==0).map(i=>rows[i].id)});
    checked.clear();render();
  }else{
    result=await rpc('save',{key,indexes:[...checked],title:$('title').value.trim(),playlist:$('asList').checked,download:$('download').checked});
    key='';
  }
  message(result+(view==='link'&&$('download').checked?'\nВ терминале нажмите 6 — «На диске».':'\nОткройте библиотеку в терминале клавишей 1.'));
});
$('login').onclick=()=>run('Завершите вход в Spotify и вернитесь сюда.',async()=>{await rpc('login',{id:$('client').value.trim()});await spotify();});
$('logout').onclick=()=>run('Отключаю…',async()=>{await rpc('logout');await spotify();});
$('reload').onclick=()=>run('Обновляю…',lists);
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('copy').textContent);message('Адрес скопирован');}catch{message('Скопируйте адрес вручную.');}};
$('mainTab').onclick=$('linkTab').onclick=()=>page('link');
$('goFile').onclick=$('fileTab').onclick=()=>page('file');
$('archive').onclick=()=>run('Выберите архив Spotify…',async()=>message(await rpc('archive')||'Выбор отменён'));
$('playlistFile').onclick=()=>run('Выберите плейлист Linkbox…',async()=>message(await rpc('file')||'Выбор отменён'));
$('spTab').onclick=()=>run('Загружаю Spotify…',spotify);
$('helpBtn').onclick=()=>$('helpDialog').showModal();
$('close').onclick=()=>$('helpDialog').close();
window.addEventListener('DOMContentLoaded',()=>run('Подключаюсь к терминалу…',async()=>{
  if(ticket){session=await rpc('open',{},ticket);sessionStorage.setItem('session',session);}
  const start=entry||sessionStorage.getItem('view');
  if(start==='settings')await openPreferences();
  else if(start==='spotify')await spotify();
  else{await rpc('status');page(start==='file'?'file':'link');}
  meter.value=0;
}));
