'use strict';
// Use the same hue, cover analysis, and saved options in both views. The
// terminal needs higher contrast than the large, filled buttons in Linkbox.
const terminalThemes = (() => {
  const modes=['dark','light','black'];
  const labels=['Тёмный','Светлый','Чёрный'];
  const choices=()=>[...THEMES,{id:'cover',name:'По обложке'}, {id:'custom',name:'Свой цвет'}];
  function palette(settings, id, mode, cover) {
    const light=mode==='light', black=mode==='black';
    const theme=id==='cover'?settings.lookTheme:id;
    const vars=pcPalette({...settings,lookMode:mode,lookTheme:theme,lookCover:id==='cover',accentWhere:'all'},cover);
    const raw=vars['--accent'];
    const bg=black?'#000000':mixHex(light?'#fcfcfa':'#090e16',raw,light ? .055 : .063);
    const text=light?'#181b26':'#f1f4fa';
    function readable(hex) {
      for(let n=0;n<=20;n++){
        const c=hexRgb(mixHex(hex,text,n/20));
        if(contrastOf(c,hexRgb(bg))>=5) return c;
      }
      return hexRgb(text);
    }
    return {bg:hexRgb(bg),text:hexRgb(text),dim:readable(mixHex(bg,text,.65)),
      accent:readable(raw),info:readable(light?'#8c4608':'#f5c674')};
  }
  function table(settings,cover) {
    const list=choices().map(({id,name})=>({id,name,colors:modes.map(m=>palette(settings,id,m,cover))}));
    const selected=accentWhereOf(settings)==='mono'?'mono':settings.lookCover?'cover':settings.lookTheme;
    const index=Math.max(0,list.findIndex(x=>x.id===selected));
    const mode=Math.max(0,modes.indexOf(settings.lookMode));
    return {event:'themes',list,index,mode,hue:Math.round(lookOf(settings).hue)%360,overlay:list[index].colors[0].accent};
  }
  let last='';
  function publish(force=false){
    const s=L.settings;
    const key=JSON.stringify([s.lookTheme,s.lookMode,s.lookCover,s.lookHue,s.accentWhere,coverAccent]);
    if(!force && key===last)return;
    last=key;
    lbx.terminal(table(s,coverAccent));
  }
  // A compact local preview table avoids a round trip per key repeat.
  function spectrum(){
    return Array.from({length:72},(_,i)=>modes.map(mode=>palette({lookHue:i*5},'custom',mode,null)));
  }
  async function save(value){
    const [id,m,hue]=value.split('/');
    const entry=choices().find(x=>x.id===id);
    const mode=modes[Number(m)];
    if(!entry || !mode) throw Error('Выберите тему заново');
    const patch={lookMode:mode,lookCover:id==='cover'};
    if(id!=='cover')patch.lookTheme=id;
    if(id==='custom' && hue!==undefined){
      const h=Number(hue);
      if(!Number.isInteger(h)||h<0||h>359)throw Error('Неверный оттенок');
      patch.lookHue=h;
    }
    if(L.settings.accentWhere==='mono' && id!=='mono')patch.accentWhere='all';
    await lbx.setSettings(patch);
    Object.assign(L.settings,patch);
    if(patch.lookCover)pickCoverColor(T(Q.ids[Q.idx])?.thumb);
    applySettings();
    if(view.name==='look')renderLook($('#view'));
    publish(true);
    return entry.name+' · '+labels[Number(m)].toLowerCase()+' фон';
  }
  return {publish,save,table,spectrum};
})();

