'use strict';
function playlistPosition(query, length) {
  const match=/^(?:[#№]\s*)?(\d+)$/u.exec(query.trim());
  if (!match) return null;
  const at=Number(match[1])-1;
  return Number.isSafeInteger(at) && at>=0 && at<length ? at : -1;
}
window.lbxReady.then(() => {
  const emit = lbx.terminal;
  let focusRow=0;
  let fingerprint='';
  let mode='library', label='', ids=[], playlist='', seq=0, last='', version=0;
  const current = () => Q.ids[Q.idx];
  const lists = () => {
    const likes=L.playlists.find(p=>p.autoLikes);
    return likes ? [likes,...L.playlists.filter(p=>!p.autoLikes)] : L.playlists;
  };
  const refresh = (reset=false) => {
    let rows;
    if (mode==='playlists') {
      rows=lists().map(p=>({id:p.id,title:p.name,artist:p.tracks.length+' тр.',list:true}));
    } else {
      if (mode==='library') ids=L.order;
      if (mode==='favorites') ids=L.order.filter(id=>T(id)?.liked);
      if (mode==='offline') ids=L.order.filter(id=>T(id)?.file);
      if (mode==='playlist') ids=lists().find(p=>p.id===playlist)?.tracks||[];
      if (mode==='queue') ids=Q.ids;
      ids=ids.filter(id=>T(id));
      rows=ids.map(id=>{
        const t=T(id);
        return {id,title:t.title,artist:t.artist,duration:t.duration,liked:!!t.liked,offline:!!t.file};
      });
    }
    const destinations=L.playlists.filter(p=>!p.autoLikes).map(({id,name})=>({id,name}));
    const key=JSON.stringify([rows,mode,label,destinations]);
    if (!reset && fingerprint===key) return;
    fingerprint=key;
    emit({event:'rows',rows,mode,label,destinations,reset,version:++version,at:mode==='queue'?Q.idx:focusRow});
  };
  function page(m,title,data=[]) { mode=m; label=title; ids=data; refresh(true); }
  function state(seeked=false) {
    const t=T(current());
    const playing=!!t && !audio.paused && !audio.ended && audio.readyState>=3;
    turntable.update(t,playing);
    const dur=Number.isFinite(audio.duration)?audio.duration:Number(t?.duration)||0;
    const sample={
      playing, paused:!playing, ended:!t||audio.ended, seeked,
      positionMs:Math.round(1000*Math.max(0,(audio.currentTime||0)-(playing?FX.lag():0))),
      durationMs:Math.round(dur*1000),playbackRate:audio.playbackRate||1,
      title:t?.title||'',artist:t?.artist||'',album:t?.album||'',sentAtMs:Date.now(),
      sourceId:'linkbox:'+(t?.id||''),browserName:'AURAL'
    };
    emit({event:'state',sample,id:t?.id||'',volume:muted?0:+vol.value,repeat:Q.repeat,shuffle:Q.shuffle,
      wave:waveOn(),index:Q.idx,count:Q.ids.length,loading:!!t&&!audio.paused&&!playing});
    const key=mode==='queue'?Q.ids.join('|'):mode==='playlists'?JSON.stringify(lists().map(p=>[p.id,p.name,p.tracks.length])):String(L.order.length);
    if (last!==key) { last=key; refresh(); }
  }
  const tell = text=>emit({event:'notice',text});
  const transfer=mediaTransfer.attach({notice:tell,currentPlaylist:()=>mode==='playlist'?playlist:'',show:(p,i)=>{
    ++seq;playlist=p.id;focusRow=i;page('playlist',p.name);focusRow=0;state(true);
  }});
  async function run(msg) {
    const {action:a,index:i,value='',version:v,patch}=msg;
    if(a==='external')return transfer.observe(msg.tracks);
    if(a==='handoffResult')return transfer.result(msg);
    if(['enter','toggle','prev','next','seek','exit'].includes(a))transfer.cancel();
    const id=ids[i];
    if (['library','favorites','queue','offline','playlists','history','input','local','playlist'].includes(a)) ++seq;
    const request=seq;
    switch(a) {
      case 'theme': return tell('Тема сохранена · '+await terminalThemes.save(value));
      case 'paste': return emit({event:'paste',value:(await lbx.readClipboard()).slice(0,8192)});
      case 'library': return page(a,'Библиотека');
      case 'favorites': return page(a,'Избранное');
      case 'offline': return page(a,'На диске');
      case 'queue': return page(a,'Очередь');
      case 'playlists': return page(a,'Плейлисты');
      case 'history': {
        const rows=(await lbx.historyRecent(300)).map(histTrack);
        await lbx.rememberTracks(rows);
        if (seq===request) page(a,'История',rows.map(t=>t.id));
        return;
      }
      case 'disc': return tell(turntable.toggleOverlay()?'Обложка в оверлее включена':'Обложка в оверлее скрыта');
      case 'preferences': {
        Object.assign(L.settings,patch);transfer.reset();
        if(patch.fx){
          fxCur=fxFull(patch.fx);FX.apply(fxCur);
        }
        applySettings();terminalThemes.publish(true);
        $('#bWave').classList.toggle('on',waveOn());
        state();tell('Настройки сохранены');return;
      }
      case 'imported': {
        transfer.reset();
        L=await lbx.getLibrary();render();
        refresh();tell(value);return;
      }
      case 'hotkeys': case 'bindCancel': case 'bindStart': case 'bindToggle': case 'bindSet': {
        let text='';
        if(a==='bindStart'){
          await lbx.hotkeysPause(true);
          return tell('Нажмите Ctrl или Alt вместе с клавишей · Esc отмена');
        }
        if(a==='bindToggle')await lbx.setSettings({hotkeysOn:!(await lbx.hotkeysGet()).on});
        if(a==='bindSet'){
          const cut=value.indexOf('/');
          const item=(await lbx.hotkeysGet()).list[Number(value.slice(0,cut))];
          const acc=value.slice(cut+1);
          if(item && (!acc||HOTKEYS.normalize(acc))){
            const current=(await lbx.getLibrary()).settings.hotkeys;
            const hotkeys=HOTKEYS.clean({...current,[item.id]:acc});
            await lbx.setSettings({hotkeys});
            L.settings.hotkeys=hotkeys;
            text='Сохранено';
          }else text='Проверьте сочетание';
        }
        const st=await lbx.hotkeysPause(false);
        const list=st.list.map(t=>({...t,name:t.id==='window'?'Импорт в браузере':t.name}));
        return emit({event:'bindings',list,on:st.on,text});
      }
      case 'toggle':
        if (audio.src) toggle();
        else if (mode!=='playlists' && ids.length) playList(ids,i||0);
        else if (L.order.length) playList(L.order,0);
        else tell('Сначала добавьте трек через F2 или F3');
        break;
      case 'prev': prev(); break;
      case 'next': next(); break;
      case 'shuffle': setShuffle(!Q.shuffle); break;
      case 'repeat': $('#bRepeat').click(); break;
      case 'wave': $('#bWave').click(); break;
      case 'seek': if (Number.isFinite(audio.duration)) audio.currentTime=Math.max(0,Math.min(audio.duration,audio.currentTime+Number(value))); break;
      case 'volume':
        vol.value=String(Math.min(100,Math.max(0,+vol.value+Number(value))));
        for (const ev of ['input','change']) vol.dispatchEvent(new Event(ev));
        break;
      case 'local': L=await lbx.getLibrary(); render(); page('library','Библиотека'); tell('Сохранена копия в библиотеке'); break;
      case 'input': {
        const q=value.trim();
        if (!q) return;
        const position=mode==='playlist' ? playlistPosition(q,ids.length) : null;
        if (position!==null) {
          if (position<0)
            return tell('В плейлисте '+ids.length+' треков · введите номер от 1 до '+ids.length);
          focusRow=position;
          refresh(true);
          return tell('Песня №'+(position+1)+' · Enter для воспроизведения');
        }
        if (/^lib:/i.test(q)) {
          const s=nrm(q.slice(4).trim());
          return page('result','В библиотеке',L.order.filter(k=>nrm(T(k)?.artist+' '+T(k)?.title).includes(s)));
        }
        if (isUrlText(q)||/^spotify:playlist:/i.test(q)) {
          tell('Читаю ссылку…');
          const res=await lbx.resolve(q);
          if (request!==seq) return;
          if (!res.tracks.length) throw Error('Нет доступных треков');
          if (res.tracks.length>10000) throw Error('Больше 10 000 позиций. Разделите список.');
          const r=await lbx.add({resolved:res,asPlaylist:res.kind==='playlist'||!!res.playlists});
          L=await lbx.getLibrary(); render();
          if (request!==seq) return;
          if (r.playlist) { playlist=r.playlist.id; page('playlist',r.playlist.name); }
          else page('result',res.name||'Добавлено',res.tracks.map(t=>t.id));
          tell('Сохранено: '+res.tracks.length+(res.warning?' · '+res.warning:''));
        } else {
          const [_,src,query]=q.match(/^(?:(yt|ym|sc|text):\s*)?(.+)$/i)||[];
          if (!query) throw Error('Введите запрос');
          tell('Ищу музыку…');
          let rows;
          switch(src?.toLowerCase()){
            case 'ym': rows=(await lbx.resolve(query,{source:'ym'})).tracks; break;
            case 'yt': rows=await lbx.searchYouTube(query,30); break;
            case 'sc': rows=await lbx.searchSoundCloud(query); break;
            case 'text': rows=(await lbx.searchLyrics(query)).tracks; break;
            default: if(L.settings.searchSource==='sc'){rows=await lbx.searchSoundCloud(query);break;} rows=await lbx.searchSongs(query,50).catch(()=>[]); if (!rows?.length) rows=await lbx.searchYouTube(query,20);
          }
          if (request!==seq) return;
          rows=rows||[]; rows.forEach(remember1);
          page('result',query,rows.map(t=>t.id)); tell('Найдено: '+rows.length);
        }
        break;
      }
      default:
        if (v!==version) return tell('Список обновился, выберите ещё раз');
        if (mode==='playlists') {
          if (a!=='enter') return tell('Сначала откройте плейлист');
          const p=lists()[i]; if (p) { playlist=p.id; page('playlist',p.name); } return;
        }
        if (!id) return tell('Сначала выберите трек');
        switch(a) {
          case 'enter': if (mode==='queue') { Q.idx=i; load(true); } else playList(ids,i); break;
          case 'like': await toggleLike(id); break;
          case 'save': await ensureInLib(id); render(); tell('Трек в библиотеке'); break;
          case 'enqueue': enqueue(id); break;
          case 'download': {
            const track=await ensureInLib(id);
            if(!track) return tell('Не удалось добавить трек в библиотеку');
            if(track.file) return tell('На диске · '+track.file);
            tell('Скачиваю · '+track.title);
            let saved;
            try { saved=await lbx.download(id); } finally { dl.delete(id); }
            if(!saved?.file) return tell(saved?'Уже скачивается · '+track.title:'Загрузка отменена');
            L.tracks[id]=saved;
            tell('Скачано · 6 На диске · '+saved.file);
            break;
          }
          case 'playlistById':
          case 'playlist': {
            const name=value.trim(); if (!name) return;
            const p=L.playlists.find(p=>!p.autoLikes && (a==='playlistById'?p.id===name:p.name===name));
            if (!p && a==='playlistById') return tell('Плейлист больше недоступен');
            if (p?.tracks.includes(id)) return tell('Уже в «'+p.name+'»');
            if (!await ensureInLib(id)) return tell('Не удалось сохранить трек');
            if (p) {
              await addToPlaylist(p.id,[id]);
              tell('Добавлено в «'+p.name+'»');
            } else {
              const created=await lbx.createPlaylist(name,[id]);
              L.playlists.push(created);renderSide();tell('Создан плейлист «'+created.name+'»');
            }
            break;
          }
        }
    }
    if (!['seek','volume','toggle','repeat','wave','next','prev'].includes(a)) refresh();
    state();
  }
  lbx.on('likes:changed',p=>{
    if(!p)return;
    const i=L.playlists.findIndex(x=>x.id===p.id);
    if(i<0)L.playlists.push(p);else L.playlists[i]=p;
    refresh();
  });
  lbx.on('lib:remote',async()=>{
    L=await lbx.getLibrary();
    if(mode==='playlist')ids=L.playlists.find(p=>p.id===playlist)?.tracks||[];
    refresh();
  });
  lbx.on('terminal:in',msg=>run(msg).catch(e=>tell(errText(e))));
  lbx.on('dl:done',()=>{if(mode==='offline')refresh();});
  lbx.on('spotify:progress',p=>tell(p.text+' '+p.done+' / '+p.total));
  for (const ev of ['play','pause','playing','waiting','seeked','ended','ratechange']) on(ev,()=>state(ev==='seeked'));
  let tick=0;
  setInterval(()=>{ if (!audio.paused || ++tick%5===0) state(); },400);
  vol.addEventListener('input',()=>state());
  emit({event:'spectrum',colors:terminalThemes.spectrum()});
  terminalThemes.publish(true);
  page('library','Библиотека'); state(); emit({event:'ready'});
  lbx.hotkeysGet().then(st=>{
    const volume=st.list.filter(a=>a.id==='volUp'||a.id==='volDown');
    if (st.on && volume.some(a=>a.acc&&!a.ok)) tell('Клавиши громкости заняты · F7 выбрать другие');
    else if(st.on && volume.every(a=>a.ok)) tell('Громче / тише   '+volume.map(a=>HOTKEYS.pretty(a.acc)).join(' / ')+'    F7 Переназначить    F8 Обложка');
  }).catch(()=>{});
}).catch(e=>lbx.terminal({event:'notice',text:e.message}));

