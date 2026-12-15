package io.rexaxer.lyricscli;
import android.app.*;
import android.content.*;
import android.media.*;
import android.media.session.*;
import android.os.*;
import org.json.*;
import java.io.*;
import java.util.*;

public class Player extends Service {
 static Player instance;
 static volatile String snapshot="{}";
 static JSONArray queue=new JSONArray(),picks=new JSONArray();
 static boolean offline;
 static String favorite="";
 int heard;
 boolean counted;
 long lastTick;
 void countListen(){
    long now=SystemClock.elapsedRealtime();
    if(ready&&desired&&!counted&&mp.isPlaying()){
        heard+=Math.min(500,Math.max(0,now-lastTick));
        if(heard>=Math.min(10000,Math.max(350,mp.getDuration()/2))){
            counted=true;
            String id=current().optString("id");
            SharedPreferences prefs=getSharedPreferences("listens",MODE_PRIVATE);
            prefs.edit().putInt(id,prefs.getInt(id,0)+1).putLong("at:"+id,System.currentTimeMillis()).apply();
        }
    }
    lastTick=now;
 }
 boolean extend(){
    Set<String> seen=new HashSet<>();
    for(int i=0;i<queue.length();i++)seen.add(queue.optJSONObject(i).optString("id"));
    int n=queue.length();
    for(int i=0;i<picks.length()&&queue.length()<n+8;i++){
        JSONObject t=picks.optJSONObject(i);
        if(t!=null&&seen.add(t.optString("id")))queue.put(t);
    }
    return queue.length()>n;
 }
 static int index,repeat,volume=100;
 static boolean shuffle,wave=true;
 static final ArrayList<String> history=new ArrayList<>();
 Handler ui=new Handler(Looper.getMainLooper());
 MediaPlayer mp;
 MediaSession session;
 AudioManager manager;
 AudioFocusRequest focus;
 boolean ready,desired,resume;
 String error="";
 int generation;
 JSONObject current(){return queue.optJSONObject(index);}
 final BroadcastReceiver noisy=new BroadcastReceiver(){
    public void onReceive(Context c,Intent i){pause();}
 };
 public void onCreate(){
    super.onCreate(); instance=this;
    manager=getSystemService(AudioManager.class);
    focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
      .setOnAudioFocusChangeListener(change->{
         if(change<0){boolean was=desired;pause();resume=was&&change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT;}
         else if(change==1&&resume)play();
      }).build();
    if(Build.VERSION.SDK_INT>=33) registerReceiver(noisy,new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),RECEIVER_NOT_EXPORTED);
    else registerReceiver(noisy,new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
    session=new MediaSession(this,"AURAL");
    session.setCallback(new MediaSession.Callback(){
        public void onPlay(){play();}
        public void onPause(){pause();}
        public void onSkipToNext(){next(false);}
        public void onSkipToPrevious(){previous();}
        public void onSeekTo(long ms){seek((int)ms);}
        public void onStop(){stopSelf();}
    });
    session.setActive(true);
    getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("music","Музыка",NotificationManager.IMPORTANCE_LOW));
    ui.post(new Runnable(){public void run(){countListen();publish();ui.postDelayed(this,350);}});
 }
 PendingIntent action(String name,int id){
    return PendingIntent.getService(this,id,new Intent(this,Player.class).setAction(name),PendingIntent.FLAG_IMMUTABLE);
 }
 void update(){
    JSONObject t=current(); if(t==null)return;
    long duration=ready?mp.getDuration():0;
    session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,t.optString("title"))
     .putString(MediaMetadata.METADATA_KEY_ARTIST,t.optString("artist")).putLong(MediaMetadata.METADATA_KEY_DURATION,duration).build());
    int state=desired?(ready?PlaybackState.STATE_PLAYING:PlaybackState.STATE_BUFFERING):PlaybackState.STATE_PAUSED;
    session.setPlaybackState(new PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY|PlaybackState.ACTION_PAUSE|PlaybackState.ACTION_PLAY_PAUSE|PlaybackState.ACTION_SKIP_TO_NEXT|PlaybackState.ACTION_SKIP_TO_PREVIOUS|PlaybackState.ACTION_SEEK_TO|PlaybackState.ACTION_STOP)
        .setState(state,ready?mp.getCurrentPosition():0,desired&&ready?1:0).build());
    Notification n=new Notification.Builder(this,"music").setSmallIcon(android.R.drawable.ic_media_play)
        .setContentTitle(t.optString("title")).setContentText(error.isEmpty()?t.optString("artist"):error)
        .setContentIntent(PendingIntent.getActivity(this,0,new Intent(this,Main.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE))
        .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0,1,2))
        .addAction(android.R.drawable.ic_media_previous,"Назад",action("prev",1))
        .addAction(desired?android.R.drawable.ic_media_pause:android.R.drawable.ic_media_play,desired?"Пауза":"Играть",action("toggle",2))
        .addAction(android.R.drawable.ic_media_next,"Далее",action("next",3))
        .addAction(android.R.drawable.ic_menu_close_clear_cancel,"Закрыть",action("stop",4)).build();
    startForeground(1,n);
    publish();
 }
 void publish(){
    if(current()==null)return;
    try{snapshot=new JSONObject().put("counted",counted).put("length",queue.length()).put("id",current().optString("id")).put("index",index).put("playing",desired)
      .put("loading",!ready&&error.isEmpty()).put("error",error).put("pos",ready?mp.getCurrentPosition():0)
      .put("duration",ready?mp.getDuration():0).toString();}catch(Exception ignored){}
 }
 public int onStartCommand(Intent intent,int flags,int start){
    if(current()==null){stopSelf();return START_NOT_STICKY;}
    String a=intent.getAction();
    if("start".equals(a))load();else command(a,0);
    return START_NOT_STICKY;
 }
 void command(String a,int v){
    switch(a){
      case "toggle":if(desired)pause();else play();break;
      case "next":next(false);break;
      case "prev":previous();break;
      case "seek":seek(v);break;
      case "volume":if(ready)mp.setVolume(volume/100f,volume/100f);break;
      case "stop":stopSelf();break;
    }
 }
 void seek(int ms){if(ready){mp.seekTo(Math.max(0,Math.min(ms,mp.getDuration())));update();}}
 void pause(){resume=false;desired=false;if(ready)mp.pause();update();}
 void play(){
    resume=false;
    if(!error.isEmpty()){load();return;}
    desired=true;
    if(ready){
        if(manager.requestAudioFocus(focus)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED)mp.start();
        else desired=false;
    }
    update();
 }
 void previous(){if(ready&&mp.getCurrentPosition()>3000)seek(0);else{index=(index+queue.length()-1)%queue.length();load();}}
 void next(boolean ended){
    if(ended&&repeat==1){heard=0;counted=false;seek(0);play();return;}
    if(shuffle&&queue.length()>1)index=(index+1+new Random().nextInt(queue.length()-1))%queue.length();
    else if(index+1<queue.length())index++;
    else if(ended&&repeat==0&&!wave){desired=false;seek(0);return;}
    else if(repeat==0&&wave&&extend())index++;
    else if(offline)index=0;
    else if(ended&&repeat==0&&wave){
        int token=++generation;
        String artist=favorite.isEmpty()?current().optString("artist"):favorite;
        String q="yt:"+(artist.isEmpty()?current().optString("title"):artist)+" music";
        ready=false;update();
        Engine.pool.execute(()->{
            JSONArray found=new JSONArray();
            try{found=new JSONArray(Engine.run(this,"search",q,null));}catch(Exception ignored){}
            JSONArray result=found;
            ui.post(()->{
                if(token!=generation)return;
                Set<String> ids=new HashSet<>(history);
                for(int i=0;i<queue.length();i++)ids.add(queue.optJSONObject(i).optString("id"));
                int old=queue.length();
                for(int i=0;i<result.length()&&queue.length()<old+5;i++){
                    JSONObject t=result.optJSONObject(i);
                    String id=Main.id(t.optString("url"));
                    if(ids.add(id))try{queue.put(t.put("id",id));}catch(Exception ignored){}
                }
                index=queue.length()>old?old:0;
                if(desired)load();else{error="Нажмите ▶";update();}
            });
        });return;
    }else index=0;
    load();
 }
 void fail(){ready=desired=false;error="Не удалось воспроизвести. Проверьте сеть или источник.";update();}
 void load(){
    heard=0;counted=false;
    int token=++generation;
    if(mp!=null)mp.release();
    mp=null;ready=resume=false;desired=true;error="";update();
    JSONObject song=current();
    Engine.pool.execute(()->{
        try{
            File f=Engine.audio(this,song,false);
            ui.post(()->{
                if(token!=generation)return;
                try{
                    mp=new MediaPlayer();
                    mp.setWakeMode(this,PowerManager.PARTIAL_WAKE_LOCK);
                    mp.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
                    mp.setDataSource(f.toString());
                    mp.setOnErrorListener((p,w,e)->{if(p==mp)fail();return true;});
                    mp.setOnCompletionListener(p->{if(p==mp&&ready&&desired)next(true);});
                    mp.setOnPreparedListener(p->{
                        if(p!=mp)return;
                        ready=true;command("volume",0);
                        String id=song.optString("id");
                        history.remove(id); history.add(0,id);
                        if(history.size()>200)history.remove(200);
                        if(desired)play();else update();
                    });
                    mp.prepareAsync();
                }catch(Exception e){fail();}
            });
        }catch(Exception e){ui.post(()->{if(token==generation)fail();});}
    });
 }
 public IBinder onBind(Intent i){return null;}
 public void onDestroy(){
    generation++;ui.removeCallbacksAndMessages(null);
    unregisterReceiver(noisy);manager.abandonAudioFocusRequest(focus);
    if(mp!=null)mp.release();
    session.release();instance=null;snapshot="{}";super.onDestroy();
 }
}
