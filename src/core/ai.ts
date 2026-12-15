import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { getSetting, setSetting } from './db';
import { streamChat } from './stream';
import type { QType } from './types';

/** AI 配置：存在 settings 表里，key 只留在本机 */
export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 是否开启思考模式。默认开启：识图与出题质量更好，输出上限已拉到 384K */
  thinking?: boolean;
  /** 录入时是否让 AI 顺便做题补答案/解析。默认关闭，速度优先 */
  genAnswer?: boolean;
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
    thinking: c.thinking ?? true,
    genAnswer: c.genAnswer ?? false,
  };
}

export async function saveAIConfig(c: AIConfig): Promise<void> {
  await setSetting('aiConfig', {
    baseUrl: c.baseUrl.trim() || DEFAULT_BASE,
    apiKey: c.apiKey.trim(),
    model: c.model.trim() || DEFAULT_MODEL,
    thinking: !!c.thinking,
    genAnswer: !!c.genAnswer,
  });
}

export async function hasAIConfig(): Promise<boolean> {
  return !!(await getAIConfig());
}

/* ---------------- 录题的 system prompt ---------------- */

/** 工具调用版的 system prompt：必须通过工具产出，不要文字回复 */
export function recordSystemPrompt(genAnswer: boolean, groups: string[] = []): string {
  const groupList = groups.length ? groups.map((g) => `- ${g}`).join('\n') : '（题库里还没有分组）';
  const answerRule = genAnswer
    ? '原文没给答案时，你自己算出来并填进 answer/refAnswer/analysis，同时把字段名列进 aiFilled'
    : '只做录入、不做题：原文没给答案就留空（不要自己算、不要猜），不要写 analysis / refAnswer 等解析或解答；不要填 aiFilled';

  return `你是题库录入助手。用户会给你题目图片和/或文本，请把它们整理成结构化题目。

工作方式：你必须通过调用工具来产出结果，不要输出文字回复。
- 每识别出一道题，调用一次 add_question
- 需要补充或修正某道题的字段，用 fill_field（index 从 0 开始）
- 认为某条不是题目或重复，用 delete_question

规则：
1. 【必须完整录完】输入里有多少道题就调用多少次 add_question，一道都不能漏。不管图片里有几道题，都要全部录完才能结束回复，绝不能只录前几道就停下来。全部图片和文字处理完才算完成。
2. 按输入顺序输出，不要重排
3. 题干、选项、数据必须忠实原文；看不清或原文没有的，不要猜
4. 题干里去题号（"1."、"例题2"），但教材出处保留
5. 公式必须用 LaTeX（$...$ 行内，$$...$$ 独立行）；反斜杠只写一层（如 \frac{1}{2}），JSON 字符串里按标准转义一次即可，解析后不能出现双反斜杠
6. 题干依赖图才能作答时 hasImage 置 true，并给出 imageBox（归一化 [x,y,w,h]，0~1，估算图所在区域）
7. ${answerRule}
8. 图片不是题目（封面/目录/笔记）就不要调用任何工具
9. 有多张图片时，每道 add_question 必须带 imageIndex，标明这道题来自第几张图（从 0 开始，按输入顺序）；图片依赖图时 imageBox 也相对这张图
10. 每道题给 group（建议分组名）和 difficulty（难度：1=易 2=中 3=难）。
   - group 必须原样照抄下面已有分组名里的一个（完整名字，不要缩写）；只有完全不合适时，才写一个新的简短分组名。
   - 已有分组：
${groupList}

再次强调：把输入里所有题目全部录完才算结束，不能中途停下。`;
}

/** 录题工具（与 tools/try-tools.mjs 保持一致） */
export const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'add_question',
      description: '添加一道识别出的题目到待确认列表。每识别出一题就调用一次。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['single', 'multi', 'fill', 'judge', 'essay'] },
          stem: { type: 'string', description: '题干纯文本，公式用 LaTeX：行内 $...$，独立行 $$...$$' },
          options: {
            type: 'array',
            description: '仅 single/multi 需要，2-6 项',
            items: {
              type: 'object',
              properties: { k: { type: 'string' }, v: { type: 'string' } },
              required: ['k', 'v'],
            },
          },
          answer: { type: 'array', items: { type: 'string' }, description: 'single/judge 恰好 1 项；multi ≥2 项；judge 用 T/F' },
          blanks: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: '仅 fill，每个空一项' },
          refAnswer: { type: 'string', description: '仅 essay，详细解答' },
          analysis: { type: 'string', description: '解析思路' },
          chapter: { type: 'string', description: '章节名' },
          hasImage: { type: 'boolean', description: '题干依赖原图（图/表/关系图）时为 true' },
          imageBox: {
            type: 'array',
            items: { type: 'number' },
            minItems: 4,
            maxItems: 4,
            description: 'hasImage 时的截图区域，归一化 [x,y,w,h]，0~1',
          },
          imageIndex: { type: 'integer', description: '多张图片时，这道题来自第几张图（从 0 开始，按输入顺序）；只有一张可省略' },
          group: { type: 'string', description: '建议分组名：从已有分组里选一个，或提出一个新的简短分组名' },
          difficulty: { type: 'integer', enum: [1, 2, 3], description: '难度：1=易 2=中 3=难' },
          aiFilled: { type: 'array', items: { type: 'string' }, description: '由你补充或计算的字段名' },
        },
        required: ['type', 'stem'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill_field',
      description: '修改某道待确认题的一个字段（补答案、改题干、改题型、设图片框都用它）',
      parameters: {
        type: 'object',
        properties: {
          index: { type: 'integer', description: '题目序号，从 0 开始' },
          field: {
            type: 'string',
            enum: ['type', 'stem', 'options', 'answer', 'blanks', 'refAnswer', 'analysis', 'chapter', 'hasImage', 'imageBox', 'imageIndex', 'group', 'difficulty'],
          },
          value: {},
        },
        required: ['index', 'field', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_question',
      description: '删除一条误识别或重复的题目',
      parameters: { type: 'object', properties: { index: { type: 'integer' } }, required: ['index'] },
    },
  },
];

