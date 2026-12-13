import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { importPackFromFile } from './core/pack';

// 自动化测试入口：允许通过调试协议直接导入内置题库包
(window as unknown as Record<string, unknown>).__gagg = { importPackFromFile };

/**
 * 键盘避让由原生负责：AndroidManifest 里 activity 声明 adjustResize，
 * Capacitor 的 SystemBars 插件会给 decorView 补 IME padding，WebView 随之缩小，
 * 底部 fixed 元素自动上移。这里只保留一个 visualViewport 兜底，
 * 万一某些机型没走上面那条路（可视视口被键盘压缩），再用 --kb 顶起底栏。
 */
const vv = window.visualViewport;
if (vv) {
  const applyVV = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', `${kb > 80 ? Math.round(kb) : 0}px`);
  };
  vv.addEventListener('resize', applyVV);
  vv.addEventListener('scroll', applyVV);
  applyVV();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
