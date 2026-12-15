package io.rexaxer.lyricscli;
import org.json.*;
import java.io.*;
import java.nio.file.Files;
import java.util.*;

public class UpdateCheck {
    static void require(boolean ok){if(!ok)throw new AssertionError();}
    static JSONObject asset(String tag)throws Exception{
        return new JSONObject().put("tag_name",tag).put("assets",new JSONArray().put(
          new JSONObject().put("name",Release.APK).put("size",100).put("state","uploaded")
          .put("browser_download_url","https://github.com/"+Release.REPO+"/releases/download/"+tag+"/"+Release.APK)
          .put("digest","sha256:"+String.join("",Collections.nCopies(64,"a")))));
    }
    public static void main(String[] args)throws Exception{
        JSONArray releases=new JSONArray().put(asset("v0.2.9")).put(asset("android-v0.2.10"))
          .put(asset("v10.0.0").put("draft",true)).put(asset("v4.1.0").put("prerelease",true));
        Release r=Release.find(releases,"0.2.1");
        require(r.version.equals("0.2.10"));
        require(r.shouldNotify(true,true,"0.2.9"));
        require(!r.shouldNotify(true,true,"0.2.10"));
        require(!r.shouldNotify(true,false,""));
        require(!r.shouldNotify(false,true,""));
        require(Release.find(releases,"0.2.10")==null);
        require(Release.find(new JSONArray(r.persist()),"0.2.1").url.equals(r.url));
        JSONObject altered=asset("v1.0.0");
        altered.getJSONArray("assets").getJSONObject(0).put("browser_download_url","https://example.org/file.apk");
        try{Release.find(new JSONArray().put(altered),"0.2.1");throw new AssertionError();}
        catch(SecurityException expected){}
        System.out.println("Version, notification, prerelease, cache and URL checks OK");
        if(args.length==0)return;
        Release live=Release.latest(args[0]);
        if(live==null){System.out.println("Already current");return;}
        File file=new File("out/download-test.apk");
        live.download(file,n->{});
        System.out.println("Verified "+live.version+" "+file.length()+" "+live.sha);
        try(RandomAccessFile f=new RandomAccessFile(file,"rw")){f.writeByte(0);}
        try{live.verify(file);throw new AssertionError();}
        catch(SecurityException expected){System.out.println("Altered APK rejected");}
        Files.delete(file.toPath());
    }
}
