'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const load=name=>fs.readFileSync(require.resolve('../src/app/'+name),'utf8');
const scope=vm.createContext({});
vm.runInContext(load('look').split('const LOGO =')[0]+'\n'+load('terminal-themes')+
  '\nthis.spectrum=terminalThemes.spectrum;this.colors=terminalThemes.table;this.contrast=contrastOf;',scope);
test('All foreground/background combinations preserve contrast',()=>{
  for (const hue of [0,42,120,180,220,290,350]) {
    const x=scope.colors({lookMode:'light',lookTheme:'custom',lookHue:hue},'#44eaac');
    assert.equal(x.list.length,9);
    assert.equal(x.mode,1);
    assert.equal(x.index,8);
    for (const row of x.list) {
      assert.equal(row.colors.length,3);
      for(const palette of row.colors){
        for(const key of ['accent','dim','text','info']) assert.ok(scope.contrast(palette[key],palette.bg)>=5);
      }
    }
  }
});
test('Automatic palette changes with artwork and does not replace fixed colors',()=>{
  const s={lookMode:'black',lookTheme:'rose',lookCover:true};
  const a=scope.colors(s,'#ffee00'), b=scope.colors(s,'#40aeff');
  assert.equal(a.list[a.index].id,'cover');
  assert.equal(a.mode,2);
  assert.notDeepEqual(a.overlay,b.overlay);
  assert.deepEqual(a.list[4],b.list[4]);
  assert.deepEqual([...a.list[4].colors[2].bg],[0,0,0]);
});


test('Keyboard preview matches all saved custom hues, including zero',()=>{
  const spectrum=scope.spectrum();
  assert.equal(spectrum.length,72);
  for(const [i,preview] of spectrum.entries()){
    const saved=scope.colors({lookTheme:'custom',lookHue:i*5},null);
    assert.equal(saved.hue,i*5);
    assert.deepEqual(preview,saved.list[saved.index].colors);
  }
});
