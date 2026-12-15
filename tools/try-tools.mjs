/**
 * 验证「流式 + 工具调用」的协议（先命令行跑通，再搬进 App 的 SSE 插件）
 *
 * 用法：
 *   node tools/try-tools.mjs --image tmp/sample-1.png
 *   node tools/try-tools.mjs --text "1. 掷两枚骰子，求点数和为 7 的概率。A.1/6 B.1/9 C.1/12 D.5/36"
 *
 * 做的事：
 *   1. 流式请求，模型通过 tool_calls 逐条吐出 add_question / fill_field
 *   2. 每收到一段 arguments 就试着 JSON.parse，成功=该调用完整，立即应用
 *   3. 每次应用打印一行，模拟 App 里"列表一条条长出来"
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.DEEPSEEK_BASE || 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

function readKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
  const f = path.join('tools', '.key');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  console.error('缺少 API key');
  process.exit(1);
}
const KEY = readKey();

/* ---------------- 参数 ---------------- */

const argv = process.argv.slice(2);
const parts = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--image') parts.push({ type: 'image', path: argv[++i] });
  else if (argv[i] === '--text') parts.push({ type: 'text', text: argv[++i] });
}

if (!parts.length) {
  console.log('用法: node tools/try-tools.mjs --image <图> [--text "..."]');
  process.exit(1);
}

/* ---------------- 工具定义（这份要原样搬进 App） ---------------- */

const TOOLS = [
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
          field: { type: 'string', enum: ['type', 'stem', 'options', 'answer', 'blanks', 'refAnswer', 'analysis', 'chapter', 'hasImage', 'imageBox'] },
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

/* ---------------- system prompt ---------------- */

const SYSTEM = `你是题库录入助手。用户会给你题目图片和/或文本，请把它们整理成结构化题目。

工作方式：你必须通过调用工具来产出结果，不要输出文字回复。
- 每识别出一道题，调用一次 add_question
- 需要补充或修正某道题的字段，用 fill_field（index 从 0 开始）
- 认为某条不是题目或重复，用 delete_question

规则：
1. 按输入顺序输出，不要重排
2. 题干、选项、数据必须忠实原文；看不清或原文没有的，不要猜
3. 题干里去题号（"1."、"例题2"），但教材出处保留
4. 公式必须用 LaTeX（$...$ 行内，$$...$$ 独立行）
5. 题干依赖图才能作答时 hasImage 置 true，并给出 imageBox（归一化 [x,y,w,h]，0~1，估算图所在区域）
6. 原文没给答案时，你自己算出来并填进 answer/refAnswer/analysis，同时把字段名列进 aiFilled
7. 图片不是题目（封面/目录/笔记）就不要调用任何工具
8. 有多张图片时，每道 add_question 必须带 imageIndex，标明这道题来自第几张图（从 0 开始，按输入顺序）；图片依赖图时 imageBox 也相对这张图`;

/* ---------------- 流式请求 ---------------- */

const userContent = [];
for (const p of parts) {
  if (p.type === 'text') {
    userContent.push({ type: 'text', text: p.text });
    continue;
  }
  const buf = fs.readFileSync(p.path);
  const ext = (path.extname(p.path).slice(1) || 'png').toLowerCase();
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  console.log(`附图 ${p.path} (${(buf.length / 1024).toFixed(0)} KB)`);
  userContent.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } });
}
userContent.push({ type: 'text', text: '请处理以上内容。' });

const t0 = Date.now();
const res = await fetch(`${BASE}/v1/chat/completions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
  body: JSON.stringify({
    model: MODEL,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: userContent },
    ],
    tools: TOOLS,
    tool_choice: 'auto',
    stream: true,
    temperature: 0.2,
    max_tokens: 384000,
    thinking: { type: 'enabled' },
  }),
});

if (!res.ok) {
  console.error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}

/* ---------------- 流式解析 + 实时应用 ---------------- */

const pending = new Map(); // index -> {name, args, applied}
const applied = []; // 应用的调用记录
let usage = null;
let finish = null;
let textOut = '';
const enc = new TextDecoder();

async function* lines(body) {
  const reader = body.getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += enc.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

function tryApply(idx) {
  const c = pending.get(idx);
  if (!c || c.applied || !c.name) return;
  let parsed;
  try {
    parsed = JSON.parse(c.args);
  } catch {
    return; // 参数还没收完
  }
  c.applied = true;
  c.parsed = parsed;
  applied.push(c);
  const brief =
    c.name === 'add_question'
      ? `[${applied.length}] add_question  stem=${String(parsed.stem ?? '').slice(0, 30)}…`
      : c.name === 'fill_field'
        ? `[${applied.length}] fill_field  #${parsed.index}.${parsed.field} = ${JSON.stringify(parsed.value).slice(0, 50)}`
        : `[${applied.length}] delete_question #${parsed.index}`;
  console.log(`  +${((Date.now() - t0) / 1000).toFixed(1)}s  ${brief}`);
}

for await (const line of lines(res.body)) {
  if (!line.startsWith('data:')) continue;
  const payload = line.slice(5).trim();
  if (payload === '[DONE]') break;

  let evt;
  try {
    evt = JSON.parse(payload);
  } catch {
    continue;
  }
  if (evt.usage) usage = evt.usage;
  const ch = evt.choices?.[0];
  if (!ch) continue;
  if (ch.finish_reason) finish = ch.finish_reason;

  const delta = ch.delta ?? {};
  if (delta.content) {
    textOut += delta.content;
    process.stdout.write(delta.content);
  }
  for (const tc of delta.tool_calls ?? []) {
    if (!tc.index && tc.index !== 0) continue;
    let c = pending.get(tc.index);
    if (!c) {
      c = { name: '', args: '', applied: false };
      pending.set(tc.index, c);
    }
    if (tc.function?.name) c.name += tc.function.name;
    if (tc.function?.arguments) c.args += tc.function.arguments;
    tryApply(tc.index);
  }
}

/* ---------------- 收尾 ---------------- */

for (const idx of [...pending.keys()]) tryApply(idx);

console.log('\n');
console.log(`完成 · 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s · finish=${finish}`);
if (usage) {
  console.log(`tokens: 输入 ${usage.prompt_tokens}（缓存 ${usage.prompt_cache_hit_tokens ?? 0}）· 输出 ${usage.completion_tokens}`);
}
const notApplied = [...pending.values()].filter((c) => !c.applied).length;
console.log(`工具调用 ${pending.size} 个，成功应用 ${applied.length} 个${notApplied ? `，失败 ${notApplied} 个` : ''}`);
if (textOut.trim()) console.log(`\n模型额外输出：${textOut.trim().slice(0, 200)}`);

const outDir = path.join('tmp', 'ai');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `tools-${Date.now()}.json`), JSON.stringify(applied.map((a) => ({ tool: a.name, args: a.parsed })), null, 2));
console.log('已写入 tmp/ai/');
