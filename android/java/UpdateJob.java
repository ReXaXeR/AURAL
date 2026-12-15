package io.rexaxer.lyricscli;

import android.app.*;
import android.app.job.*;
import android.content.*;
import android.os.*;
import java.lang.ref.WeakReference;

public final class UpdateJob extends JobService {
    static final int ID=3202;
    static final String CHANNEL="aural.releases", OPEN="io.rexaxer.lyricscli.UPDATES";
    static final long INTERVAL=12*3600000L;
    private volatile JobParameters active;
    static WeakReference<Updater> visible=new WeakReference<>(null);

    static SharedPreferences prefs(Context c){return c.getSharedPreferences("updates",MODE_PRIVATE);}
    static void schedule(Context c){
        JobScheduler js=c.getSystemService(JobScheduler.class);
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL,"Новые версии AURAL",NotificationManager.IMPORTANCE_DEFAULT));
        if(!prefs(c).getBoolean("auto",true)){
            js.cancel(ID);
            nm.cancel(ID);
            return;
        }
        if(js.getPendingJob(ID)==null){
            JobInfo task=new JobInfo.Builder(ID,new ComponentName(c,UpdateJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true).setPeriodic(INTERVAL,3600000L)
                .setBackoffCriteria(30*60000L,JobInfo.BACKOFF_POLICY_EXPONENTIAL).build();
            js.schedule(task);
        }
    }
    static boolean allowed(Context c){
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        NotificationChannel channel=nm.getNotificationChannel(CHANNEL);
        return nm.areNotificationsEnabled()&&channel!=null&&channel.getImportance()!=NotificationManager.IMPORTANCE_NONE;
    }
    static synchronized void announce(Context c,Release r){
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        SharedPreferences p=prefs(c);
        if(r==null){nm.cancel(ID);return;}
        if(!r.shouldNotify(p.getBoolean("auto",true),allowed(c),p.getString("notified","")))return;
        Intent open=new Intent(c,Main.class).setAction(OPEN)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap=PendingIntent.getActivity(c,ID,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        Notification notice=new Notification.Builder(c,CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("Доступна AURAL "+r.version)
            .setContentText("Нажмите, чтобы открыть обновление.")
            .setContentIntent(tap).setCategory(Notification.CATEGORY_STATUS)
            .setOnlyAlertOnce(true).setAutoCancel(true).build();
        try{
            nm.notify(ID,notice);
            p.edit().putString("notified",r.version).apply();
        }catch(SecurityException denied){ /* Permission changed during the check. */ }
    }
    static void persist(SharedPreferences p,Release r,long now)throws Exception{
        p.edit().putLong("last",now).putString("pending",r==null?"[]":r.persist()).apply();
    }
    public boolean onStartJob(JobParameters params){
        SharedPreferences p=prefs(this);
        long now=System.currentTimeMillis();
        if(!p.getBoolean("auto",true)||now-p.getLong("last",0)<3600000L)return false;
        active=params;
        Engine.pool.execute(()->{
            boolean retry=false;
            boolean locked=Updater.running.compareAndSet(false,true);
            try{
                if(!locked){retry=true;return;}
                String installed=getPackageManager().getPackageInfo(getPackageName(),0).versionName;
                Release r=Release.latest(installed);
                if(active!=params||!p.getBoolean("auto",true))return;
                persist(p,r,now);
                announce(this,r);
            }catch(Exception e){retry=true;}
            finally{
                if(locked)Updater.running.set(false);
                boolean reschedule=retry;
                new Handler(Looper.getMainLooper()).post(()->{
                    if(active!=params)return;
                    active=null;
                    jobFinished(params,reschedule);
                    Updater target=visible.get();
                    if(target!=null&&!reschedule)target.refresh();
                });
            }
        });
        return true;
    }
    public boolean onStopJob(JobParameters params){
        active=null;
        return prefs(this).getBoolean("auto",true);
    }
    public static final class Replaced extends BroadcastReceiver {
        public void onReceive(Context c,Intent i){
            if(Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())){
                c.getSystemService(NotificationManager.class).cancel(ID);
                schedule(c);
            }
        }
    }
}
