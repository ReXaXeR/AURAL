'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('Similar-track cache stays bounded and recent entries stay reusable', async () => {
  let requests = 0;
  const resolve = {
    run: async () => { requests++; return JSON.stringify({ entries: [] }); },
    trackFromInfo: entry => entry,
  };
  const ctx = vm.createContext({ require: () => resolve, module: { exports: {} }, URLSearchParams });
  vm.runInContext(fs.readFileSync(require.resolve('../lib/similar'), 'utf8'), ctx);
  const tracks = Array.from({ length: 170 }, (_, i) => ({ id: `track-${i}`, title: `Song ${i}`, ytId: `video${String(i).padStart(6, '0')}` }));
  for (const track of tracks) await ctx.module.exports.similar(track);
  assert.ok(vm.runInContext('cache.size', ctx) <= 128);
  const before = requests;
  await ctx.module.exports.similar(tracks.at(-1));
  assert.equal(requests, before);
  await ctx.module.exports.similar(tracks[0]);
  assert.equal(requests, before + 1);
});
