/**
 * 调试 AI 录题的 prompt（先在命令行把提示词调好，再搬进 App）
 *
 * 用法：
 *   node tools/try-prompt.mjs --models                       # 看账号能用哪些模型
 *   node tools/try-prompt.mjs --image <图> [--image <图>]     # 图片识别
 *   node tools/try-prompt.mjs --text "题目文本"               # 纯文本
 *   node tools/try-prompt.mjs --image a.png --text "补充"    # 混合，按出现顺序
 *
 * 可加 --model <名字> 覆盖默认模型，--json 打印原始响应。
 *
 * key 读取顺序：环境变量 DEEPSEEK_API_KEY → tools/.key
 * 注意：不要把 key 写进代码或提交到仓库。
 */
import fs from 'node:fs';
import path from 'node:path';

/* ---------------- 配置 ---------------- */

const BASE = process.env.DEEPSEEK_BASE || 'https://api.deepseek.com';
const DEFAULT_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

function readKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
  const f = path.join('tools', '.key');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  console.error('缺少 API key：设置环境变量 DEEPSEEK_API_KEY，或写入 tools/.key');
  process.exit(1);
}

const KEY = readKey();

/* ---------------- 参数 ---------------- */

const argv = process.argv.slice(2);
const parts = []; // 按出现顺序记录 {type:'image'|'text', ...}
let model = DEFAULT_MODEL;
let printJson = false;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--models') {
    await listModels();
    process.exit(0);
  } else if (a === '--image') {
    parts.push({ type: 'image', path: argv[++i] });
  } else if (a === '--text') {
    parts.push({ type: 'text', text: argv[++i] });
  } else if (a === '--model') {
    model = argv[++i];
  } else if (a === '--json') {
    printJson = true;
  }
}

if (!parts.length) {
  console.log(`用法：
  node tools/try-prompt.mjs --models
  node tools/try-prompt.mjs --image <图片> [--image <图片>] [--text "文本"]
  node tools/try-prompt.mjs --text "1. 下列说法正确的是（ ）\\nA. ... "`);
  process.exit(1);
}

/* ---------------- system prompt（要稳定的部分，进 App 时放最前） ---------------- */

const SYSTEM = `你是题库录入助手。用户会给你题目图片和/或文本，请把它们整理成结构化题目。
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

/* ---------------- 组装消息 ---------------- */

const userContent = [];
for (const p of parts) {
  if (p.type === 'text') {
    userContent.push({ type: 'text', text: p.text });
    continue;
  }
  if (!fs.existsSync(p.path)) {
    console.error(`图片不存在：${p.path}`);
    process.exit(1);
  }
  const buf = fs.readFileSync(p.path);
  const ext = (path.extname(p.path).slice(1) || 'png').toLowerCase();
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  const kb = (buf.length / 1024).toFixed(0);
  console.log(`  附图 ${p.path} (${kb} KB)`);
  userContent.push({
    type: 'image_url',
    image_url: { url: `data:${mime};base64,${buf.toString('base64')}` },
  });
}
userContent.push({ type: 'text', text: '请按顺序把这些内容整理成题目，只输出 JSON。' });

/* ---------------- 调用 ---------------- */

const t0 = Date.now();
const res = await fetch(`${BASE}/v1/chat/completions`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${KEY}`,
  },
  body: JSON.stringify({
    model,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: userContent },
    ],
    temperature: 0.2,
    max_tokens: 8000,
  }),
});

const text = await res.text();
if (!res.ok) {
  console.error(`请求失败 ${res.status}`);
  console.error(text.slice(0, 600));
  process.exit(1);
}

const data = JSON.parse(text);
const out = data.choices?.[0]?.message?.content ?? '';
const usage = data.usage ?? {};

console.log(`\n模型 ${data.model} · 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(
  `tokens: 输入 ${usage.prompt_tokens ?? '?'}（缓存命中 ${usage.prompt_cache_hit_tokens ?? 0}）· 输出 ${usage.completion_tokens ?? '?'}`,
);

if (printJson) {
  console.log('\n--- 原始响应 ---');
  console.log(text);
}

/* ---------------- 解析并落盘 ---------------- */

let parsed = null;
try {
  const cleaned = out.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  parsed = JSON.parse(cleaned);
} catch {
  console.log('\n⚠ 不是合法 JSON，原文：\n');
  console.log(out.slice(0, 2000));
  process.exit(2);
}

const list = Array.isArray(parsed) ? parsed : (parsed.questions ?? []);
console.log(`\n识别到 ${list.length} 道题\n`);
console.log(JSON.stringify(list, null, 2));

const outDir = path.join('tmp', 'ai');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `result-${Date.now()}.json`);
fs.writeFileSync(outFile, JSON.stringify(list, null, 2), 'utf8');
console.log(`\n已写入 ${outFile}`);

/* ---------------- 列模型 ---------------- */

async function listModels() {
  const r = await fetch(`${BASE}/v1/models`, {
    headers: { Authorization: `Bearer ${KEY}` },
  });
  const t = await r.text();
  if (!r.ok) {
    console.error(`请求失败 ${r.status}: ${t.slice(0, 300)}`);
    process.exit(1);
  }
  const d = JSON.parse(t);
  console.log('可用模型：');
  for (const m of d.data ?? []) {
    console.log(`  ${m.id}`);
  }
}
