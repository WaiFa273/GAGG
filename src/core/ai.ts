import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { getSetting, setSetting } from './db';
import type { QType } from './types';

/** AI 配置：存在 settings 表里，key 只留在本机 */
export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const DEFAULT_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';

export async function getAIConfig(): Promise<AIConfig | null> {
  const c = await getSetting<Partial<AIConfig>>('aiConfig', {});
  if (!c?.apiKey) return null;
  return {
    baseUrl: (c.baseUrl || DEFAULT_BASE).replace(/\/+$/, ''),
    apiKey: c.apiKey,
    model: c.model || DEFAULT_MODEL,
  };
}

export async function saveAIConfig(c: AIConfig): Promise<void> {
  await setSetting('aiConfig', {
    baseUrl: c.baseUrl.trim() || DEFAULT_BASE,
    apiKey: c.apiKey.trim(),
    model: c.model.trim() || DEFAULT_MODEL,
  });
}

export async function hasAIConfig(): Promise<boolean> {
  return !!(await getAIConfig());
}

/* ---------------- 录题的 system prompt ---------------- */

/**
 * 这块要**逐字节稳定**：它放在 messages 最前面，
 * 只要有一个字符变化，服务端的前缀缓存就整段失效。
 */
export const RECORD_SYSTEM_PROMPT = `你是题库录入助手。用户会给你题目图片和/或文本，请把它们整理成结构化题目。
只输出一个 JSON 对象，不要任何解释、不要 markdown 代码块。

输出格式：
{"questions":[{"type":"single","stem":"...","options":[{"k":"A","v":"..."}],"answer":["A"],"analysis":"...","chapter":"...","aiFilled":["answer","analysis"]}]}

字段说明：
- type: single(单选) | multi(多选) | fill(填空) | judge(判断) | essay(大题)
- stem: 题干纯文本。公式必须用 LaTeX：行内 $...$，独立成行 $$...$$
- options: 仅 single/multi 需要，2-6 项，key 用 A-F
- answer: 字符串数组。single/judge 恰好 1 项；multi 至少 2 项；judge 用 "T"/"F"；
  essay/fill 的答案写成一个字符串放进数组
- blanks: 仅 fill，二维数组，每个空一项、每项列出可接受的写法
- refAnswer: 仅 essay，详细解答过程
- analysis: 解析思路
- chapter: 章节名（如 "第2章 随机变量"），能从上下文判断就填
- hasImage: 题干依赖原图（关系图、几何图、表格、电路图等）时为 true
- aiFilled: 字符串数组，列出「原文没有、由你计算或补充」的字段名，例如 ["answer","analysis"]

关于补答案：
- 原文没给答案，你应当自己算出来并填入 answer/refAnswer/analysis
- 凡是自己补的，字段名必须列进 aiFilled；原文就有的不要列
- 算不出来（信息不足、题目残缺）就留空，不要硬凑

铁律：
1. 只输出 JSON，不要 \`\`\` 包裹
2. 题干、选项、数据必须忠实于原文，禁止改动或编造题目内容
3. 题干里去掉题号（"1."、"例题 2"），但教材出处（如"（教材第11页习题1.2第6题）"）保留
4. 图片是题目就按题输出，不是题目（封面、目录、笔记）就返回 {"questions":[]}
5. 按输入顺序输出，不要重排
6. 依赖图才能作答的题，hasImage 置 true，并在题干里写"如图"占位，不要描述图的内容`;

/* ---------------- 类型 ---------------- */

export interface AIQuestion {
  type: QType;
  stem: string;
  options?: { k: string; v: string }[];
  answer?: string[];
  blanks?: string[][];
  refAnswer?: string;
  analysis?: string;
  chapter?: string;
  hasImage?: boolean;
  aiFilled?: string[];
}

export type AIPart = { type: 'text'; text: string } | { type: 'image'; dataUrl: string };

/* ---------------- 调用 ---------------- */

export interface AICallResult {
  questions: AIQuestion[];
  usage?: { prompt: number; completion: number; cached: number };
  ms: number;
}

async function postJSON(url: string, headers: Record<string, string>, body: unknown) {
  // 原生环境走 CapacitorHttp：WebView 直连 API 会被 CORS 拦
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url,
      headers: { ...headers, 'Content-Type': 'application/json' },
      data: body,
      connectTimeout: 60000,
      readTimeout: 180000,
    });
    if (res.status < 200 || res.status >= 300) {
      const msg = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      throw new Error(`HTTP ${res.status}: ${msg.slice(0, 200)}`);
    }
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  }
  const r = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/** 把一批「图片/文本」交给模型，返回结构化题目 */
export async function recognizeQuestions(parts: AIPart[]): Promise<AICallResult> {
  const cfg = await getAIConfig();
  if (!cfg) throw new Error('还没有配置 AI（设置 → AI 录入）');

  const content: unknown[] = [];
  for (const p of parts) {
    if (p.type === 'text') content.push({ type: 'text', text: p.text });
    else content.push({ type: 'image_url', image_url: { url: p.dataUrl } });
  }
  content.push({ type: 'text', text: '请按顺序把这些内容整理成题目，只输出 JSON。' });

  const t0 = Date.now();
  const data = await postJSON(
    `${cfg.baseUrl}/v1/chat/completions`,
    { Authorization: `Bearer ${cfg.apiKey}` },
    {
      model: cfg.model,
      messages: [
        { role: 'system', content: RECORD_SYSTEM_PROMPT },
        { role: 'user', content },
      ],
      temperature: 0.2,
      max_tokens: 8000,
    },
  );

  const raw: string = data?.choices?.[0]?.message?.content ?? '';
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`模型没有返回合法 JSON：${raw.slice(0, 160)}`);
  }

  const list = Array.isArray(parsed) ? parsed : ((parsed as { questions?: unknown[] })?.questions ?? []);
  const questions = (list as AIQuestion[]).filter((q) => q && typeof q.stem === 'string' && q.stem.trim());

  const u = data?.usage ?? {};
  return {
    questions,
    usage: {
      prompt: u.prompt_tokens ?? 0,
      completion: u.completion_tokens ?? 0,
      cached: u.prompt_cache_hit_tokens ?? 0,
    },
    ms: Date.now() - t0,
  };
}

/** 把一张图压到长边 1600 以内，返回 dataURL（减少上传耗时） */
export async function fileToDataUrl(file: File, maxSide = 1600): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法处理图片');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  return canvas.toDataURL('image/jpeg', 0.85);
}

/** dataURL → Blob，用于存进 images 表 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(',');
  const mime = /:(.*?);/.exec(head)?.[1] ?? 'image/jpeg';
  const bin = atob(body);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
