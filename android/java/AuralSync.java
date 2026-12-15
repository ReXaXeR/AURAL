package io.rexaxer.lyricscli;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.Base64;
import javax.crypto.*;
import javax.crypto.spec.*;
import org.json.JSONObject;

final class AuralSync {
 static byte[] bytes(String s){return s.getBytes(StandardCharsets.UTF_8);}
 static byte[] hash(String s)throws Exception{return MessageDigest.getInstance("SHA-256").digest(bytes(s));}
 static String hex(byte[] data){
    StringBuilder s=new StringBuilder();
    for(byte b:data)s.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
    return s.toString();
 }
 static String exchange(String code,long seq,String view)throws Exception{
    String[] parts=code.trim().split("/",-1);
    if(parts.length!=2||!parts[1].matches("[A-Za-z0-9_-]{24}")||
       !parts[0].matches("(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.)[0-9.]+:[0-9]{1,5}"))
       throw new IllegalArgumentException();
    URL url=new URL("http://"+parts[0]+"/api/aural");
    String[] octets=url.getHost().split("\\.",-1);
    if(octets.length!=4||url.getPort()>65535)throw new IllegalArgumentException();
    for(String o:octets)if(!o.matches("0|[1-9][0-9]{0,2}")||Integer.parseInt(o)>255)throw new IllegalArgumentException();
    byte[] key=hash("aural:"+parts[1]),iv=new byte[12];
    new SecureRandom().nextBytes(iv);
    String nonce=Base64.getEncoder().encodeToString(iv);
    Cipher aes=Cipher.getInstance("AES/GCM/NoPadding");
    SecretKeySpec secret=new SecretKeySpec(key,"AES");
    aes.init(Cipher.ENCRYPT_MODE,secret,new GCMParameterSpec(128,iv));
    aes.updateAAD(bytes("aural/request"));
    byte[] payload=aes.doFinal(bytes("{\"seq\":"+seq+",\"view\":"+view+"}"));
    JSONObject packet=new JSONObject().put("id",hex(hash(hex(key))).substring(0,24))
       .put("iv",nonce).put("box",Base64.getEncoder().encodeToString(payload));
    HttpURLConnection conn=(HttpURLConnection)url.openConnection(Proxy.NO_PROXY);
    conn.setInstanceFollowRedirects(false);
    conn.setConnectTimeout(5000);conn.setReadTimeout(30000);
    conn.setDoOutput(true);conn.setRequestMethod("POST");
    conn.setRequestProperty("Content-Type","application/json");
    try{
        try(OutputStream out=conn.getOutputStream()){out.write(bytes(packet.toString()));}
        if(conn.getResponseCode()==403)throw new GeneralSecurityException();
        try(InputStream in=conn.getInputStream()){
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] buf=new byte[16384];int n;
            while((n=in.read(buf))!=-1){
                if(out.size()+n>32000000)throw new IOException();
                out.write(buf,0,n);
            }
            JSONObject result=new JSONObject(out.toString("UTF-8"));
            aes.init(Cipher.DECRYPT_MODE,secret,new GCMParameterSpec(128,Base64.getDecoder().decode(result.getString("iv"))));
            aes.updateAAD(bytes("aural/response/"+nonce));
            return new String(aes.doFinal(Base64.getDecoder().decode(result.getString("box"))),StandardCharsets.UTF_8);
        }
    }finally{conn.disconnect();}
 }
}
