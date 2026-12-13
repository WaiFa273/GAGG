#!/usr/bin/env node
/**
 * 在手机上的 GAGG WebView 里执行一段 JS（走 Chrome DevTools Protocol）
 *
 *   adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
 *   node tools/cdp.mjs "document.title"
 *   node tools/cdp.mjs --file tmp/probe.js
 */
import fs from 'node:fs';
import WebSocket from 'ws';

const args = process.argv.slice(2);
let expr = '';
if (args[0] === '--file') expr = fs.readFileSync(args[1], 'utf8');
else expr = args.join(' ');
if (!expr) {
  console.error('用法: node tools/cdp.mjs "<JS 表达式>" | --file <path>');
  process.exit(1);
}

const list = await (await fetch(`http://127.0.0.1:${process.env.CDP_PORT || 9222}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.error('没有找到 WebView 页面，确认 adb forward 与 App 是否在前台');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
const timer = setTimeout(() => {
  console.error('超时');
  process.exit(1);
}, 20000);

ws.on('open', () => {
  ws.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      },
    }),
  );
});

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.id !== 1) return;
  clearTimeout(timer);
  if (msg.result?.exceptionDetails) {
    console.error('异常:', msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text);
  } else {
    const v = msg.result?.result?.value;
    console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  }
  ws.close();
  process.exit(0);
});

ws.on('error', (e) => {
  clearTimeout(timer);
  console.error('连接失败:', e.message);
  process.exit(1);
});
