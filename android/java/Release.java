package io.rexaxer.lyricscli;

import java.io.*;
import java.net.*;
import java.security.MessageDigest;
import java.util.*;
import org.json.*;

final class Release {
    static final String REPO="ReXaXeR/AURAL";
    static final String API="https://api.github.com/repos/"+REPO+"/releases?per_page=20";
    static final String APK="AURAL-Android.apk";
    final String version,url,sha;
    final long size;

    private Release(String version,String link,String digest,long bytes){
        this.version=version;url=link;sha=digest;size=bytes;
    }
    boolean shouldNotify(boolean enabled,boolean permitted,String previous){
        return enabled&&permitted&&!version.equals(previous);
    }
    String persist()throws JSONException{
        String tag=url.substring(url.lastIndexOf("/download/")+10,url.lastIndexOf('/'));
        JSONObject file=new JSONObject().put("name",APK).put("state","uploaded").put("size",size)
            .put("digest","sha256:"+sha).put("browser_download_url",url);
        return new JSONArray().put(new JSONObject().put("tag_name",tag).put("assets",new JSONArray().put(file))).toString();
    }
    static int compare(String a,String b){
        String[] x=a.split("\\."),y=b.split("\\.");
        for(int i=0;i<3;i++){
            int r=Integer.compare(Integer.parseInt(x[i]),Integer.parseInt(y[i]));
            if(r!=0)return r;
        }
        return 0;
    }
    static Release find(JSONArray releases,String installed)throws Exception{
        Release best=null;
        for(int i=0;i<releases.length();i++){
            JSONObject r=releases.getJSONObject(i);
            String tag=r.optString("tag_name");
            if(r.optBoolean("draft")||r.optBoolean("prerelease")||
               !tag.matches("(android-)?v[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}"))continue;
            String v=tag.substring(tag.indexOf('v')+1);
            if(compare(v,best==null?installed:best.version)<=0)continue;
            JSONArray files=r.optJSONArray("assets");
            if(files==null)continue;
            for(int j=0;j<files.length();j++){
                JSONObject file=files.getJSONObject(j);
                if(!APK.equals(file.optString("name"))||!"uploaded".equals(file.optString("state")))continue;
                String url="https://github.com/"+REPO+"/releases/download/"+tag+"/"+APK;
                String digest=file.optString("digest");
                long length=file.optLong("size");
                if(!url.equals(file.optString("browser_download_url"))||!digest.matches("sha256:[a-f0-9]{64}")||
                   length<1||length>200L*1024*1024)throw new SecurityException();
                best=new Release(v,url,digest.substring(7),length);
            }
        }
        return best;
    }
    static HttpURLConnection open(String address)throws IOException{
        URL target=new URL(address);
        for(int i=0;i<5;i++){
            String host=target.getHost().toLowerCase(Locale.ROOT);
            if(!"https".equals(target.getProtocol())||target.getUserInfo()!=null||
               !(host.equals("api.github.com")||host.equals("github.com")||host.endsWith(".githubusercontent.com")))
                throw new SecurityException();
            HttpURLConnection c=(HttpURLConnection)target.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(12000);c.setReadTimeout(25000);
            c.setRequestProperty("User-Agent","AURAL-Android");
            try{
                int status=c.getResponseCode();
                if(status==200)return c;
                if(status<300||status>=400||c.getHeaderField("Location")==null)throw new IOException("HTTP "+status);
                target=new URL(target,c.getHeaderField("Location"));
            }catch(Exception e){c.disconnect();throw e;}
            c.disconnect();
        }
        throw new IOException();
    }
    static Release latest(String installed)throws Exception{
        HttpURLConnection c=open(API);
        try(InputStream in=c.getInputStream()){
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] buf=new byte[16384];int n;
            while((n=in.read(buf))!=-1){
                if(out.size()+n>2*1024*1024)throw new IOException();
                out.write(buf,0,n);
            }
            return find(new JSONArray(out.toString("UTF-8")),installed);
        }finally{c.disconnect();}
    }
    interface Progress { void update(int percent)throws IOException; }
    void download(File file,Progress progress)throws Exception{
        HttpURLConnection c=open(url);
        try(InputStream in=c.getInputStream();FileOutputStream out=new FileOutputStream(file)){
            byte[] buf=new byte[65536];long total=0;int n,percent=-1;
            while((n=in.read(buf))!=-1){
                total+=n;
                if(total>size)throw new SecurityException();
                out.write(buf,0,n);
                int value=(int)(total*100/size);
                if(value!=percent){progress.update(value);percent=value;}
            }
            if(total!=size)throw new IOException();
        }finally{c.disconnect();}
        verify(file);
    }
    void verify(File file)throws Exception{
        if(file.length()!=size)throw new SecurityException();
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        try(InputStream in=new FileInputStream(file)){
            byte[] buf=new byte[65536];int n;
            while((n=in.read(buf))!=-1)digest.update(buf,0,n);
        }
        StringBuilder s=new StringBuilder();
        for(byte b:digest.digest())s.append(String.format(Locale.ROOT,"%02x",b&255));
        if(!sha.equals(s.toString()))throw new SecurityException();
    }
}