/** 把非法 JSON 转义（如 \frac 里的 \f）补成合法，再试一次解析 */
function repairJson(raw: string): Record<string, unknown> | null {
  try {
    const fixed = raw.replace(/(?<!\\)\\([^"\\/bfnrtu])/g, '\\\\$1');
    return JSON.parse(fixed);
  } catch {
    return null;
  }
}

/** 模型偶尔多写一层反斜杠（\\frac），渲染会炸；只修后面跟字母的，不动换行 */
export function fixLatex(s: string): string {
  return s.replace(/\\+(?=[a-zA-Z])/g, '\\');
}

function fixQuestionLatex(q: AIQuestion): AIQuestion {
  const f = (s?: string) => (s ? fixLatex(s) : s);
  return {
    ...q,
    stem: f(q.stem) ?? q.stem,
    analysis: f(q.analysis),
    refAnswer: f(q.refAnswer),
    options: q.options?.map((o) => ({ ...o, v: f(o.v) ?? o.v })),
    answer: q.answer?.map((a) => f(a) ?? a),
  };
}

export interface RecordHandlers {
  onAdd?: (q: AIQuestion) => void;
  onFill?: (index: number, field: string, value: unknown) => void;
  onDelete?: (index: number) => void;
  onText?: (t: string) => void;
  /** 模型的思考过程（reasoning_content），逐段到达 */
  onReason?: (t: string) => void;
}

export interface StreamResult {
  usage?: { prompt: number; completion: number; cached: number };
  ms: number;
  calls: number;
}

/**
 * 流式 + 工具调用：每收到一段 arguments 就尝试解析，完整就立即回调，
 * 列表因此可以一条条长出来，而不是等整包 JSON。
 */
export async function recognizeStream(
  parts: AIPart[],
  h: RecordHandlers,
  streamId?: string,
  groups: string[] = [],
): Promise<StreamResult> {
  const cfg = await getAIConfig();
  if (!cfg) throw new Error('还没有配置 AI（设置 → AI 录入）');

  const content: unknown[] = [];
  for (const p of parts) {
    if (p.type === 'text') content.push({ type: 'text', text: p.text });
    else content.push({ type: 'image_url', image_url: { url: p.dataUrl } });
  }
  content.push({ type: 'text', text: '请处理以上内容。' });

  const t0 = Date.now();
  const pending = new Map<number, { name: string; args: string; applied: boolean }>();
  let usage: StreamResult['usage'];
  let calls = 0;

  function tryApply(idx: number) {
    const c = pending.get(idx);
    if (!c || c.applied || !c.name) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(c.args);
    } catch {
      // 可能还没收完；也可能是模型写了非法转义（如 \frac 单反斜杠）
      const repaired = repairJson(c.args);
      if (!repaired) return;
      parsed = repaired;
    }
    c.applied = true;
    calls += 1;
    try {
      if (c.name === 'add_question') {
        const q = parsed as unknown as AIQuestion;
        if (typeof q.stem === 'string' && q.stem.trim()) h.onAdd?.(fixQuestionLatex(q));
      } else if (c.name === 'fill_field') {
        h.onFill?.(Number(parsed.index) || 0, String(parsed.field), parsed.value);
      } else if (c.name === 'delete_question') {
        h.onDelete?.(Number(parsed.index) || 0);
      }
    } catch {
      /* 单个调用失败不影响其他 */
    }
  }

  await streamChat({
    id: streamId,
    url: `${cfg.baseUrl}/v1/chat/completions`,
    token: cfg.apiKey,
    body: {
      model: cfg.model,
      messages: [
        { role: 'system', content: recordSystemPrompt(cfg.genAnswer ?? false, groups) },
        { role: 'user', content },
      ],
      tools: AI_TOOLS,
      tool_choice: 'auto',
      stream: true,
      temperature: 0.2,
      // 不传 max_tokens 默认只有 4096；直接给到模型上限 384K
      max_tokens: 384000,
      // 思考默认开启，质量更好；关掉时走直出
      thinking: { type: cfg.thinking ? 'enabled' : 'disabled' },
    },
    onPayload: (payload) => {
      if (payload === '[DONE]') return;
      let evt: {
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number };
        choices?: {
          delta?: {
            content?: string;
            reasoning_content?: string;
            tool_calls?: { index?: number; function?: { name?: string; arguments?: string } }[];
          };
        }[];
      };
      try {
        evt = JSON.parse(payload);
      } catch {
        return;
      }
      if (evt.usage) {
        usage = {
          prompt: evt.usage.prompt_tokens ?? 0,
          completion: evt.usage.completion_tokens ?? 0,
          cached: evt.usage.prompt_cache_hit_tokens ?? 0,
        };
      }
      const delta = evt.choices?.[0]?.delta;
      if (!delta) return;
      if (delta.content) h.onText?.(String(delta.content));
      if (delta.reasoning_content) h.onReason?.(String(delta.reasoning_content));
      for (const tc of delta.tool_calls ?? []) {
        if (tc.index == null) continue;
        const idx = Number(tc.index);
        let c = pending.get(idx);
        if (!c) {
          c = { name: '', args: '', applied: false };
          pending.set(idx, c);
        }
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
        tryApply(idx);
      }
    },
  });

  for (const idx of [...pending.keys()]) tryApply(idx);
  return { usage, ms: Date.now() - t0, calls };
}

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
  imageBox?: number[];
  /** 多张图片时，这道题来自第几张图（从 0 开始） */
  imageIndex?: number;
  /** 建议分组名（已有分组名或新分组名） */
  group?: string;
  /** 难度 1=易 2=中 3=难 */
  difficulty?: number;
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
        { role: 'system', content: recordSystemPrompt(cfg.genAnswer ?? false) },
        { role: 'user', content },
      ],
      temperature: 0.2,
      max_tokens: 384000,
      thinking: { type: cfg.thinking ? 'enabled' : 'disabled' },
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

