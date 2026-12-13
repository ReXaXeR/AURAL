'use strict';
// The renderer already has access to the cover cache. Pass a bounded RGB
// thumbnail to the native views just once when the artwork changes.
const turntable = (() => {
  const size=96, digits=Array.from({length:256},(_,i)=>i.toString(16).padStart(2,'0'));
  let key='', current='', rgb='', generation=0, retryAt=0, failures=0, active=null;
  let show=localStorage.getItem('lyrics.disc')!=='off';
  const send=()=>lbx.terminal({event:'cover',id:current,rgb,show});
  function draw(img,title) {
    const c=document.createElement('canvas');
    c.width=c.height=size;
    const ctx=c.getContext('2d',{alpha:false});
    ctx.imageSmoothingQuality='high';
    if (img) {
      const side=Math.min(img.naturalWidth,img.naturalHeight);
      ctx.drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,size,size);
    } else {
      // A record label for untagged files, with a contrasting index mark.
      const hue=Array.from(title).reduce((v,ch)=>(v*31+ch.codePointAt(0))%360,162);
      const g=ctx.createLinearGradient(18,0,68,95);
      g.addColorStop(0,'hsl('+hue+' 72% 62%)'); g.addColorStop(1,'hsl('+((hue+55)%360)+' 60% 22%)');
      ctx.fillStyle='#141d2a';ctx.fillRect(0,0,size,size);
      for(let r=29;r<50;r+=3){ctx.strokeStyle='#303c4c';ctx.beginPath();ctx.arc(48,48,r,0,2*Math.PI);ctx.stroke();}
      ctx.fillStyle=g;ctx.beginPath();ctx.arc(48,48,27,0,2*Math.PI);ctx.fill();
      ctx.fillStyle='#edfffa';ctx.fillRect(45,5,6,14);
      ctx.font='bold 14px sans-serif';ctx.textAlign='center';
      ctx.fillText((Array.from(title.trim())[0]||'♪').toUpperCase(),48,39);
    }
    const b=ctx.getImageData(0,0,size,size).data, parts=[];
    for(let i=0;i<b.length;i+=4) parts.push(digits[b[i]],digits[b[i+1]],digits[b[i+2]]);
    return parts.join('');
  }
  function update(t,playing){
    if (active!==playing) { document.body.classList.toggle('record-playing',playing); active=playing; }
    const id=t?.id||'', source=t?.thumb||'';
    const next=id+'\n'+source;
    if(next===key && (!retryAt || Date.now()<retryAt)) return;
    document.body.classList.toggle('record-art',!!source);
    if(next!==key) failures=0;
    const seq=++generation;
    key=next; retryAt=0;
    if(id!==current||!source) {
      current=id; rgb=id?draw(null,t.title||'♪'):'';send();
    }
    if(!source)return;
    const img=new Image();
    img.onload=()=>{
      if(seq!==generation)return;
      try{rgb=draw(img,t.title);send();}catch{img.onerror();}
    };
    img.onerror=()=>{if(seq===generation && ++failures<=2)retryAt=Date.now()+5000*failures;};
    img.src=thumb(source);
  }
  function toggleOverlay(){
    show=!show;
    localStorage.setItem('lyrics.disc',show?'on':'off');send();
    return show;
  }
  return {update,toggleOverlay};
})();

