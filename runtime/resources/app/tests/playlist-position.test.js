'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const source = fs.readFileSync(require.resolve('../src/app/terminal'), 'utf8');
const prefix = source.slice(0, source.indexOf('window.lbxReady'));
const ctx = vm.createContext({});
vm.runInContext(prefix, ctx);

test('Playlist position accepts visible row numbers and rejects invalid positions', () => {
  for (const value of ['1', '#1', '№ 1']) assert.equal(ctx.playlistPosition(value, 300), 0);
  assert.equal(ctx.playlistPosition('300', 300), 299);
  assert.equal(ctx.playlistPosition('301', 300), -1);
  assert.equal(ctx.playlistPosition('0', 300), -1);
  assert.equal(ctx.playlistPosition('9999999999999999999', 300), -1);
  assert.equal(ctx.playlistPosition('yt: 123', 300), null);
  assert.equal(ctx.playlistPosition('123', 0), -1);
});
