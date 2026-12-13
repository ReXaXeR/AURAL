// Apply only explicit selections to missing entries of the inspected playlist. Read-only until the normal review→apply flow.
'use strict';
const {inspectGiftText}=require('./portable-review');
const {checksumText,safeUrl}=require('./portable-core');
module.exports=async function prepareGiftPicks(text,picks) {
  const gift=await inspectGiftText(text), packet=JSON.parse(gift.reviewText);
  if (!Array.isArray(picks) || picks.length>gift.tracks.length || packet.tracks.length!==gift.tracks.length) throw Error('Список выбранных версий не совпал с предпросмотром');
  const used=new Set();
  for (const pick of picks) {
    const index=pick?.index, t=gift.tracks[index], url=safeUrl(pick?.url);
    if (!Number.isInteger(index)||index<0||!t?.needsSource||used.has(index)||!/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(url)) throw Error('Недействительный выбор версии');
    used.add(index); packet.tracks[index]={...packet.tracks[index],slotKey:t.slotKey,sourceUrl:url};
  }
  const hash=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(checksumText(packet)));
  packet.checksum=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  return JSON.stringify(packet);
};
