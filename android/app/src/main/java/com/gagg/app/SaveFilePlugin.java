package com.gagg.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;

/**
 * 导出文件时调起系统「另存为」界面，让用户自己选保存位置。
 * JS 侧把字节转成 base64 传进来，写完后返回目标 Uri。
 */
@CapacitorPlugin(name = "SaveFile")
public class SaveFilePlugin extends Plugin {

    private String pendingBase64;

    @PluginMethod
    public void save(PluginCall call) {
        String filename = call.getString("filename", "file.bin");
        String base64 = call.getString("data");
        String mime = call.getString("mime", "application/octet-stream");
        if (base64 == null) {
            call.reject("缺少 data");
            return;
        }
        pendingBase64 = base64;

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        startActivityForResult(call, intent, "saveResult");
    }

    @ActivityCallback
    private void saveResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String data = pendingBase64;
        pendingBase64 = null;

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("已取消");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("未选择保存位置");
            return;
        }
        try (OutputStream os = getActivity().getContentResolver().openOutputStream(uri)) {
            if (os == null) {
                call.reject("无法写入该位置");
                return;
            }
            os.write(Base64.decode(data, Base64.DEFAULT));
            os.flush();
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("写入失败：" + e.getMessage());
        }
    }
}
