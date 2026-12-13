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
# Intercept launch only in a scratch copy.
sandbox=base/'browser-test'/'runtime'
def copy(src,dst):
 if str(src).endswith(('.js','.html','.css')) or not Path(dst).exists():shutil.copy2(src,dst)
shutil.copytree(base/'runtime',sandbox,copy_function=copy,dirs_exist_ok=True)
target=sandbox/'resources/app/main/browser.js'
target.write_text(target.read_text('utf8').replace("await shell.openExternal(base+'#'+page+'.'+ticket);","fs.writeFileSync(path.join(app.getPath('userData'),({spotify:'tab',import:'full',settings:'settings'})[page]),base+'#'+page+'.'+ticket);"),'utf8')
assert "await shell.openExternal(" not in target.read_text('utf8')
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
 send('hotkeys')
 assert len(wait(lambda m:m['event']=='bindings')['list'])==8
 send('bindStart')
 wait(lambda m:m['event']=='notice' and 'Нажмите' in m['text'])
 send('bindSet','4/Alt+Z')
 assert wait(lambda m:m['event']=='bindings')['list'][4]['acc']=='Alt+Z'
 print('PASS keys',flush=True)
 for cmd in ['import','spotify','settings']:
  send(cmd)
  wait(lambda m:m['event']=='notice' and 'браузере' in m['text'])
 r=subprocess.Popen(['node','browser-test/import.cjs',str(data)])
 assert r.wait(timeout=200)==0
 wait(lambda m:m['event']=='rows' and len(m['rows'])>100)
 send('playlists')
 m=wait(lambda m:m['event']=='rows' and m['mode']=='playlists')
 assert int(m['rows'][0]['artist'].split()[0])>100
 assert not state['state']['sample']['playing']
 print('PASS IMPORT ONLY',m['rows'][0]['artist'],flush=True)
finally:
 if p.poll()==None:
  try:send('exit');p.wait(timeout=4)
  except: p.terminate()