/* ---------------- 单题精修（反馈给 AI，新上下文） ---------------- */

const REFINE_SYSTEM = `你是题库修订助手。用户会对一道题提出修改要求，请调用 fill_field 修改它。
规则：
- index 固定为 0（对应当前这道题）
- 只修改需要改的字段，其余字段不要动
- 可以改 type/stem/options/answer/blanks/refAnswer/analysis/chapter/imageBox
- 表格或图题如果给了新图，按新图重新作答
- 修改完成后不要再输出文字解释`;

export interface RefineHandlers {
  onFill: (field: string, value: unknown) => void;
  onText?: (t: string) => void;
  onReason?: (t: string) => void;
}

/** 对单题发起一次精修：新开上下文，带原题内容 + 用户要求（可附新图） */
export async function refineQuestion(
  q: AIQuestion,
  instruction: string,
  imageDataUrl: string | undefined,
  h: RefineHandlers,
  streamId?: string,
): Promise<void> {
  const cfg = await getAIConfig();
  if (!cfg) throw new Error('还没有配置 AI');

  const content: unknown[] = [];
  if (imageDataUrl) content.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  content.push({
    type: 'text',
    text: `当前题目：\n${JSON.stringify(q)}\n\n用户要求：${instruction || '请检查并修正这道题的错误'}`,
  });

  const pending = new Map<number, { name: string; args: string; applied: boolean }>();

  function tryApply(idx: number) {
    const c = pending.get(idx);
    if (!c || c.applied || !c.name) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(c.args);
    } catch {
      return;
    }
    c.applied = true;
    if (c.name === 'fill_field') {
      let v = parsed.value;
      if (typeof v === 'string') v = fixLatex(v);
      else if (Array.isArray(v)) v = v.map((x) => (typeof x === 'string' ? fixLatex(x) : x));
      h.onFill(String(parsed.field), v);
    }
  }

  await streamChat({
    id: streamId,
    url: `${cfg.baseUrl}/v1/chat/completions`,
    token: cfg.apiKey,
    body: {
      model: cfg.model,
      messages: [
        { role: 'system', content: REFINE_SYSTEM },
        { role: 'user', content },
      ],
      tools: AI_TOOLS,
      tool_choice: 'auto',
      stream: true,
      temperature: 0.2,
      max_tokens: 384000,
      thinking: { type: cfg.thinking ? 'enabled' : 'disabled' },
    },
    onPayload: (payload) => {
      if (payload === '[DONE]') return;
      let evt: { choices?: { delta?: { content?: string; reasoning_content?: string; tool_calls?: { index?: number; function?: { name?: string; arguments?: string } }[] } }[] };
      try {
        evt = JSON.parse(payload);
      } catch {
        return;
      }
      const delta = evt.choices?.[0]?.delta;
      if (!delta) return;
      if (delta.content) h.onText?.(String(delta.content));
      if (delta.reasoning_content) h.onReason?.(String(delta.reasoning_content));
      for (const tc of delta.tool_calls ?? []) {
        if (tc.index == null) continue;
        const idx = Number(tc.index);
        let c = pending.get(idx);
        if (!c) {
          c = { name: '', args: '', applied: false };
          pending.set(idx, c);
        }
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
        tryApply(idx);
      }
    },
  });

  for (const idx of [...pending.keys()]) tryApply(idx);
}
