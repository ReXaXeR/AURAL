'use strict'
const Library=(()=>{
 function stats(db,device,counts,id){
    const t=db.songs[id],r=t.remote||{},pd=Object.assign({},r.pd)
    const previous=pd[device]||0
    pd[device]=Math.max(previous,counts[id]||0)
    const plays=Math.max(r.plays||0,Object.values(pd).reduce((s,n)=>s+n,0)-pd[device]+previous+(r.p0||0))+pd[device]-previous
    const lastPlayed=Math.max(r.lastPlayed||0,counts['at:'+id]||0)
    return {plays,pd,p0:r.p0||0,lastPlayed}
 }
 function rank(db,counts,context=[],offline=false,now=Date.now()){
    const artists=new Map(),weights=new Map(),affinity=new Map(),recent=new Map()
    db.history.forEach((id,i)=>recent.set(id,1/(1+i/8)))
    const focus=new Set(context.slice(-10)),queued=new Set(context)
    const likes=new Set(db.likes)
    const artist=id=>(db.songs[id].artist||'').trim().toLowerCase()
    const ids=[...new Set([...db.library,...db.history,...context])].filter(id=>db.songs[id])
    for(const id of ids){
        const {plays,lastPlayed}=stats(db,db.device,counts,id)
        const age=Math.max(0,now-lastPlayed)/86400000
        const score=(plays?Math.log2(1+plays)*3+5/(1+age/10):0)+(recent.get(id)||0)*.6+(likes.has(id)?2:0)
        weights.set(id,score)
        if(artist(id))artists.set(artist(id),(artists.get(artist(id))||0)+score+(focus.has(id)?9:0))
    }
    for(const l of db.lists){
        const songs=[...new Set(l.ids)]
        const total=songs.reduce((v,id)=>v+(weights.get(id)||0)+(focus.has(id)?12:0),0)/Math.sqrt(songs.length||1)
        for(const id of songs)affinity.set(id,Math.max(affinity.get(id)||0,total))
    }
    const pool=ids.filter(id=>!queued.has(id)).map(id=>{
        const base=weights.get(id)||0
        const related=Math.min(12,affinity.get(id)||0)+Math.min(9,(artists.get(artist(id))||0)*.6)
        return {id,score:offline?base*2+related:base*.7+related-5*(recent.get(id)||0),known:base+related}
    }).filter(x=>x.known>0).sort((a,b)=>b.score-a.score)
    const out=[],seen=new Set(),perArtist=new Map()
    for(const limit of [2,5,Infinity])for(const x of pool){
        const name=artist(x.id),n=perArtist.get(name)||0
        if(seen.has(x.id)||(name&&n>=limit))continue
        seen.add(x.id);perArtist.set(name,n+1);out.push(x.id)
        if(out.length>=100)return out
    }
    return out
 }
 function exportView(db,counts){
    const tracks={},idMap=new Map(),likes=new Set(db.likes)
    for(const id of db.library){
        const t=db.songs[id]
        if(!t.url&&!t.remote)continue
        const peer=t.remote?.id||id
        idMap.set(id,peer)
        const item=t.remote||{id:peer,title:t.title,artist:t.artist,duration:t.seconds||0,added:t.added||0,
           ...(t.url.startsWith('https://')?{url:t.url}:{search:t.url.replace(/^ytsearch1:/,'')}),
           thumb:/^https:/.test(t.art)?t.art:''}
        tracks[peer]={...item,...stats(db,db.device,counts,id),liked:likes.has(id),lt:t.lt||item.lt||0}
    }
    const playlists=db.lists.map(l=>({...l.remote,gid:l.gid,name:l.name,mt:l.mt||0,tracks:l.ids.map(id=>idMap.get(id)).filter(Boolean)}))
    return {v:1,tracks,order:Object.keys(tracks),playlists}
 }
 function apply(db,response,sent){
    const {view:v,aliases}=response,lookup=new Map(),likes=new Set(db.likes)
    const urlMap=new Map(Object.values(db.songs).filter(t=>t.url).map(t=>[t.url,t.id]))
    for(const id of db.library){
        const t=db.songs[id],peer=t.remote?.id||id
        lookup.set(aliases[peer]||peer,id)
    }
    for(const peer of v.order){
        const r=v.tracks[peer]
        let url=[r.alt,r.url].find(u=>typeof u==='string'&&u.startsWith('https://')&&!u.includes('open.spotify.com/'))
        if(!url&&!r.exactSource)url='ytsearch1:'+(r.search||[r.artist,r.title,'audio'].filter(Boolean).join(' '))
        if(!url)continue
        const id=lookup.get(peer)||urlMap.get(url)||peer
        lookup.set(peer,id)
        const t=db.songs[id]||{}
        const old=sent.tracks[t.remote?.id||id]
        if(!old||!(t.lt>old.lt)){
           if(r.liked)likes.add(id);else likes.delete(id)
           t.lt=r.lt||0
        }
        db.songs[id]={...t,id,remote:r,title:r.title||t.title||'Без названия',artist:r.artist||'',url,art:r.thumb||t.art||'',seconds:r.duration||0}
    }
    const ids=v.order.map(id=>lookup.get(id)).filter(Boolean)
    const retained=db.library.filter(id=>{
        const t=db.songs[id]
        if(!v.removed?.[t.remote?.id||id]||t.saved)return true
        likes.delete(id);return false
    })
    db.library=[...new Set([...retained,...ids])]
    db.likes=[...likes]
    const lists=new Map(db.lists.map(l=>[l.gid,l]))
    for(const r of v.playlists){
        const local=lists.get(r.gid)
        if(local&&local.mt>(sent.playlists.find(p=>p.gid===r.gid)?.mt||0))continue
        const rows=r.tracks.map(id=>lookup.get(id)).filter(Boolean)
        if(local)local.ids.forEach((id,i)=>{if(!db.songs[id]?.url)rows.splice(i,0,id)})
        lists.set(r.gid,{name:r.name,gid:r.gid,mt:r.mt||0,ids:rows,remote:r})
    }
    db.lists=[...lists.values()].filter(l=>!v.removedPl?.[l.gid]||l.ids.some(id=>!db.songs[id]?.url))
    db.history=[...new Set([...ids.filter(id=>db.songs[id].remote?.lastPlayed).sort((a,b)=>db.songs[b].remote.lastPlayed-db.songs[a].remote.lastPlayed),...db.history])].slice(0,200)
 }
 return {rank,exportView,apply}
})()
if(typeof module!=='undefined')module.exports=Library
