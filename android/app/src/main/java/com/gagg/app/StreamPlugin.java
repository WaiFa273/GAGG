package com.gagg.app;

import android.app.Activity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 原生 SSE 流式请求（CapacitorHttp 不支持流式，WebView 的 fetch 又被 CORS 拦）。
 * 用标准库 HttpURLConnection，不依赖第三方。
 * JS 侧通过 streamEvent 事件接收：{ id, data } / { id, done } / { id, error }。
 * 支持多流并发（按 id 区分），cancel 可中断。
 */
@CapacitorPlugin(name = "Stream")
public class StreamPlugin extends Plugin {

    private final ConcurrentHashMap<String, HttpURLConnection> running = new ConcurrentHashMap<>();

    private void emit(JSObject data) {
        Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(() -> notifyListeners("streamEvent", data));
        } else {
            notifyListeners("streamEvent", data);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        String id = call.getString("id", "default");
        String url = call.getString("url");
        String token = call.getString("token");
        String body = call.getString("body");
        if (url == null || body == null) {
            call.reject("缺少 url 或 body");
            return;
        }
        call.resolve();

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(300000);
                conn.setRequestProperty("Content-Type", "application/json");
                if (token != null && !token.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                }
                running.put(id, conn);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.getBytes(StandardCharsets.UTF_8));
                    os.flush();
                }

                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    InputStream es = conn.getErrorStream();
                    StringBuilder sb = new StringBuilder();
                    if (es != null) {
                        BufferedReader er = new BufferedReader(new InputStreamReader(es, StandardCharsets.UTF_8));
                        String l;
                        while ((l = er.readLine()) != null) sb.append(l);
                        er.close();
                    }
                    JSObject ev = new JSObject();
                    ev.put("id", id);
                    ev.put("error", "HTTP " + code + ": " + sb);
                    emit(ev);
                    return;
                }

                InputStream is = conn.getInputStream();
                if (is != null) {
                    BufferedReader reader = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (!line.startsWith("data:")) continue;
                        String payload = line.substring(5).trim();
                        if (payload.equals("[DONE]")) break;
                        JSObject ev = new JSObject();
                        ev.put("id", id);
                        ev.put("data", payload);
                        emit(ev);
                    }
                    reader.close();
                }

                JSObject done = new JSObject();
                done.put("id", id);
                done.put("done", true);
                emit(done);
            } catch (Exception e) {
                JSObject ev = new JSObject();
                ev.put("id", id);
                ev.put("error", e.getMessage() == null ? "网络错误" : e.getMessage());
                emit(ev);
            } finally {
                running.remove(id);
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id", "default");
        HttpURLConnection c = running.remove(id);
        if (c != null) c.disconnect();
        call.resolve();
    }
}
