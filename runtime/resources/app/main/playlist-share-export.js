'use strict';
const { makePacket, makePlaylistPacket } = require('../lib/portable-exchange');
const LIMIT = 32 * 1048576;
function appendExtension(file) { return /\.lbxshare$/i.test(file) ? file : file + '.lbxshare'; }
function checkSize(text) {
  if (Buffer.byteLength(text, 'utf8') > LIMIT) throw Error('Пакет слишком велик');
  return text;
}
function packetText(projected, sourceLibrary) {
  const packet=projected.needsV2&&sourceLibrary?makePlaylistPacket(sourceLibrary,projected.playlistId):makePacket(projected.library);
  return checkSize(JSON.stringify(packet));
}
module.exports = { appendExtension, packetText, checkSize, LIMIT };
