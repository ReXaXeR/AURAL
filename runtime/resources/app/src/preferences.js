'use strict';
let prefs,category=0,patch={};
const sections=['Звук и продолжение','Эквалайзер','Оформление','Библиотека и кэш','Поиск и тексты','Подключения','Горячие клавиши','Перенос библиотеки'];
function elem(tag,parent,text,cls){
 const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;parent.append(e);return e;
}
function notice(t){$('prefStatus').textContent=t;}
async function attempt(fn){try{await fn();}catch(e){notice(e.message);}}
async function openPreferences(){
 document.querySelector('main').hidden=true;$('preferences').hidden=false;
 sessionStorage.setItem('view','settings');
 for(const id of ['mainTab','spTab','settingsTab'])$(id).setAttribute('aria-pressed',id==='settingsTab');
 await attempt(async()=>{prefs=await rpc('preferences');renderPreferences();});
}
$('settingsTab').onclick=openPreferences;
function renderPreferences(){
 const v=prefs.values,f=$('fields'),cats=$('categories');
 f.replaceChildren();cats.replaceChildren();patch={};notice('');
 $('sectionTitle').textContent=sections[category];
 $('apply').hidden=category===7;
 sections.forEach((s,i)=>{
   const b=elem('button',cats,s);b.setAttribute('aria-pressed',i===category);
   b.onclick=()=>{if(Object.keys(patch).length&&!confirm('Отменить несохранённые изменения?'))return;category=i;renderPreferences();};
 });
 const fx={speed:1,bass:0,normalize:true,crossfade:0,reverb:0,eightDRate:.12,eq:Array(10).fill(0),...v.fx};
 fx.eq=fx.eq.slice();
 function set(k,val){
   if(k.startsWith('eq')){fx.eq[+k.slice(2)]=val;patch.fx=fx;}
   else if(k.startsWith('fx.')){fx[k.slice(3)]=val;patch.fx=fx;}
   else patch[k]=val;
   notice('Есть несохранённые изменения');
 }
 function field(k,label,type,options){
   const l=elem('label',f,null,'setting');elem('div',l,label);
   const x=elem(type==='select'?'select':'input',l);
   x.id='opt-'+k;
   const val=k.startsWith('fx.')?fx[k.slice(3)]:k.startsWith('eq')?fx.eq[+k.slice(2)]:v[k];
   if(type==='select'){
     for(const [id,text] of Object.entries(options))elem('option',x,text).value=id;
     x.value=val||Object.keys(options)[0];
   }else{
     x.type=type;
     if(type==='checkbox'){x.className='switch';x.checked=!!val;}
     else if(type==='range'){
       [x.min,x.max,x.step]=options;x.value=val??0;
       const out=elem('output',l,x.value);x.oninput=()=>{out.value=x.value;set(k,+x.value);};return;
     }else{x.value=val||'';x.autocomplete='off';}
   }
   x.oninput=()=>set(k,type==='checkbox'?x.checked:x.value);
 }
 const toggle=(k,t)=>field(k,t,'checkbox');
 const range=(k,t,...a)=>field(k,t,'range',a);
 const select=(k,t,a)=>field(k,t,'select',a);
 const hint=t=>elem('p',f,t);
 const btn=(text,fn)=>{const b=elem('button',f,text,'soft wide');b.onclick=()=>attempt(async()=>{b.disabled=true;try{await fn();}finally{b.disabled=false;}});};
 async function action(op,data){
   if(Object.keys(patch).length)throw Error('Сохраните текущие изменения перед этой операцией');
   prefs=await rpc(op,data);renderPreferences();
 }
 if(category===0){
  toggle('syncMusic','Подхватывать музыку из Spotify и SoundCloud');
  toggle('syncWeb','Распознавать треки в браузерах');
  hint('Если Windows передаёт только имя браузера, возможны совпадения с другими сайтами. Для браузера нужен трек Spotify или SoundCloud из сохранённого плейлиста.');
  toggle('wave','Продолжать после последней песни');
  hint('Плеер ищет похожие песни по последним 10 трекам очереди. Если их нет, список начнётся сначала. В терминале — W.');
  toggle('preloadNext','Заранее загружать следующий трек');
  toggle('fx.normalize','Выравнивать громкость');
  range('fx.crossfade','Переход, с',0,12,1);
  range('fx.speed','Скорость, ×',.5,2,.01);
  toggle('fx.keepPitch','Сохранять высоту тона');
  range('fx.reverb','Реверберация',0,1,.01);
  range('fx.bass','Бас, дБ',0,15,.5);
  toggle('fx.eightD','Объёмный звук 8D');
  range('fx.eightDRate','Частота 8D, Гц',.03,.5,.01);
 }else if(category===1){
  ['31','62','125','250','500','1к','2к','4к','8к','16к'].forEach((s,i)=>range('eq'+i,s+' Гц',-12,12,1));
  hint('Усиление каждой полосы в дБ');
  function preset(values){values.forEach((n,i)=>{const x=$('opt-eq'+i);x.value=n;x.oninput();});}
  btn('Выровнять полосы',()=>preset(Array(10).fill(0)));
  btn('Выделить вокал',()=>preset([-2,-2,-1,0,1,3,4,2,0,-1]));
  for(const p of v.fxPresets||[])if(p.fx?.eq)btn(p.name,()=>preset(p.fx.eq));
 }else if(category===2){
  select('lookMode','Фон терминала',{dark:'Тёмный',light:'Светлый',black:'Чёрный'});
  select('lookTheme','Палитра',{neon:'Неон',ocean:'Океан',mint:'Мята',sun:'Закат',rose:'Роза',ruby:'Рубин',mono:'Графит',custom:'Свой цвет'});
  range('lookHue','Свой оттенок, °',0,359,1);
  toggle('lookCover','Брать цвет с обложки');
  hint('Для собственного оттенка выберите «Свой цвет» и отключите цвет обложки.');
  toggle('gameMode','Игровой режим');
  toggle('gameNoGpu','Без GPU в игровом режиме');
  hint('Изменение режима GPU вступает в силу после перезапуска.');
 }else if(category===3){
  toggle('autoDownload','Автоскачивание библиотеки');
  toggle('likedOffline','Хранить любимые треки на диске');
  toggle('offlineFolders','Папки для плейлистов');
  toggle('offlinePaused','Приостановить скачивание');
  elem('h3',f,'Новые загрузки');
  const dir=hint(v.downloadDir||prefs.defaultDir);
  dir.style.overflowWrap='anywhere';
  btn('Выбрать папку загрузок',async()=>{
    const path=await rpc('chooseDownload');
    if(path){dir.textContent=path;set('downloadDir',path);}
  });
  btn('Вернуть папку по умолчанию',()=>{dir.textContent=prefs.defaultDir;set('downloadDir','');});
  select('downloadFormat','Формат файла',{original:'Исходный',mp3:'MP3 · 320 кбит/с',m4a:'M4A · AAC',opus:'Opus',flac:'FLAC',wav:'WAV'});
  hint('Изменения действуют для новых файлов. FLAC и WAV занимают больше места и не повышают качество исходника.');
  hint('Папка библиотеки и плейлистов · '+v.musicDir);
  btn('Выбрать папку библиотеки',()=>action('directory'));
  range('cacheLimitMb','Кэш, МБ',256,10240,256);
  btn('Очистить кэш · '+Math.round(prefs.cache/1048576)+' МБ',()=>{if(confirm('Очистить кэш прослушивания?'))return action('clearCache');});
 }else if(category===4){
  select('searchSource','Источник поиска',{yt:'YouTube',sc:'SoundCloud'});
  toggle('lyricsTranslate','Перевод в библиотеке текстов');
  toggle('shazamAuto','Автораспознавание треков');
  toggle('releasesNotify','Уведомления о релизах');
  field('lastfmKey','Ключ Last.fm','password');field('acoustidKey','Ключ AcoustID','password');
  hint('Источник текста, размер, прозрачность и привязка файлов .lrc доступны по F6. Перемещение областей — Alt+L.');
 }else if(category===5){
  field('profileName','Имя профиля','text');
  toggle('discord','Активность в Discord');field('discordId','Discord Client ID','text');
  toggle('phoneServer','Подключение телефона по локальной сети');
  hint((prefs.phone.urls||[]).join(' '));
  btn('Связать с AURAL для Android',async()=>{
    if(Object.keys(patch).length)throw Error('Сначала сохраните изменения');
    const codes=await rpc('androidCode');
    area.replaceChildren();
    elem('p',area,'В одной сети Wi-Fi откройте на телефоне настройки → Синхронизация с ПК. Вставьте код из QR или введите строку вручную. Код действует 10 минут. Не передавайте его другим.');
    for(const item of codes){
      const img=elem('img',area);
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(item.svg);
      img.width=206;img.alt='Код подключения AURAL';
      const label=elem('p',area,item.code);label.style.userSelect='all';label.style.overflowWrap='anywhere';
    }
  });
  const area=elem('div',f,null,'wide');
  for(const d of prefs.phone.devices)btn('Отвязать '+d.name,()=>{if(confirm('Отключить телефон?'))return action('disconnect',{id:d.id});});
  btn('Подключение Spotify',()=>$('spTab').click());
 }else if(category===6){
  toggle('hotkeysOn','Глобальные сочетания');
  hint('Ctrl+Alt+H переключает оверлей.');
  hint('Введите сочетание в формате Ctrl+Alt+Up. Очистите поле для отключения. Запись нажатием доступна по F7.');
  for(const a of prefs.bindings.list){
    const l=elem('label',f,null,'setting');
    elem('div',l,(a.id==='window'?'Импорт':a.name.replace(' (Linkbox)',''))+(a.err?' · занято':''));
    const x=elem('input',l);x.type='text';x.value=a.acc||'';
    x.oninput=()=>{patch.hotkeys={...v.hotkeys,...patch.hotkeys,[a.id]:x.value.trim()};notice('Есть несохранённые изменения');};
  }
 }else{
  hint('Сохраните данные библиотеки в файл .lbxshare или загрузите ранее созданный пакет. Перед добавлением появится сводка.');
  btn('Сохранить пакет',async()=>{if((await rpc('export')).saved)notice('Пакет сохранён');});
  btn('Открыть пакет',async()=>{
   const r=await rpc('review');if(!r)return;
   if(!confirm('Добавить треков — '+r.addedTracks+', плейлистов — '+r.addedPlaylists+'?'))return rpc('cancelReview');
   const res=await rpc('applyReview');notice(res.applied?'Библиотека обновлена':'Проверьте пакет ещё раз');
  });
 }
}
$('apply').onclick=()=>attempt(async()=>{
 $('apply').disabled=true;
 try{prefs=await rpc('configure',patch);renderPreferences();notice('Настройки сохранены');}
 finally{$('apply').disabled=false;}
});
