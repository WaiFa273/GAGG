#!/usr/bin/env node
/**
 * 在指定视口尺寸下渲染手机上的 WebView 并截图（不影响真机显示）
 *
 *   node tools/cdp-shot.mjs 1280x800 out.png [hash]
 *   node tools/cdp-shot.mjs 1024x1366 out.png #/course/marxism
 */
import fs from 'node:fs';
import WebSocket from 'ws';

const [sizeArg, outArg, hash] = process.argv.slice(2);
if (!sizeArg || !outArg) {
  console.error('用法: node tools/cdp-shot.mjs <宽x高> <输出.png> [hash]');
  process.exit(1);
}
const [w, h] = sizeArg.split('x').map(Number);

const list = await (await fetch('http://127.0.0.1:9222/json')).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.error('没有找到 WebView 页面');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();

function send(method, params = {}) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(msgId, { resolve, reject });
    setTimeout(() => reject(new Error(`${method} 超时`)), 20000);
  });
}

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error.message));
  else p.resolve(msg.result);
});

const timer = setTimeout(() => {
  console.error('整体超时');
  process.exit(1);
}, 45000);

ws.on('open', async () => {
  try {
    if (hash) {
      await send('Runtime.evaluate', {
        expression: `location.hash='${hash}'`,
        awaitPromise: true,
        userGesture: true,
      });
      await new Promise((r) => setTimeout(r, 1200));
    }

    await send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: 2,
      mobile: w < 900,
    });
    await new Promise((r) => setTimeout(r, 900));

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(outArg, Buffer.from(shot.data, 'base64'));

    await send('Emulation.clearDeviceMetricsOverride');
    console.log(`已保存 ${outArg} (${w}x${h})`);
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  } catch (e) {
    console.error('失败:', e.message);
    process.exit(1);
  }
});
