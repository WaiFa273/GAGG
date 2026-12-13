/**
 * 把课程素材(xlsx)转成统一 JSONL
 * 用法: node tools/xlsx2jsonl.mjs marxism
 *
 * 输出: content/<course>/questions.jsonl
 * 规范: docs/schema.md
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';

const SRC_ROOT = process.env.GAGG_SRC || 'D:/School/Exams/大二上';
const OUT_ROOT = 'content';

const DIFF = { 易: 1, 中: 2, 难: 3 };

/** 课程配置：加新课程就在这里加一项 */
const COURSES = {
  marxism: {
    prefix: 'mks',
    title: '马克思主义基本原理',
    groupSize: 50,
    sources: [
      { file: '马克思主义基本原理/马克思主义基本原理-单项选择.xlsx', type: 'single' },
      { file: '马克思主义基本原理/马克思主义基本原理-多项选择.xlsx', type: 'multi' },
    ],
  },
};

const COLS = {
  no: '题号',
  stem: '题干',
  answer: '答案',
  difficulty: '难度',
  blocked: '是否屏蔽',
  options: ['A', 'B', 'C', 'D', 'E', 'F'],
};

function clean(v) {
  if (v === undefined || v === null) return '';
  return String(v).replace(/\r\n?/g, '\n').replace(/[ \t\u3000]+$/gm, '').trim();
}

function pick(obj, key) {
  return obj[key] === undefined ? '' : obj[key];
}

function convertRow(row, type, seq, prefix, counters) {
  const stem = clean(pick(row, COLS.stem));
  if (!stem) {
    counters.skipped += 1;
    return null;
  }
  const blocked = clean(pick(row, COLS.blocked));
  if (blocked === '是') {
    counters.skipped += 1;
    return null;
  }

  const options = [];
  for (const k of COLS.options) {
    const v = clean(pick(row, k));
    if (v) options.push({ k, v });
  }
  const rawAns = clean(pick(row, COLS.answer)).replace(/[\s,，、;；]/g, '').toUpperCase();
  if (!rawAns) {
    counters.noAnswer += 1;
    return null;
  }
  const answer = type === 'multi' ? [...rawAns].filter((c) => /[A-F]/.test(c)) : [rawAns];

  const keys = new Set(options.map((o) => o.k));
  for (const a of answer) {
    if (!keys.has(a)) {
      counters.badAnswer += 1;
      console.warn(`  ! 答案 ${rawAns} 不在选项中: ${stem.slice(0, 30)}`);
      return null;
    }
  }
  if (type === 'single' && answer.length !== 1) {
    counters.badAnswer += 1;
    return null;
  }
  if (type === 'multi' && answer.length < 2) {
    // 只有 1 个正确答案的多选题降级为单选
    type = 'single';
  }

  const d = DIFF[clean(pick(row, COLS.difficulty))];
  const q = {
    id: `${prefix}-${String(seq).padStart(4, '0')}`,
    type,
    course: '',
    seq,
    stem,
    options,
    answer,
  };
  if (d) q.difficulty = d;
  return q;
}

function run(courseKey) {
  const cfg = COURSES[courseKey];
  if (!cfg) {
    console.error(`未知课程: ${courseKey}`);
    process.exit(1);
  }
  const outDir = path.join(OUT_ROOT, courseKey);
  fs.mkdirSync(outDir, { recursive: true });

  const counters = { total: 0, skipped: 0, noAnswer: 0, badAnswer: 0, dup: 0 };
  const lines = [];
  const seen = new Set();
  let seq = 0;

  for (const src of cfg.sources) {
    const file = path.join(SRC_ROOT, src.file);
    if (!fs.existsSync(file)) {
      console.error(`缺少源文件: ${file}`);
      process.exit(1);
    }
    const wb = XLSX.readFile(file);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
    const header = rows[0].map((h) => clean(h));
    console.log(`读取 ${path.basename(file)} —— ${rows.length - 1} 行`);

    for (let i = 1; i < rows.length; i++) {
      const raw = rows[i];
      const row = {};
      header.forEach((h, j) => (row[h] = raw[j]));
      counters.total += 1;
      const q = convertRow(row, src.type, seq + 1, cfg.prefix, counters);
      if (!q) continue;
      if (seen.has(q.stem)) {
        counters.dup += 1;
        continue;
      }
      seen.add(q.stem);
      seq += 1;
      q.seq = seq;
      q.id = `${cfg.prefix}-${String(seq).padStart(4, '0')}`;
      q.course = courseKey;
      q.src = `xlsx:${path.basename(file)}#r${i + 1}`;
      lines.push(JSON.stringify(q));
    }
  }

  const outFile = path.join(outDir, 'questions.jsonl');
  fs.writeFileSync(outFile, lines.join('\n') + '\n', 'utf8');

  const today = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    path.join(outDir, 'pack.json'),
    JSON.stringify(
      {
        format: 'gagg/1',
        packId: courseKey,
        title: cfg.title,
        course: courseKey,
        version: today,
        groupSize: cfg.groupSize,
      },
      null,
      2,
    ),
    'utf8',
  );

  console.log(`\n完成 → ${outFile}`);
  console.log(
    `  源行 ${counters.total} · 导出 ${lines.length} · 跳过(空/屏蔽) ${counters.skipped} · 无答案 ${counters.noAnswer} · 答案异常 ${counters.badAnswer} · 重复 ${counters.dup}`,
  );
}

const arg = process.argv[2];
if (!arg) {
  console.log(`用法: node tools/xlsx2jsonl.mjs <${Object.keys(COURSES).join('|')}>`);
  process.exit(1);
}
run(arg);
