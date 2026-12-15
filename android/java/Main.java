package io.rexaxer.lyricscli;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.*;
import android.net.Uri;
import android.webkit.*;
import android.view.*;
import android.graphics.*;
import android.widget.*;
import org.json.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.security.*;

public class Main extends Activity {
 WebView web;
 Updater updater;
 SharedPreferences data;
 static String id(String url){
    try{return android.util.Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(url.getBytes(StandardCharsets.UTF_8)),11);}
    catch(Exception e){throw new RuntimeException(e);}
 }
 public void onCreate(Bundle saved){
    super.onCreate(saved);
    data=getSharedPreferences("songs",MODE_PRIVATE);
    UpdateJob.schedule(this);
    updater=new Updater(this);
    web=new WebView(this);
    web.setBackgroundColor(Color.rgb(15,15,20));
    if(Build.VERSION.SDK_INT>=30)getWindow().setDecorFitsSystemWindows(false);
    WebSettings s=web.getSettings();
    s.setJavaScriptEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(false);
    web.setWebViewClient(new WebViewClient(){
        public void onPageFinished(WebView v,String url){
            loaded=true;updater.refresh();showUpdateIntent();askNotifications();
        }
        public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
    });
    web.addJavascriptInterface(new Bridge(),"Phone");
    FrameLayout frame=new FrameLayout(this);
    frame.addView(web);
    if(Build.VERSION.SDK_INT>=30){
        frame.setOnApplyWindowInsetsListener((v,i)->{
            Insets b=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
            v.setPadding(b.left,b.top,b.right,b.bottom);return WindowInsets.CONSUMED;
        });
    }
    setContentView(frame);
    web.loadUrl("file:///android_asset/index.html");
 }
 private boolean loaded;
 void askNotifications(){
    SharedPreferences prefs=UpdateJob.prefs(this);
    if(Build.VERSION.SDK_INT>=33&&prefs.getBoolean("auto",true)&&!prefs.getBoolean("asked",false)
       &&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
        prefs.edit().putBoolean("asked",true).apply();
        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},71);
    }
 }
 void notificationSettings(){
    Intent i;
    if(getSystemService(NotificationManager.class).areNotificationsEnabled()){
        i=new Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
          .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID,UpdateJob.CHANNEL);
    }else i=new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
    startActivity(i.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));
 }
 private void showUpdateIntent(){
    if(!loaded||!UpdateJob.OPEN.equals(getIntent().getAction()))return;
    getIntent().setAction(null);
    updater.refresh();
    web.evaluateJavascript("updateMenu()",null);
 }
 protected void onNewIntent(Intent i){super.onNewIntent(i);setIntent(i);showUpdateIntent();}
 protected void onResume(){
    super.onResume();
    UpdateJob.visible=new java.lang.ref.WeakReference<>(updater);
    if(loaded)updater.refresh();
 }
 protected void onPause(){
    if(UpdateJob.visible.get()==updater)UpdateJob.visible.clear();
    super.onPause();
 }
 public void onRequestPermissionsResult(int request,String[] permissions,int[] results){
    super.onRequestPermissionsResult(request,permissions,results);
    if(request==71)updater.refresh();
 }
 public void onBackPressed(){
    web.evaluateJavascript("back()",r->{if(!"true".equals(r))moveTaskToBack(true);});
 }
 void emit(String event,Object value){
    runOnUiThread(()->{if(!isDestroyed())web.evaluateJavascript("receive("+JSONObject.quote(event)+","+JSONObject.quote(String.valueOf(value))+")",null);});
 }
 class Bridge {
    @JavascriptInterface public String updates(){return updater.state();}
    @JavascriptInterface public void update(String action){updater.run(action);}
    @JavascriptInterface public String read(){return data.getString("library","{}");}
    @JavascriptInterface public void write(String raw){data.edit().putString("library",raw).apply();}
    @JavascriptInterface public String pc(){
        String code=data.getString("pc","");
        return code.isEmpty()?"":code.split("/")[0];
    }
    @JavascriptInterface public void unlink(){data.edit().remove("pc").apply();}
    @JavascriptInterface public void exchange(String code,String view){
        String target=code.isEmpty()?data.getString("pc",""):code.trim();
        long seq=Math.max(System.currentTimeMillis(),data.getLong("seq",0)+1);
        data.edit().putLong("seq",seq).apply();
        Engine.pool.execute(()->{
            try{
                String result=AuralSync.exchange(target,seq,view);
                JSONObject packet=new JSONObject(result);
                String credential=packet.optString("credential","");
                packet.remove("credential");
                data.edit().putString("pc",credential.isEmpty()?target:target.split("/")[0]+"/"+credential).apply();
                emit("library",packet.toString());
            }catch(IllegalArgumentException e){emit("pcError","Проверьте адрес и код из настроек ПК");}
            catch(GeneralSecurityException e){emit("pcError","Создайте новый код на ПК и свяжите устройства снова");}
            catch(Exception e){emit("pcError","ПК недоступен. Проверьте Wi-Fi и запуск AURAL");}
        });
    }
    @JavascriptInterface public String counts(){
        return new JSONObject(getSharedPreferences("listens",MODE_PRIVATE).getAll()).toString();
    }
    @JavascriptInterface public String saved(String ids){
        JSONArray found=new JSONArray();
        try{
            JSONArray a=new JSONArray(ids);
            for(int i=0;i<a.length();i++)if(Engine.file(Main.this,a.getString(i),true).isFile())found.put(a.getString(i));
        }catch(Exception ignored){}
        return found.toString();
    }
    @JavascriptInterface public void recommend(String raw,boolean offline,String artist){
        runOnUiThread(()->{try{Player.picks=new JSONArray(raw);Player.offline=offline;Player.favorite=artist;}catch(Exception ignored){}});
    }
    @JavascriptInterface public String state(){return Player.snapshot;}
    @JavascriptInterface public void sync(){runOnUiThread(()->{
        emit("queue",Player.queue);emit("history",new JSONArray(Player.history));
    });}
    @JavascriptInterface public void options(int volume,int repeat,boolean mix,boolean wave){
        runOnUiThread(()->{
            Player.volume=volume;Player.repeat=repeat;Player.shuffle=mix;Player.wave=wave;
            if(Player.instance!=null)Player.instance.command("volume",0);
        });
    }
    @JavascriptInterface public void play(String json,int index){
        runOnUiThread(()->{
            try{
                JSONArray q=new JSONArray(json);
                if(q.optJSONObject(index)==null)return;
                Player.queue=q;Player.index=index;
                startForegroundService(new Intent(Main.this,Player.class).setAction("start"));
            }catch(Exception e){emit("error","Не удалось запустить плеер");}
        });
    }
    @JavascriptInterface public void command(String name,int arg){runOnUiThread(()->{
        if(Player.instance!=null)Player.instance.command(name,arg);
    });}
    @JavascriptInterface public void append(String json){runOnUiThread(()->{
        try{Player.queue.put(new JSONObject(json));}catch(Exception ignored){}
    });}
    @JavascriptInterface public void request(String mode,String query,String tag){
        ("download".equals(mode)?Engine.downloads:Engine.pool).execute(()->{
            try{
                if("search".equals(mode)){
                    JSONArray rows=new JSONArray(Engine.run(Main.this,mode,query,null));
                    for(int i=0;i<rows.length();i++){
                        JSONObject row=rows.getJSONObject(i);
                        row.put("id",id(row.getString("url")));
                    }
                    emit(tag,rows);
                }else if("lyrics".equals(mode))emit(tag,Engine.run(Main.this,mode,query,null));
                else if("download".equals(mode)){
                    Engine.audio(Main.this,new JSONObject(query),true);
                    emit(tag,"ok");
                }
            }catch(Exception e){emit(tag,"");}
        });
    }
    @JavascriptInterface public void playlist(){
        runOnUiThread(()->startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"),3));
    }
    @JavascriptInterface public void pick(boolean lyrics){
        runOnUiThread(()->{
            Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
               .setType(lyrics?"*/*":"audio/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,!lyrics);
            startActivityForResult(intent,lyrics?2:1);
        });
    }
 }
 protected void onActivityResult(int request,int resultCode,Intent intent){
    super.onActivityResult(request,resultCode,intent);
    if(request==70){updater.permissionResult();return;}
    if(resultCode!=RESULT_OK||intent==null)return;
    Engine.pool.execute(()->{
        try{
            if(request==3){
                JSONObject d=new JSONObject(Engine.read(this,intent.getData()));
                if(!"playlist".equals(d.optString("linkbox"))&&!"linkbox-playlist-share".equals(d.optString("schema")))throw new Exception();
                JSONArray tracks=d.getJSONArray("tracks"),result=new JSONArray();
                for(int i=0;i<Math.min(5000,tracks.length());i++){
                    JSONObject t=tracks.optJSONObject(i);if(t==null)continue;
                    String title=t.optString("title","").trim(),artist=t.optString("artist","").trim();
                    String url=t.optString("sourceUrl",t.optString("url",""));
                    if(title.length()>300||artist.length()>300||title.isEmpty())continue;
                    if(url.length()>2000||!url.matches("https://([a-zA-Z0-9-]+\\.)*(youtube\\.com|youtu\\.be|soundcloud\\.com)/.+"))
                        url="ytsearch1:"+artist+" "+title+" audio";
                    result.put(new JSONObject().put("id",id(url)).put("url",url).put("title",title).put("artist",artist)
                      .put("seconds",Math.min(86400,Math.max(0,t.optInt("duration")))));
                }
                if(result.length()==0)throw new Exception();
                emit("playlist",new JSONObject().put("name",d.optString("name","Linkbox")).put("tracks",result));
                return;
            }
            if(request==2){emit("lrc",Engine.read(this,intent.getData()));return;}
            ClipData files=intent.getClipData();
            int count=files==null?1:files.getItemCount();
            for(int i=0;i<count;i++){
                try{emit("file",Engine.importTrack(this,files==null?intent.getData():files.getItemAt(i).getUri()));}
                catch(Exception e){emit("error","Файл не поддерживается");}
            }
        }catch(Exception e){emit("error","Ошибка чтения файла");}
    });
 }
}
