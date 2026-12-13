/**
 * 校验 JSONL 题库，规则见 docs/schema.md §7
 * 用法: node tools/validate.mjs content/marxism/questions.jsonl [--img content/marxism]
 */
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
const imgFlag = process.argv.indexOf('--img');
const imgDir = imgFlag > 0 ? process.argv[imgFlag + 1] : path.join(path.dirname(file ?? ''), 'img');

if (!file || !fs.existsSync(file)) {
  console.error('用法: node tools/validate.mjs <questions.jsonl> [--img <图片目录>]');
  process.exit(1);
}

const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
const errors = [];
const warns = [];
const ids = new Set();
const seqs = new Set();
const stems = new Map();
const byType = {};

const err = (line, id, msg) => errors.push({ line, id, msg });
const warn = (line, id, msg) => warns.push({ line, id, msg });

const REQUIRED = ['id', 'type', 'course', 'seq', 'stem'];
const TYPES = ['single', 'multi', 'fill', 'judge', 'essay'];

lines.forEach((raw, i) => {
  const line = i + 1;
  let q;
  try {
    q = JSON.parse(raw);
  } catch (e) {
    err(line, '', `JSON 解析失败: ${e.message}`);
    return;
  }
  for (const k of REQUIRED) if (!q[k]) err(line, q.id, `缺少必填字段 ${k}`);
  if (!TYPES.includes(q.type)) err(line, q.id, `未知题型 ${q.type}`);
  if (!/^[a-z]+-\d{4,5}$/.test(q.id ?? '')) warn(line, q.id, 'id 格式建议 <前缀>-<4位序号>');
  if (q.id) {
    if (ids.has(q.id)) err(line, q.id, 'id 重复');
    ids.add(q.id);
  }
  if (q.seq !== undefined) {
    if (seqs.has(q.seq)) err(line, q.id, `seq 重复: ${q.seq}`);
    seqs.add(q.seq);
  }
  byType[q.type] = (byType[q.type] ?? 0) + 1;

  // 题型字段
  if (q.type === 'single' || q.type === 'multi') {
    if (!Array.isArray(q.options) || q.options.length < 2) err(line, q.id, '选项少于 2 个');
    else {
      const ks = q.options.map((o) => o.k);
      if (new Set(ks).size !== ks.length) err(line, q.id, '选项 key 重复');
      if (q.options.some((o) => !o.v || !String(o.v).trim())) err(line, q.id, '存在空选项');
      if (!Array.isArray(q.answer) || !q.answer.length) err(line, q.id, '缺少答案');
      else {
        for (const a of q.answer) if (!ks.includes(a)) err(line, q.id, `答案 ${a} 不在选项中`);
        if (q.type === 'single' && q.answer.length !== 1) err(line, q.id, '单选答案应为 1 项');
        if (q.type === 'multi' && q.answer.length < 2) err(line, q.id, '多选答案应 ≥ 2 项');
      }
    }
  }
  if (q.type === 'judge') {
    if (!Array.isArray(q.answer) || q.answer.length !== 1 || !['T', 'F'].includes(q.answer[0]))
      err(line, q.id, '判断题答案应为 ["T"] 或 ["F"]');
  }
  if (q.type === 'fill') {
    if (!Array.isArray(q.blanks) || !q.blanks.length) err(line, q.id, '缺少 blanks');
    else if (q.blanks.some((b) => !Array.isArray(b) || !b.length)) err(line, q.id, 'blanks 存在空项');
  }
  if (q.type === 'essay' && !q.refAnswer) err(line, q.id, '大题缺少 refAnswer');

  // 富文本
  const texts = [q.stem, ...(q.options ?? []).map((o) => o.v), q.analysis, q.refAnswer].filter(
    (s) => typeof s === 'string',
  );
  for (const t of texts) {
    const d = (t.match(/\$/g) ?? []).length;
    if (d % 2 !== 0) warn(line, q.id, '$ 未成对');
    if (/\\\(|\\\[/.test(t)) warn(line, q.id, '使用了 \\( \\) / \\[ \\]，应改为 $ $');
  }

  // 图片引用
  for (const t of texts) {
    for (const m of t.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      const rel = m[1];
      if (rel.startsWith('http')) continue;
      if (!fs.existsSync(path.join(imgDir, path.basename(rel)))) {
        // 允许 img/xxx.png 形式
        const alt = path.join(path.dirname(imgDir), rel);
        if (!fs.existsSync(alt)) err(line, q.id, `图片缺失 ${rel}`);
      }
    }
  }

  // 重复题
  const norm = String(q.stem).replace(/\s+/g, '').slice(0, 60);
  if (stems.has(norm)) warn(line, q.id, `题干与第 ${stems.get(norm)} 行重复`);
  else stems.set(norm, line);
});

console.log(`校验 ${file}`);
console.log(`  行数 ${lines.length} · 题型 ` + Object.entries(byType).map(([k, v]) => `${k}:${v}`).join(' '));
if (warns.length) {
  console.log(`\n警告 ${warns.length} 条`);
  warns.slice(0, 20).forEach((w) => console.log(`  [W] 第${w.line}行 ${w.id} ${w.msg}`));
  if (warns.length > 20) console.log(`  … 另有 ${warns.length - 20} 条`);
}
if (errors.length) {
  console.log(`\n错误 ${errors.length} 条`);
  errors.slice(0, 30).forEach((e) => console.log(`  [E] 第${e.line}行 ${e.id} ${e.msg}`));
  if (errors.length > 30) console.log(`  … 另有 ${errors.length - 30} 条`);
  process.exit(1);
}
console.log('\n✓ 通过');
