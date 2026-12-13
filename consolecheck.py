from pathlib import Path
import ctypes as c,subprocess as sub,time,os,tempfile,json,sys,wave
from ctypes import wintypes as w
base=Path(__file__).resolve().parent
profile=Path(tempfile.mkdtemp(dir=base))
audio=profile/'Композитор - Тишина.wav'
with wave.open(str(audio),'wb') as f:
 f.setparams((1,2,44100,0,'NONE','NONE'))
 f.writeframes(b'\0\0'*44100*64)
(profile/'lyrics-cli').mkdir()
(profile/'lyrics-cli/attachments.json').write_text(json.dumps({'композитор\x1fтишина':{'source':'file','lrc':'[00:00.00]Проверка текста\n[00:04.00]Вторая строка\n[00:09.00]Завершение'}}),'utf8')
env=dict(os.environ,LOCALAPPDATA=str(profile),APPDATA=str(profile),WEBVIEW2_USER_DATA_FOLDER=str(profile/'wv'))
log=open(base/('console'+sys.argv[1]+'.log'),'w',encoding='utf8')
def info(*x):
 print(*x,file=log,flush=True)
info(profile)
k=c.WinDLL('kernel32',use_last_error=True)
class Coord(c.Structure):_fields_=[('x',c.c_short),('y',c.c_short)]
class Screen(c.Structure):_fields_=[('size',Coord),('cursor',Coord),('attr',w.WORD),('rect',w.SMALL_RECT),('max',Coord)]
class Record(c.Structure):_fields_=[('type',w.WORD),('pad',w.WORD),('down',w.BOOL),('repeat',w.WORD),('vk',w.WORD),('sc',w.WORD),('char',w.WCHAR),('state',w.DWORD)]
startup=sub.STARTUPINFO();startup.dwFlags=sub.STARTF_USESHOWWINDOW;startup.wShowWindow=0
p=sub.Popen([str(base/'lyrics-cli.exe')],cwd=base,env=env,startupinfo=startup,creationflags=sub.CREATE_NO_WINDOW)
k.FreeConsole()
for t in range(120):
 if k.AttachConsole(p.pid):break
 time.sleep(.1)
else:
 info("No console",p.poll(),c.get_last_error())
 if p.poll() is None:p.terminate()
 quit()
k.CreateFileW.restype=w.HANDLE
o=w.HANDLE(k.CreateFileW("CONOUT$",0xc0000000,3,None,3,0,None))
i=w.HANDLE(k.CreateFileW("CONIN$",0xc0000000,3,None,3,0,None))
def read():
 sc=Screen()
 if not k.GetConsoleScreenBufferInfo(o,c.byref(sc)):raise Exception('No console handle')
 width=sc.size.x
 h=sc.rect.Bottom-sc.rect.Top+1
 b=c.create_unicode_buffer(width*h+1)
 n=w.DWORD()
 if not k.ReadConsoleOutputCharacterW(o,b,width*h,Coord(0,sc.rect.Top),c.byref(n)):raise Exception('read fail')
 res=[]
 for y in range(h):
  b=c.create_unicode_buffer(width+1)
  k.ReadConsoleOutputCharacterW(o,b,width,Coord(0,sc.rect.Top+y),c.byref(n))
  if b.value.strip(): res.append(str(y)+' '+b.value.rstrip())
 return f'width={width} h={h} top={sc.rect.Top} cursor={sc.cursor.y}\n'+'\n'.join(res)
def keys(text):
 events=[]
 for char in text:
  vk=ord(char.upper()) if char.isascii() and char.isalnum() else {'/':191,'\r':13,' ':32}.get(char,231)
  for down in (1,0):events.append(Record(1,0,down,1,vk,0,char,0))
 n=w.DWORD()
 if not k.WriteConsoleInputW(i,(Record*len(events))(*events),len(events),c.byref(n)):raise Exception('send')
def check(word,timeout=18):
 start=time.monotonic()
 last=''
 while time.monotonic()-start<timeout:
  snap=read()
  if word in snap:
   info('OK',word,snap[:750])
   return
  if snap!=last:
   info(snap[:2000])
   last=snap
  time.sleep(.4)
 raise Exception('missing '+word)
def overlay(expected):
 u=c.WinDLL('user32')
 u.FindWindowW.restype=w.HWND
 for _ in range(24):
  h=u.FindWindowW(None,'lyrics-cli · Оверлей')
  owner=w.DWORD()
  if h:
   u.GetWindowThreadProcessId(w.HWND(h),c.byref(owner))
   if owner.value==p.pid and bool(u.IsWindowVisible(w.HWND(h)))==expected:
    info('overlay',expected)
    return
  time.sleep(.25)
 raise Exception('overlay visibility '+str(expected)+' pid='+str(owner.value))
try:
 check("ГОТОВ")
 if sys.argv[1]=='size':
  u=c.WinDLL('user32')
  k.GetConsoleWindow.restype=w.HWND
  hwnd=w.HWND(k.GetConsoleWindow())
  assert hwnd and not u.IsWindowVisible(hwnd)
  for px,py in [(1360,790),(800,510),(1500,870)]:
   assert u.MoveWindow(hwnd,0,0,px,py,True)
   time.sleep(1.15)
   sc=Screen()
   assert k.GetConsoleScreenBufferInfo(o,c.byref(sc))
   width,height=sc.rect.Right-sc.rect.Left+1,sc.rect.Bottom-sc.rect.Top+1
   info('actual',width,height)
   snap=read()
   info('resize',snap[:220],snap[-410:])
   assert '0   LYRICS / CLI' in snap and 'top=0' in snap
   assert '─'*width in snap and str(height-1)+'   F1' in snap
  keys('t')
  check('ТЕМЫ')
  keys('2\r')
  check('Тема сохранена')
 elif sys.argv[1]=='spotify':
  keys('/https://open.spotify.com/playlist/37i9dQZF1DWXRqgorJj26U\r')
  check('Сохранено: 200',120)
  keys('3')
  check('200 тр.')
 else:
  keys('/'+str(audio)+'\r')
  check('Сохранена копия')
  keys('\r')
  check('ИГРАЕТ')
  overlay(True)
  time.sleep(1)
  keys(' ')
  check('ПАУЗА')
  overlay(False)
  keys('l')
  time.sleep(.45)
  keys('2')
  check('Избранное   ·   1 / 1')
 info('PASS')
except Exception as e: info('FAIL',repr(e),p.poll())
finally:
 try:keys('q'); p.wait(timeout=6)
 except: 
  if p.poll() is None:p.terminate()
 k.FreeConsole()
 info('exit',p.poll())

