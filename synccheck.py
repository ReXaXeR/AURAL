from pathlib import Path
import os,subprocess,threading,queue,json,time,wave
base=Path(__file__).resolve().parent
import tempfile
data=Path(tempfile.mkdtemp(dir=base))
data.mkdir(exist_ok=True)
(data/'library.json').write_text(json.dumps(dict(tracks={},playlists=[],order=[],settings={'cliVolumeSetup':True,'hotkeysOn':False})),'utf8')
import uuid
pipe=uuid.uuid4().hex
import shutil
sandbox=base/'runtime'
audio=data/'silence.wav'
with wave.open(str(audio),'wb') as f:
 f.setparams((1,2,44100,0,'NONE','NONE'))
 f.writeframes(bytes(44100*2*60))
tracks={k:dict(id=k,title='Test '+k,artist='Band',duration=60,file=str(audio),source='Spotify',added=1) for k in ['first','second','third']}
(data/'library.json').write_text(json.dumps(dict(tracks=tracks,order=list(tracks),playlists=[dict(id='mix',name='Mix',tracks=list(tracks))],settings=dict(cliVolumeSetup=True,hotkeysOn=False,wave=False))),'utf8')
p=subprocess.Popen([sandbox/'electron.exe'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=open(base/'stderr.log','wb'),env=dict(os.environ,LBX_CLI=pipe,LBX_DATA=str(data)),creationflags=subprocess.CREATE_NO_WINDOW)
for i in range(100):
 try:
  conn=open('\\\\.\\pipe\\lyrics-cli-'+pipe,'r+b',buffering=0);break
 except OSError: time.sleep(.1)
q=queue.Queue()
def read():
 buf=b''
 while True:
  try:b=conn.read(65536)
  except OSError:break
  if not b:break
  buf+=b
  while b'\n' in buf:
   line,buf=buf.split(b'\n',1)
   q.put(json.loads(line))
threading.Thread(target=read,daemon=True).start()
state={}
def wait(cond,n=18):
 end=time.time()+n
 while time.time()<end:
  if p.poll()!=None: raise Exception('exit '+str(p.returncode))
  try: m=q.get(timeout=.35)
  except queue.Empty:continue
  state[m['event']]=m
  if m['event'] in ['notice','ready']:print(m,flush=True)
  if cond(m):return m
 raise Exception('timeout')
def send(a,val='',**kw):
 conn.write((json.dumps(dict(action=a,index=0,version=state.get('rows',{}).get('version',0),value=val,**kw))+'\n').encode())
try:
 wait(lambda m:m['event']=='ready')
 for attempt,service in enumerate(['Spotify','browser','SoundCloud']):
  x=dict(service=service,key=attempt+1,artist='Band',title='Test second',duration=60000,position=22000,current=True)
  for n in range(18):
   x['position']+=500
   send('external',tracks=[x])
   try:
    req=wait(lambda m:m['event']=='handoff',.43)
    break
   except Exception as err:
    if str(err)!='timeout':raise
  else:raise Exception('No request')
  assert not state['state']['sample']['playing']
  assert req['key']==x['key']
  if attempt==0:
   send('handoffResult',token=req['token'],ok=False)
   wait(lambda m:m['event']=='notice' and 'паузу' in m['text'])
   assert not state['state']['sample']['playing']
   print('PASS pause denied')
  else:
   send('external',tracks=[])
   send('handoffResult',token=req['token'],ok=True,position=25600)
   got=wait(lambda m:m['event']=='state' and m['sample']['playing'])
   print('HANDOFF',service,got['sample']['positionMs'],got['index'],got['count'],flush=True)
   assert 24800<=got['sample']['positionMs']<=26900 and got['index']==1 and got['count']==3
   send('next')
   wait(lambda m:m['event']=='state' and m['id']=='third' and m['sample']['playing'])
   send('toggle')
   wait(lambda m:m['event']=='state' and not m['sample']['playing'])
  send('external',tracks=[])
 print('PASS SYNC')
finally:
 if p.poll()==None:
  try:send('exit');p.wait(timeout=4)
  except: p.terminate()

