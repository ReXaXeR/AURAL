from pathlib import Path
import os, shutil, subprocess, zipfile, sys, secrets, posixpath
os.chdir(Path(__file__).parent)
sdk=Path('sdk')
sdk.mkdir(exist_ok=True)
def run(*args):
    subprocess.run(list(map(str,args)),check=True)
def fetch(file,url):
    path=sdk/file
    if not path.exists():
        run('curl.exe','-fLsS','--retry','3',url,'-o',str(path)+'.tmp')
        Path(str(path)+'.tmp').rename(path)
    return zipfile.ZipFile(path)
for name,folder in [('platform-35_r02','android-35'),('build-tools_r35_windows','android-15')]:
    if not (sdk/folder).exists():
        fetch(name+'.zip','https://dl.google.com/android/repository/'+name+'.zip').extractall(sdk)
lib=fetch('lib.aar','https://repo.maven.apache.org/maven2/io/github/junkfood02/youtubedl-android/library/0.18.1/library-0.18.1.aar')
if not list(sdk.glob('yt_dlp_ejs-0.9.0*.whl')) or not list(sdk.glob('yt_dlp-2026.12.12*.whl')):
    run(sys.executable,'-m','pip','download','--no-deps','--only-binary=:all:','yt-dlp==2026.12.12','yt-dlp-ejs==0.9.0','-d',sdk)
out=Path('out')
for d in ['res/drawable','classes','dex','assets']:
    (out/d).mkdir(parents=True,exist_ok=True)
shutil.copy('../logo.png',out/'res/drawable/icon.png')
shutil.copytree('assets',out/'assets',dirs_exist_ok=True)
prefix='jni/arm64-v8a/'
runtime=out/'assets/runtime.zip'
if not runtime.exists() or runtime.stat().st_mtime < Path(__file__).stat().st_mtime:
    lib.extract(prefix+'libpython.zip.so',sdk)
    with zipfile.ZipFile(sdk/prefix/'libpython.zip.so') as src, zipfile.ZipFile(runtime,'w',8) as dest:
        for i in src.infolist():
            if i.is_dir() or i.filename.endswith(('.a','.pyc')): continue
            path=i.filename
            while src.getinfo(path).external_attr >> 28 == 10:
                path=posixpath.normpath(posixpath.join(posixpath.dirname(path),src.read(path).decode()))
            dest.writestr(i.filename,src.read(path))
        for mask in ['yt_dlp-2026.12.12*','yt_dlp_ejs-0.9.0*']:
            with zipfile.ZipFile(next(sdk.glob(mask+'.whl'))) as wheel:
                for item in wheel.namelist():
                    dest.writestr('usr/lib/python3.12/site-packages/'+item,wheel.read(item))
jdk=Path(os.environ.get('JAVA_HOME','C:/Program Files/Java/jdk-21'))/'bin'
bt=sdk/'android-15'
api=sdk/'android-35/android.jar'
run(bt/'aapt2.exe','compile','--dir',out/'res','-o',out/'resources.zip')
run(bt/'aapt2.exe','link','-o',out/'base.apk','-I',api,'--manifest','AndroidManifest.xml','-A',out/'assets',out/'resources.zip')
run(jdk/'javac.exe','-encoding','UTF-8','--release','8','-cp',api,'-d',out/'classes',*Path('java').glob('*.java'))
run(jdk/'java.exe','-cp',bt/'lib/d8.jar','com.android.tools.r8.D8','--lib',api,'--min-api','26','--output',out/'dex',*(out/'classes').rglob('*.class'))
with zipfile.ZipFile(out/'base.apk','a',8) as apk:
    apk.write(out/'dex/classes.dex','classes.dex')
    for name in ['libpython.so','libqjs.so']:
        apk.writestr('lib/arm64-v8a/'+name,lib.read(prefix+name))
run(bt/'zipalign.exe','-f','4',out/'base.apk',out/'aligned.apk')
home=Path.home()/'.android'
home.mkdir(exist_ok=True)
key=home/'lyrics-cli.jks'
pwd=home/'lyrics-cli.pass'
if not key.exists():
    pwd.write_text(secrets.token_hex(24))
    run(jdk/'keytool.exe','-genkeypair','-alias','lyrics','-keyalg','RSA','-keysize','3072','-validity','10000','-keystore',key,'-storepass:file',pwd,'-dname','CN=AURAL Android')
sign=[jdk/'java.exe','-jar',bt/'lib/apksigner.jar']
apk='AURAL-Android.apk'
run(*sign,'sign','--ks',key,'--ks-pass','file:'+str(pwd),'--out',apk,out/'aligned.apk')
run(*sign,'verify','--verbose',apk)
