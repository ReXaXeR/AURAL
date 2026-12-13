'use strict';
// Direct desktop/Android peer. Delta bases belong only to this encounter process and this paired device.
const SY=require('./sync');
function directPeer(lib,onChanges=()=>{}){
 const basesByDevice=new Map();
 function syncWith(body,dev){
   const input = body.view || body.delta;
   if (input && input.richPositions !== true && SY.requiresRich(lib.data)) throw new Error(SY.OLD_PEER);
   const bases=dev?(basesByDevice.get(dev.id)||basesByDevice.set(dev.id,[]).get(dev.id)):[];
   let stats;
   const out=SY.serve(body,bases,remote=>{const merged=SY.merge(SY.view(lib.data),remote);stats=SY.apply(lib,merged);return merged;});
   if(!out)return null;
   if(dev)dev.syncAt=dev.seen=Date.now();lib.save();
   if(stats.added||stats.removed||stats.changed||stats.playlists)onChanges(stats);
   return {...out,stats};
 }
 return {sync:(view,dev)=>syncWith({view},dev),syncDelta:(delta,dev)=>syncWith({delta},dev),syncHash:()=>SY.hash(SY.view(lib.data)),forget:id=>basesByDevice.delete(id)};
}
module.exports={directPeer};
