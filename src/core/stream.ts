import { Capacitor, registerPlugin } from '@capacitor/core';

interface StreamPlugin {
  start(o: { id: string; url: string; token?: string; body: string }): Promise<void>;
  cancel(o: { id: string }): Promise<void>;
}

const Stream = registerPlugin<StreamPlugin>('Stream');

export interface StreamEvent {
  id: string;
  data?: string;
  done?: boolean;
  error?: string;
}

/**
 * 发一个流式 chat 请求，每收到一个 SSE data 负载就回调 onPayload（原始 JSON 字符串）。
 * 原生走 StreamPlugin（OkHttp，多流并发按 id 区分）；浏览器走 fetch + ReadableStream。
 */
export function streamChat(opts: {
  id?: string;
  url: string;
  token: string;
  body: object;
  onPayload: (payload: string) => void;
}): Promise<void> {
  const id = opts.id || `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const bodyStr = JSON.stringify(opts.body);

  if (!Capacitor.isNativePlatform()) {
    return streamWeb(opts.url, opts.token, bodyStr, opts.onPayload);
  }

  return new Promise((resolve, reject) => {
    let handle: { remove: () => Promise<void> } | null = null;
    let settled = false;
    const cleanup = () => {
      if (handle) {
        void handle.remove().catch(() => {});
        handle = null;
      }
    };

    void (async () => {
      try {
        handle = await (Stream as unknown as {
          addListener: (
            name: 'streamEvent',
            cb: (e: StreamEvent) => void,
          ) => Promise<{ remove: () => Promise<void> }>;
        }).addListener('streamEvent', (ev: StreamEvent) => {
          if (ev.id !== id) return;
          if (ev.error) {
            if (!settled) {
              settled = true;
              cleanup();
              reject(new Error(ev.error));
            }
            return;
          }
          if (ev.data) opts.onPayload(ev.data);
          if (ev.done && !settled) {
            settled = true;
            cleanup();
            resolve();
          }
        });
        await Stream.start({ id, url: opts.url, token: opts.token, body: bodyStr });
      } catch (e) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      }
    })();
  });
}

async function streamWeb(url: string, token: string, bodyStr: string, onPayload: (p: string) => void) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: bodyStr,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const reader = res.body?.getReader();
  if (!reader) throw new Error('当前环境不支持流式响应');
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return;
      onPayload(payload);
    }
  }
}

export function cancelStream(id: string): void {
  if (!Capacitor.isNativePlatform()) return;
  void Stream.cancel({ id }).catch(() => {});
}
