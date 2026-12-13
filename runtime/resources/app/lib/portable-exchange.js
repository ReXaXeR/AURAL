'use strict';
const {createHash}=require('node:crypto');
const {buildBody,checksumText,project}=require('./portable-core');
const solo=require('./portable-playlist');
const digest=packet=>createHash('sha256').update(checksumText(packet)).digest('hex');
function makePacket(library,now){const body=buildBody(library,now);return {...body,checksum:digest(body)};}
function makePlaylistPacket(library,id,now){const body=solo.bodyFromPlaylist(library,id,now);return {...body,checksum:digest(body)};}
function previewPacket(library,packet,now){return project(library,packet,digest(packet),now);}
module.exports={makePacket,makePlaylistPacket,previewPacket};
