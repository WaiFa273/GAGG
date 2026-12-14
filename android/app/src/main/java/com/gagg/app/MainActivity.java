package com.gagg.app;

import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

import java.util.List;

/**
 * 系统栏与软键盘留白。
 *
 * 为什么要自己写：
 *  - Capacitor 8 的 Keyboard 插件发现 SystemBars 存在就跳过 resize（Keyboard.java:152）；
 *  - SystemBars 又在「键盘覆盖窗口」模式下跳过 IME 处理；
 *  - 两者互相礼让，结果键盘盖住页面底部。
 *
 * 为什么不能直接读 insets：
 *  键盘完全展开后，Android 上报的 ime insets 只剩 1px 占位值，真实高度只存在于
 *  键盘展开/收起的动画过程中（WindowInsetsAnimationCompat.onProgress）。所以这里
 *  在动画回调里累积真实高度，结束时再用 isVisible 决定保留还是清零。
 */
public class MainActivity extends BridgeActivity {

    private View decorView;
    private int lastImeHeight = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SaveFilePlugin.class);
        registerPlugin(StreamPlugin.class);
        super.onCreate(savedInstanceState);

        // 显式关闭「窗口自己处理 insets」，否则 IME insets 会被系统消费掉
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        decorView = getWindow().getDecorView();

        // 状态栏 / 手势条 / 刘海：只注入 CSS 变量，由页面自己控制留白
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, insets) -> {
            Insets sys = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            injectSafeArea(sys);
            return insets;
        });

        // 键盘：在动画过程中取真实高度
        ViewCompat.setWindowInsetsAnimationCallback(
                decorView,
                new WindowInsetsAnimationCompat.Callback(
                        WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                    @Override
                    public WindowInsetsCompat onProgress(WindowInsetsCompat insets,
                                                         List<WindowInsetsAnimationCompat> running) {
                        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
                        if (ime > lastImeHeight) lastImeHeight = ime;
                        else if (ime == 0) lastImeHeight = 0;
                        applyIme(ime);
                        return insets;
                    }

                    @Override
                    public void onEnd(WindowInsetsAnimationCompat animation) {
                        WindowInsetsCompat root = ViewCompat.getRootWindowInsets(decorView);
                        boolean visible = root != null
                                && root.isVisible(WindowInsetsCompat.Type.ime());
                        applyIme(visible ? lastImeHeight : 0);
                    }
                });

        // 页面首次加载时 insets 可能已经分发过一轮，补发一次确保 CSS 变量到位
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.post(() -> ViewCompat.requestApplyInsets(decorView));
            webView.postDelayed(() -> ViewCompat.requestApplyInsets(decorView), 600);
        }
    }

    /** 键盘让位：给 decorView 加底部 padding，WebView 变矮，fixed 底栏自然上浮 */
    private void applyIme(int height) {
        int h = Math.max(0, height);
        if (decorView.getPaddingBottom() != h) {
            decorView.setPadding(0, 0, 0, h);
            Log.i("GAGGINSETS", "ime=" + h);
        }
    }

    private void injectSafeArea(Insets sys) {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;

        float density = getResources().getDisplayMetrics().density;
        int top = Math.round(sys.top / density);
        int left = Math.round(sys.left / density);
        int right = Math.round(sys.right / density);
        int bottom = Math.round(sys.bottom / density);

        String js = "try{"
                + "var s=document.documentElement.style;"
                + "s.setProperty('--safe-area-inset-top','" + top + "px');"
                + "s.setProperty('--safe-area-inset-right','" + right + "px');"
                + "s.setProperty('--safe-area-inset-bottom','" + bottom + "px');"
                + "s.setProperty('--safe-area-inset-left','" + left + "px');"
                + "}catch(e){}";
        webView.evaluateJavascript(js, null);
    }
}
