'use strict';
const el=s=>document.querySelector(s);
const time=ms=>Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
document.body.onmouseenter=()=>mini.action('enter');
document.body.onmouseleave=()=>mini.action('leave');
for(const b of document.querySelectorAll('button'))b.onclick=()=>mini.action(b.id);
mini.listen(data=>{
  if(data.event==='cover'){
    const ctx=el('canvas').getContext('2d');
    if(data.rgb?.length!==96*96*6)return ctx.clearRect(0,0,96,96);
    const img=ctx.createImageData(96,96);
    for(let i=0,j=0;i<data.rgb.length;i+=6){
      const v=parseInt(data.rgb.slice(i,i+6),16);
      img.data[j++]=v>>16;img.data[j++]=(v>>8)&255;img.data[j++]=v&255;img.data[j++]=255;
    }
    ctx.putImageData(img,0,0);
  }
  if(!data.sample)return;
  const s=data.sample;
  el('strong').textContent=s.title||'Выберите трек';
  el('small').textContent=s.artist||'';
  el('#time').textContent=time(s.positionMs);
  el('#end').textContent=time(s.durationMs);
  el('progress').value=s.positionMs/Math.max(1,s.durationMs);
  el('#toggle').title=s.playing?'Пауза':'Играть';
  el('#toggle path').setAttribute('d',s.playing?'M5 4h5v16H5zm9 0h5v16h-5z':'M7 3v18l14-9z');
});