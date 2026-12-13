'use strict';
// Public desktop playlist view, in a fresh memory-only session. Read only
// the rendered track list. There is no login, user profile or preload here.
const sleep = ms => new Promise(r => setTimeout(r, ms));
function readRows(target) {
  const grid=document.querySelector('[data-testid="playlist-tracklist"][aria-rowcount]');
  if (!grid) return null;
  const total=Number(grid.getAttribute('aria-rowcount'))-1;
  const rows=[];
  const visible=grid.querySelectorAll('[data-testid="tracklist-row"]');
  for (const el of visible) {
    const row=el.closest('[aria-rowindex]');
    const i=Number(row?.getAttribute('aria-rowindex'))-2;
    const link=el.querySelector('a[href*="/track/"]');
    const id=link?.pathname.match(/\/track\/([A-Za-z0-9]{22})$/)?.[1];
    if (i<0 || i>=total || !id || !link.textContent.trim()) continue;
    const artist=[...el.querySelectorAll('a[href*="/artist/"]')].map(a=>a.textContent.trim()).filter(Boolean).join(', ');
    const raw=el.innerText.trim().split('\n').pop();
    const seconds=/^\d{1,3}:\d\d(?::\d\d)?$/.test(raw)?raw.split(':').reduce((t,v)=>t*60+Number(v),0):0;
    const img=el.querySelector('img')?.src||'';
    rows.push({i,id,title:link.textContent.trim(),artist,album:el.querySelector('a[href*="/album/"]')?.textContent||'',
      duration:seconds,thumb:/^https:\/\/(?:i\.scdn\.co|[a-z0-9-]+\.spotifycdn\.com)\//i.test(img)?img:''});
  }
  let pane=grid.parentElement;
  while (pane && !(pane.scrollHeight>pane.clientHeight+5 && /auto|scroll/.test(getComputedStyle(pane).overflowY))) pane=pane.parentElement;
  const row=visible[0]?.closest('[aria-rowindex]');
  if (row && pane && target<total && !rows.some(r=>r.i===target)) {
    const y=row.getBoundingClientRect().top+(target-(+row.getAttribute('aria-rowindex')-2))*row.getBoundingClientRect().height;
    pane.scrollTop+=y-pane.getBoundingClientRect().top-145;
  }
  return {total,rows,name:document.querySelector('[data-testid="playlist-page"] h1')?.textContent||document.title.split(' | ')[0]};
}

exports.publicPlaylist=async function(id,onProgress){
  if (!/^[a-zA-Z0-9]{22}$/.test(id)) throw Error('Неверный адрес плейлиста');
  const {BrowserWindow}=require('electron');
  const win=new BrowserWindow({show:false,width:1536,height:1400,webPreferences:{
    partition:'playlist-'+require('node:crypto').randomUUID(),sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false
  }});
  const wc=win.webContents;
  const origin='https://open.spotify.com';
  const url=origin+'/playlist/'+id;
  const session=wc.session;
  session.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  session.setPermissionCheckHandler(()=>false);
  session.on('will-download',e=>e.preventDefault());
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-navigate',(e,u)=>{if (!u.startsWith(origin+'/')) e.preventDefault();});
  wc.on('will-redirect',(e,u)=>{if (!u.startsWith(origin+'/')) e.preventDefault();});
  wc.setAudioMuted(true);
  // Request the standard desktop Chromium layout, which exposes row positions.
  wc.setUserAgent(wc.getUserAgent().replace(/ (?:Electron|Linkbox|linkbox)\/[^\s]+/g,''));
  let next=0,total=0,name='',last=Date.now(),timer;
  const items=new Map();
  try {
    await Promise.race([win.loadURL(url),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Страница не отвечает')),25000);})]);
    last=Date.now();
    while (Date.now()-last<16000) {
      if (new URL(wc.getURL()).origin!==origin) throw Error('Страница недоступна');
      const d=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+readRows.toString()+')('+next+')'}]);
      if (d && d.total>0) {
        if (!Number.isInteger(d.total)||d.total>10000) throw Error('Слишком большой плейлист');
        if (total && d.total!==total) throw Error('Плейлист изменился. Повторите импорт');
        total=d.total; name=d.name;
        for (const row of d.rows) {
          if (items.has(row.i)&&items.get(row.i).id!==row.id) throw Error('Изменился порядок треков. Повторите импорт');
          items.set(row.i,row);
        }
        const before=next;
        while (items.has(next)) next++;
        if (before!==next) {last=Date.now();onProgress?.(next,total);}
        if (next===total) {
          const tracks=Array.from({length:total},(_,i)=>{
            const {id:trackId,i:pos,...t}=items.get(i);
            const spotify='spotify:track:'+trackId;
            return {...t,spotify,id:require('./resolve').idOf(spotify),source:'Spotify',added:Date.now(),url:'',search:t.artist+' - '+t.title};
          });
          return {tracks,name,total};
        }
      }
      await sleep(240);
    }
    throw Error('Получено '+next+' из '+(total||'?'));
  } finally {clearTimeout(timer);if (!win.isDestroyed()) win.destroy();}
};

