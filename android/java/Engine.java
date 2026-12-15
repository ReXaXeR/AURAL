package io.rexaxer.lyricscli;
import android.content.*;
import android.media.*;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.database.Cursor;
import android.util.Base64;
import java.util.*;
import java.util.concurrent.*;
import java.io.*;
import java.util.zip.*;
import java.nio.file.*;
import org.json.*;

class Engine {
 static final ExecutorService pool=Executors.newFixedThreadPool(4);
 static final ExecutorService downloads=Executors.newSingleThreadExecutor();
 static boolean installed;
 static File root(Context c){return new File(c.getFilesDir(),"runtime1");}
 static synchronized void install(Context c)throws Exception{
    if(installed)return;
    File dir=root(c);
    if(!new File(dir,"ready").exists()){
        try(ZipInputStream z=new ZipInputStream(new BufferedInputStream(c.getAssets().open("runtime.zip")))){
            ZipEntry e;
            while((e=z.getNextEntry())!=null){
                File f=new File(dir,e.getName());
                if(!f.getCanonicalPath().startsWith(dir.getCanonicalPath()+"/"))throw new IOException();
                if(e.isDirectory())continue;
                f.getParentFile().mkdirs();
                Files.copy(z,f.toPath(),StandardCopyOption.REPLACE_EXISTING);
            }
        }
        new File(dir,"ready").createNewFile();
    }
    try(InputStream s=c.getAssets().open("music.py")){
        Files.copy(s,new File(dir,"music.py").toPath(),StandardCopyOption.REPLACE_EXISTING);
    }
    installed=true;
 }
 static String run(Context c,String mode,String query,File output)throws Exception{
    install(c);
    File dir=root(c);
    String bin=c.getApplicationInfo().nativeLibraryDir, home=dir+"/usr";
    ProcessBuilder b=new ProcessBuilder(bin+"/libpython.so",dir+"/music.py",mode,query,output==null?"":output.toString(),bin+"/libqjs.so");
    b.directory(dir);
    Map<String,String> env=b.environment();
    env.put("LD_LIBRARY_PATH",home+"/lib:"+bin);
    env.put("PYTHONHOME",home);
    env.put("PYTHONUTF8","1");
    env.put("HOME",home);
    env.put("SSL_CERT_FILE",home+"/etc/tls/cert.pem");
    env.put("TMPDIR",c.getCacheDir().toString());
    File log=File.createTempFile("log","txt",c.getCacheDir());
    Process p=b.redirectError(log).start();
    ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor();
    timer.schedule(p::destroyForcibly,mode.equals("download")?300:70,TimeUnit.SECONDS);
    try(BufferedReader r=new BufferedReader(new InputStreamReader(p.getInputStream(),"UTF-8"))){
        String line,last=null;
        while((line=r.readLine())!=null)last=line;
        if(p.waitFor()!=0||last==null)throw new IOException("Источник недоступен");
        return last;
    }finally{timer.shutdownNow();log.delete();}
 }
 static File file(Context c,String id,boolean saved){
    if(!id.matches("[a-zA-Z0-9_-]{1,100}"))throw new IllegalArgumentException();
    return new File(saved?c.getFilesDir():c.getCacheDir(),id+".audio");
 }
 static final Object[] locks={new Object(),new Object(),new Object(),new Object()};
 static File audio(Context c,JSONObject item,boolean save)throws Exception{
    String id=item.getString("id");
    synchronized(locks[id.hashCode()&3]){
        File local=file(c,id,true),cache=file(c,id,false);
        if(local.exists())return local;
        if(!cache.exists()){
            String url=item.getString("url");
            if(!url.startsWith("https://")&&!url.startsWith("ytsearch1:"))throw new IOException();
            File tmp=new File(cache+".tmp");
            run(c,"download",url,tmp);
            if(!tmp.renameTo(cache))throw new IOException();
            File[] old=c.getCacheDir().listFiles(f->f.getName().endsWith(".audio"));
            if(old!=null && old.length>12){
                Arrays.sort(old,Comparator.comparingLong(File::lastModified));
                for(int i=0;i<old.length-12;i++)old[i].delete();
            }
        }
        if(!save)return cache;
        File tmp=new File(local+".tmp");
        Files.copy(cache.toPath(),tmp.toPath(),StandardCopyOption.REPLACE_EXISTING);
        if(!tmp.renameTo(local))throw new IOException();
        return local;
    }
 }
 static String read(Context c,Uri u)throws Exception{
    try(InputStream in=c.getContentResolver().openInputStream(u)){
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        byte[] buf=new byte[8192]; int n;
        while((n=in.read(buf))!=-1){
            bytes.write(buf,0,n);
            if(bytes.size()>2000000)throw new IOException();
        }
        return bytes.toString("UTF-8");
    }
 }
 static JSONObject importTrack(Context c,Uri u)throws Exception{
    String id=UUID.randomUUID().toString(), name="Аудио";
    try(Cursor row=c.getContentResolver().query(u,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
        if(row!=null&&row.moveToFirst())name=row.getString(0);
    }
    File f=file(c,id,true);
    try(InputStream in=c.getContentResolver().openInputStream(u)){Files.copy(in,f.toPath());}
    MediaMetadataRetriever m=new MediaMetadataRetriever();
    try{
        m.setDataSource(f.toString());
        String[] parts=name.replaceFirst("\\.[^.]+$","").split(" - ",2);
        String title=m.extractMetadata(7), artist=m.extractMetadata(2);
        byte[] art=m.getEmbeddedPicture();
        String pic="";
        if(art!=null){
            android.graphics.Bitmap img=android.graphics.BitmapFactory.decodeByteArray(art,0,art.length);
            if(img!=null){
                ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                android.graphics.Bitmap.createScaledBitmap(img,220,220,true).compress(android.graphics.Bitmap.CompressFormat.JPEG,80,bytes);
                pic="data:image/jpeg;base64,"+Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP);
            }
        }
        return new JSONObject().put("id",id).put("saved",true).put("art",pic)
          .put("title",title==null?parts[parts.length-1]:title).put("artist",artist==null?(parts.length>1?parts[0]:""):artist)
          .put("seconds",Long.parseLong(m.extractMetadata(9))/1000);
    }catch(Exception e){f.delete();throw e;}finally{m.release();}
 }
}
