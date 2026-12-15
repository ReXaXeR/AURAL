import sys, os, json, re, urllib.request, urllib.parse
def get(url):
    with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'AURAL/0.1 (Android)'}),timeout=15) as r:
        return r.read(5000000).decode()
def song(title,artist='',url='',art='',seconds=0):
    return dict(title=title or '?',artist=artist or '',url=url or 'ytsearch1:'+str(artist)+' '+str(title)+' audio',art=art or '',seconds=int(seconds or 0))
def spotify(kind,key):
    page=get('https://open.spotify.com/embed/'+kind+'/'+key)
    data=json.loads(re.search(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>',page,re.S)[1])
    e=data['props']['pageProps']['state']['data']['entity']
    tracks=e.get('trackList') or ([e] if kind=='track' else [])
    return [song(t.get('title') or t.get('name'), t.get('subtitle') or ', '.join(a['name'] for a in t.get('artists',[])),seconds=(t.get('duration') or 0)/1000) for t in tracks]
def main(mode,q,path,js):
    if mode=='lyrics':
        item=json.loads(q)
        params={'track_name':item['title'],'artist_name':item['artist']}
        title=re.sub(r'[\[(][^])]*(?:official|lyrics|video|visualizer|audio|клип)[^])]*[\])]','',item['title'],flags=re.I).strip()
        if ' - ' in title:
            artist,title=title.split(' - ',1)
            params['artist_name']=artist
        params['track_name']=title
        if not params['artist_name']: del params['artist_name']
        results=json.loads(get('https://lrclib.net/api/search?'+urllib.parse.urlencode(params)))
        results.sort(key=lambda t:(not t.get('syncedLyrics'),abs((t.get('duration') or 0)-item.get('seconds',0))))
        return next((t.get('syncedLyrics') or t.get('plainLyrics') for t in results if t.get('syncedLyrics') or t.get('plainLyrics')),'')
    if mode=='search':
        m=re.search(r'open\.spotify\.com/(?:intl-[a-z]+/)?(track|album|playlist)/(\w+)',q)
        if m: return spotify(*m.groups())
        if q.startswith('text:'):
            rows=json.loads(get('https://lrclib.net/api/search?q='+urllib.parse.quote(q[5:].strip())))
            return [song(r['trackName'],r['artistName'],seconds=r.get('duration')) for r in rows]
        if not q.startswith('https://'):
            p,_,tail=q.partition(':')
            if p=='ym': q='https://music.youtube.com/search?q='+urllib.parse.quote_plus(tail.strip())
            else: q=('scsearch20:' if p=='sc' else 'ytsearch20:')+(tail.strip() if p in ('sc','yt') else q)
    import yt_dlp
    opts=dict(quiet=True,noprogress=True,no_warnings=True,socket_timeout=15,retries=2,js_runtimes={'quickjs':{'path':js}},cachedir=False)
    if mode=='search':
        opts.update(extract_flat='in_playlist',playlistend=500,skip_download=True)
    else:
        opts.update(format='bestaudio[ext=m4a]/bestaudio[ext=mp3]/best[ext=mp4]/bestaudio/best',outtmpl=path,noplaylist=True,playlistend=1,fixup='never')
    with yt_dlp.YoutubeDL(opts) as y:
        info=y.extract_info(q,download=mode!='search')
        if mode!='search': return os.path.getsize(path)
        tracks=[]
        for t in info.get('entries',[info]):
            if not t: continue
            url=t.get('webpage_url') or t.get('url','')
            if not url.startswith('https://') or 'music.youtube.com/browse/' in url: continue
            pics=t.get('thumbnails') or [{}]
            tracks.append(song(t.get('track') or t.get('title'),t.get('artist') or t.get('uploader') or t.get('channel'),url,t.get('thumbnail') or pics[-1].get('url'),t.get('duration')))
        return tracks
if __name__=='__main__':
    print(json.dumps(main(*sys.argv[1:])))
