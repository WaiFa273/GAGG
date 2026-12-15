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

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 导出文件时调起系统「另存为」界面，让用户自己选保存位置。
 *
 * 注意：base64 数据必须先落到临时文件、并从 PluginCall 的 data 里移除，
 * 否则启动选择器时 Capacitor 保存 Activity 状态会带上这份大字符串，
 * 超过 Binder 事务限制（约 1MB）直接抛 TransactionTooLargeException 闪退。
 */
@CapacitorPlugin(name = "SaveFile")
public class SaveFilePlugin extends Plugin {

    private static final String TMP_NAME = "gagg-export.tmp";
    private static String pendingTempPath;

    @PluginMethod
    public void save(PluginCall call) {
        String filename = call.getString("filename", "file.bin");
        String base64 = call.getString("data");
        String mime = call.getString("mime", "application/octet-stream");
        if (base64 == null) {
            call.reject("缺少 data");
            return;
        }

        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            File tmp = new File(getContext().getCacheDir(), TMP_NAME);
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
            }
            pendingTempPath = tmp.getAbsolutePath();
        } catch (Exception e) {
            call.reject("准备数据失败：" + e.getMessage());
            return;
        }

        // 把大字段从 call 的数据里去掉，避免 Activity 保存状态时超 Binder 限制
        try {
            call.getData().put("data", "");
        } catch (Exception ignored) {
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        startActivityForResult(call, intent, "saveResult");
    }

    @ActivityCallback
    private void saveResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String tmpPath = pendingTempPath;
        pendingTempPath = null;

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("已取消");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("未选择保存位置");
            return;
        }
        if (tmpPath == null) {
            call.reject("数据已失效，请重试");
            return;
        }

        try (InputStream in = new FileInputStream(tmpPath);
             OutputStream os = getActivity().getContentResolver().openOutputStream(uri)) {
            if (os == null) {
                call.reject("无法写入该位置");
                return;
            }
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                os.write(buf, 0, n);
            }
            os.flush();
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("写入失败：" + e.getMessage());
        } finally {
            try {
                //noinspection ResultOfMethodCallIgnored
                new File(tmpPath).delete();
            } catch (Exception ignored) {
            }
        }
    }
}
