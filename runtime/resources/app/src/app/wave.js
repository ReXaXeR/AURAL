'use strict';
// Волна: похожие треки, когда очередь кончилась.
// ── Волна ──
const waveOn = () => L.settings.wave !== false;
let waveBusy = null;
function libSeed() {
  const all = L.order.map(id => L.tracks[id]).filter(t => t && !t.parent);
  if (!all.length) return null;
  const w = all.map(t => 1 + (t.liked ? 4 : 0) + Math.min(t.plays || 0, 10) / 2);
  let r = Math.random() * w.reduce((x, y) => x + y, 0);
  for (let i = 0; i < all.length; i++) { r -= w[i]; if (r <= 0) return all[i].id; }
  return all[0].id;
}
let waveGen = -1;
function waveExtend(n = 10) {
  if (waveBusy && waveGen === qGen) return waveBusy;
  const cur = Q.ids[Q.idx]; if (!cur) return Promise.resolve(false);
  if (!netOnline) return Promise.resolve(false);
  const gen = waveGen = qGen;
  const p = waveBusy = (async () => {
    // Подбор начинается заранее, поэтому учитываем и последние песни после текущей.
    const tail = Q.ids.slice(-10);
    const seeds = [...new Set(tail.reverse())].filter(id => T(id));
    // Up to three personal seeds, retaining the closest queue context.
    const used=new Set(Q.ids);
    const candidates=(L.order||[]).map(id=>L.tracks[id]).filter(t=>t&&!t.parent&&!used.has(t.id)&&(t.plays||t.lastPlayed));
    const score=t=>Math.log2(1+(t.plays||0))*3+(t.liked?2:0)+5/(1+Math.max(0,Date.now()-(t.lastPlayed||0))/864000000);
    candidates.sort((a,b)=>score(b)-score(a));
    const artists=new Set(),personal=[];
    for(const t of candidates){
      const artist=(t.artist||t.id).toLowerCase();
      if(artists.has(artist))continue;
      artists.add(artist);personal.push(t.id);
      if(personal.length===3)break;
    }
    seeds.splice(10-personal.length,personal.length,...personal);
    if (!seeds.length) return false;
    const res = await lbx.waveMore({ seeds, excludeIds: [...new Set([...Q.ids, ...hist])], n });
    if (gen !== qGen || !waveOn() || tail.some((id, i) => Q.ids.at(-1 - i) !== id)) return false; // пока подбиралось, включили другой плейлист — в него не подмешиваем
    res.forEach(t => { if (!L.tracks[t.id]) tmp.set(t.id, t); });
    const ids = res.map(t => t.id).filter(id => !Q.ids.includes(id));
    Q.ids.push(...ids); Q.base.push(...ids); ids.forEach(id => Q.waveIds.add(id));
    renderQueue();saveQueue();
    return ids.length > 0;
  })().catch(e => { if (gen === qGen) toast('Нет рекомендаций · после последнего трека список начнётся сначала'); return false; }).finally(() => { if (waveBusy === p) waveBusy = null; });
  return p;
}
async function startMyWave() {
  const seeds = [...new Set([libSeed(), libSeed(), libSeed()])].filter(Boolean);
  if (!seeds.length) return toast('Сначала добавьте в библиотеку хотя бы один трек');
  const b = document.querySelector('.hero-play'); if (b) b.classList.add('busy');
  toast('Моя волна: подбираю музыку…');
  try {
    if (!netOnline) return toast('Моей волне нужен интернет', 'error');
    const gen = qGen;
    const res = await lbx.waveMore({ seeds, excludeIds: hist.slice(-60), n: 12 });
    if (gen !== qGen) return; // пока подбиралась, включили другое — не перебиваем
    res.forEach(t => { if (!L.tracks[t.id]) tmp.set(t.id, t); });
    const ids = res.map(t => t.id);
    // немного любимого вперемешку с новым
    shuffled(L.order.filter(id => L.tracks[id]?.liked && !hist.includes(id) && !ids.includes(id))).slice(0, 3)
      .forEach((id, k) => ids.splice(Math.min(ids.length, 3 + k * 4), 0, id));
    if (!ids.length) return toast('Не получилось подобрать музыку — проверьте интернет', 'error');
    playList(ids, 0, 'mywave');
  } catch (e) { toast(errText(e), 'error'); }
  finally { if (b) b.classList.remove('busy'); }
}
$('#bWave').onclick = async () => {
  L.settings.wave = !waveOn(); await lbx.setSettings({ wave: L.settings.wave });
  $('#bWave').classList.toggle('on', waveOn());
  toast(waveOn() ? 'Автоволна включена: после очереди пойдут похожие треки' : 'Автоволна выключена');
  if (view.name === 'settings') render();
};
document.addEventListener('click', e => { // «Скопировать команду»
  const c = e.target.closest('[data-copy]'); if (!c) return;
  navigator.clipboard.writeText(c.dataset.copy); toast('Команда скопирована — вставьте её в терминал');
});
