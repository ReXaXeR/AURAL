package io.rexaxer.lyricscli;

import android.content.*;
import android.content.pm.*;
import android.net.*;
import android.provider.Settings;
import java.io.*;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.*;

final class Updater {
    static final AtomicBoolean running=new AtomicBoolean();
    private final Main activity;
    private final SharedPreferences prefs;
    private final PackageInfo installed;
    private final File apk;
    private volatile Release candidate;
    private volatile String stage="idle",error="";
    private volatile int progress;
    private boolean permissionPending;
    Updater(Main a){
        activity=a;
        prefs=a.getSharedPreferences("updates",Context.MODE_PRIVATE);
        apk=ApkProvider.file(a);
        try{
            installed=a.getPackageManager().getPackageInfo(a.getPackageName(),PackageManager.GET_SIGNATURES);
            try{candidate=Release.find(new JSONArray(prefs.getString("pending","[]")),installed.versionName);}
            catch(Exception invalid){candidate=null;}
            if(candidate!=null)stage=apk.isFile()?"ready":"available";
            else if(!running.get()){apk.delete();prefs.edit().remove("pending").apply();}
        }catch(Exception e){throw new IllegalStateException(e);}
    }
    void refresh(){
        if(!running.get()){
            try{
                Release next=Release.find(new JSONArray(prefs.getString("pending","[]")),installed.versionName);
                if(next==null&&candidate!=null){candidate=null;stage="current";}
                if(next!=null&&(candidate==null||!next.sha.equals(candidate.sha))){
                    candidate=next;stage="available";error="";
                }
                UpdateJob.announce(activity,next);
            }catch(Exception ignored){}
        }
        activity.emit("update",state());
    }
    boolean wifi(){
        ConnectivityManager manager=activity.getSystemService(ConnectivityManager.class);
        NetworkCapabilities caps=manager.getNetworkCapabilities(manager.getActiveNetwork());
        return caps!=null&&caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)&&!manager.isActiveNetworkMetered();
    }
    String state(){
        try{
            Release r=candidate;
            return new JSONObject().put("version",installed.versionName).put("auto",prefs.getBoolean("auto",true))
                .put("notifications",UpdateJob.allowed(activity)).put("last",prefs.getLong("last",0)).put("stage",stage).put("error",error)
                .put("progress",progress).put("latest",r==null?"":r.version).put("bytes",r==null?0:r.size).toString();
        }catch(Exception e){return "{}";}
    }
    void change(String s){stage=s;activity.emit("update",state());}
    void checkPackage(File file,Release r){
        PackageInfo next=activity.getPackageManager().getPackageArchiveInfo(file.getPath(),PackageManager.GET_SIGNATURES);
        if(next==null||!installed.packageName.equals(next.packageName)||next.versionCode<=installed.versionCode||
           !r.version.equals(next.versionName)||installed.signatures==null||installed.signatures.length==0||
           !Arrays.equals(installed.signatures,next.signatures))throw new SecurityException();
    }
    void run(String action){
        if("notifications".equals(action)){
            activity.runOnUiThread(()->activity.notificationSettings());
            return;
        }
        if("toggle".equals(action)){
            prefs.edit().putBoolean("auto",!prefs.getBoolean("auto",true)).apply();
            UpdateJob.schedule(activity);
            change(stage);
            if(prefs.getBoolean("auto",true)){
                activity.runOnUiThread(()->activity.askNotifications());
                run("auto");
            }
            return;
        }
        boolean automatic="auto".equals(action);
        if(automatic&&!prefs.getBoolean("auto",true))return;
        if(automatic&&"ready".equals(stage)&&apk.isFile()&&
            System.currentTimeMillis()-prefs.getLong("last",0)<12*3600000L)return;
        if(!running.compareAndSet(false,true))return;
        Engine.pool.execute(()->{
            File part=new File(activity.getCacheDir(),"aural-update.pending.apk");
            try{
                long now=System.currentTimeMillis();
                boolean due=now-prefs.getLong("last",0)>=12*3600000L;
                boolean fetch="check".equals(action)||(automatic&&due&&now-prefs.getLong("attempt",0)>900000);
                if(fetch){
                    error="";change("checking");
                    prefs.edit().putLong("attempt",now).apply();
                    Release latest=Release.latest(installed.versionName);
                    UpdateJob.persist(prefs,latest,now);
                    UpdateJob.announce(activity,latest);
                    candidate=latest;
                    if(latest==null){apk.delete();change("current");return;}
                }
                Release r=candidate;
                if(r==null)return;
                if(apk.isFile()){
                    try{r.verify(apk);checkPackage(apk,r);}
                    catch(Exception bad){apk.delete();}
                }
                if("install".equals(action)){
                    if(!apk.isFile())throw new SecurityException();
                    activity.runOnUiThread(this::install);
                    return;
                }
                if(apk.isFile()){error="";change("ready");return;}
                if(!"download".equals(action)&&(!wifi()||!prefs.getBoolean("auto",true))){
                    change("available");return;
                }
                if(automatic&&now-prefs.getLong("downloadAttempt",0)<900000){change("available");return;}
                prefs.edit().putLong("downloadAttempt",now).apply();
                error="";progress=0;change("downloading");
                r.download(part,percent->{
                    if(!"download".equals(action)&&(!prefs.getBoolean("auto",true)||!wifi()))throw new InterruptedIOException();
                    progress=percent;
                    if(percent%5==0)change("downloading");
                });
                checkPackage(part,r);
                if(!part.renameTo(apk))throw new IOException();
                change("ready");
            }catch(InterruptedIOException e){
                if(e instanceof java.net.SocketTimeoutException)error="Сервер не ответил. Повторите позже.";
                change(candidate==null?"idle":"available");
            }catch(Exception e){
                error=e instanceof SecurityException?"Проверка обновления не пройдена. Установка отменена.":"Не удалось проверить или загрузить обновление. Проверьте сеть и свободное место.";
                change(candidate==null?"idle":apk.isFile()?"ready":"available");
            }finally{part.delete();running.set(false);}
        });
    }
    private void install(){
        if(activity.isDestroyed()||activity.isFinishing())return;
        try{
            if(!activity.getPackageManager().canRequestPackageInstalls()){
                permissionPending=true;
                activity.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:"+activity.getPackageName())),70);
                return;
            }
            Intent intent=new Intent(Intent.ACTION_VIEW).setDataAndType(ApkProvider.URI,ApkProvider.TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(intent);
        }catch(Exception e){activity.emit("error","Не удалось открыть установщик Android");}
    }
    void permissionResult(){
        if(!permissionPending)return;
        permissionPending=false;
        if(activity.getPackageManager().canRequestPackageInstalls())run("install");
        else activity.emit("error","Android не разрешил установку. APK сохранён.");
    }
}
