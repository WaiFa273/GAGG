#!/usr/bin/env node
/**
 * 题库录入工具：AI 只提供语义内容，编号/校验/落盘/去重全部由这里负责。
 *
 * CLI:
 *   node tools/gagg-tool.mjs add --course probability --file q1.json
 *   node tools/gagg-tool.mjs add --course probability --json '{"type":"single",...}'
 *   node tools/gagg-tool.mjs list --course probability
 *   node tools/gagg-tool.mjs undo --course probability
 *   node tools/gagg-tool.mjs finalize --course probability
 *
 * 模块:
 *   import { addQuestion, finalize, list } from './tools/gagg-tool.mjs'
 *
 * 返回值恒为 { ok, ... }，失败时带 code/detail/hint，方便调用方立刻修正重试。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONTENT = 'content';
const COURSES_PATH = path.join(CONTENT, 'courses.json');

const DIFF_MAP = { 易: 1, 简单: 1, 基础: 1, 中: 2, 中等: 2, 一般: 2, 难: 3, 困难: 3, 较难: 3 };
const TYPES = ['single', 'multi', 'fill', 'judge', 'essay'];

/* ---------------- 工具函数 ---------------- */

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function courses() {
  return readJson(COURSES_PATH, {});
}

function courseDir(course) {
  return path.join(CONTENT, course);
}

function statePath(course) {
  return path.join(courseDir(course), '.state.json');
}

function inboxPath(course) {
  return path.join(courseDir(course), 'inbox.jsonl');
}

function readState(course) {
  return readJson(statePath(course), { seq: 0, stemHashes: {} });
}

function writeState(course, st) {
  fs.writeFileSync(statePath(course), JSON.stringify(st, null, 2), 'utf8');
}

function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** 题干归一化，用于查重 */
function stemKey(stem) {
  return String(stem)
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]]/g, '')
    .replace(/\$|\\left|\\right|\\,|\\;|\\quad/g, '')
    .slice(0, 80);
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function normalize(raw) {
  const q = { ...raw };
  q.type = String(q.type ?? 'single').trim().toLowerCase();

  // 选项：支持 {A:"...",B:"..."} 或 [{k,v}] 或 ["...","..."]
  if (q.options) {
    if (!Array.isArray(q.options)) {
      q.options = Object.entries(q.options).map(([k, v]) => ({ k: String(k).toUpperCase(), v: String(v) }));
    } else if (q.options.every((o) => typeof o === 'string')) {
      q.options = q.options.map((v, i) => ({ k: String.fromCharCode(65 + i), v }));
    } else {
      q.options = q.options.map((o) => ({
        k: String(o.k ?? '').toUpperCase().trim(),
        v: String(o.v ?? o.text ?? ''),
      }));
    }
  }

  // 答案：字符串 / "ACD" / "A,C" / ["A","C"]
  const ansRaw = q.answer;
  if (typeof ansRaw === 'string') {
    const s = ansRaw.replace(/[\s,，、;；]/g, '').toUpperCase();
    q.answer = q.type === 'multi' ? [...s].filter((c) => /[A-F]/.test(c)) : [s];
  } else if (Array.isArray(ansRaw)) {
    q.answer = ansRaw.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  }

  // 难度：易/中/难
  if (typeof q.difficulty === 'string') {
    const v = DIFF_MAP[q.difficulty.trim()];
    if (v) q.difficulty = v;
    else delete q.difficulty;
  }

  // 填空：字符串 / 数组
  if (q.type === 'fill' && q.blanks) {
    const splitAlts = (s) =>
      String(s)
        .split(/[/|｜]/)
        .map((x) => x.trim())
        .filter(Boolean);
    if (typeof q.blanks === 'string') {
      q.blanks = q.blanks.split(/[;；]/).map(splitAlts);
    } else if (Array.isArray(q.blanks)) {
      q.blanks = q.blanks.map((b) => (Array.isArray(b) ? b.map((x) => String(x).trim()) : splitAlts(b)));
    }
  }

  // 清掉空字段，避免写进 JSON 里占地方
  for (const k of ['analysis', 'chapter', 'groupId', 'src', 'sourceRef', 'refAnswer']) {
    if (q[k] !== undefined && (q[k] === null || String(q[k]).trim() === '')) delete q[k];
  }
  return q;
}

function check(q) {
  const E = [];
  const push = (code, detail, hint) => E.push({ code, detail, hint });

  if (!TYPES.includes(q.type)) push('BAD_TYPE', `未知题型 ${q.type}`, `只能是 ${TYPES.join(' / ')}`);
  if (!String(q.stem ?? '').trim()) push('NO_STEM', '题干为空');

  const dollar = (String(q.stem ?? '') + (q.analysis ?? '')).match(/\$/g);
  if (dollar && dollar.length % 2 !== 0) push('ODD_DOLLAR', '题干或解析里的 $ 数量是奇数', '行内公式要成对包裹');

  if (q.type === 'single' || q.type === 'multi') {
    const opts = q.options ?? [];
    if (opts.length < 2) push('TOO_FEW_OPTIONS', `只有 ${opts.length} 个选项`);
    const keys = opts.map((o) => o.k);
    if (new Set(keys).size !== keys.length) push('DUP_OPTION_KEY', '选项序号重复');
    if (opts.some((o) => !String(o.v).trim())) push('EMPTY_OPTION', '有空选项');
    const ans = q.answer ?? [];
    if (!ans.length) push('NO_ANSWER', '缺少答案');
    for (const a of ans) {
      if (!keys.includes(a)) {
        push('ANSWER_NOT_IN_OPTIONS', `答案 ${a} 不在选项 ${keys.join('')} 中`, '确认是否误取了「我的答案」而不是「正确答案」');
      }
    }
    if (q.type === 'single' && ans.length !== 1) push('SINGLE_NEEDS_ONE', '单选答案应为 1 项');
    if (q.type === 'multi' && ans.length < 2) push('MULTI_NEEDS_TWO', '多选答案应 ≥ 2 项，若只有 1 个正确答案请改用 single');
  }

  if (q.type === 'judge') {
    const a = q.answer ?? [];
    if (a.length !== 1 || !['T', 'F'].includes(a[0])) push('BAD_JUDGE', '判断题答案应为 ["T"] 或 ["F"]');
  }

  if (q.type === 'fill') {
    const b = q.blanks ?? [];
    if (!b.length) push('NO_BLANKS', '缺少 blanks');
    else if (b.some((x) => !Array.isArray(x) || !x.length)) push('EMPTY_BLANK', 'blanks 存在空项');
  }

  if (q.type === 'essay' && !String(q.refAnswer ?? '').trim()) push('NO_REF_ANSWER', '大题缺少参考答案');

  return E;
}

/* ---------------- 对外接口 ---------------- */

export function addQuestion(course, raw) {
  const meta = courses()[course];
  if (!meta) {
    return { ok: false, code: 'UNKNOWN_COURSE', detail: `courses.json 里没有 ${course}`, hint: '先加课程配置' };
  }

  const dir = courseDir(course);
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });

  const q = normalize(raw);
  const errs = check(q);
  if (errs.length) return { ok: false, ...errs[0], all: errs };

  // 查重：inbox + 已入库
  const key = hash(stemKey(q.stem));
  const st = readState(course);
  const dupSource = [...readJsonl(inboxPath(course)), ...readJsonl(path.join(dir, 'questions.jsonl'))];
  const dup = dupSource.find((x) => hash(stemKey(x.stem)) === key);
  if (dup) {
    return {
      ok: false,
      code: 'DUPLICATE',
      detail: `与已有题目重复：${dup.id}`,
      hint: '如果确实是新题，改写题干后重试；否则跳过',
      existingId: dup.id,
    };
  }

  // 图片：先确认文件都在，避免编号已经 +1 才发现文件缺失
  const imgPaths = Array.isArray(raw.imagePaths)
    ? raw.imagePaths
    : raw.imagePath
      ? [raw.imagePath]
      : [];
  for (const p of imgPaths) {
    if (!fs.existsSync(String(p))) {
      return { ok: false, code: 'IMAGE_NOT_FOUND', detail: `找不到图片 ${p}`, hint: '检查路径，或把图放到素材目录' };
    }
  }

  st.seq += 1;
  const id = `${meta.prefix}-${String(st.seq).padStart(4, '0')}`;

  // 复制图片并按 id 命名，再回填到题干
  const refs = [];
  imgPaths.forEach((srcPath, idx) => {
    const ext = (path.extname(String(srcPath)) || '.png').toLowerCase();
    const name = `${id}-${idx + 1}${ext}`;
    fs.copyFileSync(String(srcPath), path.join(dir, 'img', name));
    refs.push(`![配图${idx + 1}](img/${name})`);
  });

  let stem = String(q.stem);
  if (refs.length) {
    refs.forEach((ref, idx) => {
      stem = stem.replace(`{{img:${idx}}}`, ref);
    });
    if (stem.includes('{{img}}')) stem = stem.replace('{{img}}', refs[0]);
    stem = stem.replace(/\{\{img(:\d+)?\}\}/g, '');
    // 没有占位符的，追加到题干末尾
    if (!/\{\{img/.test(String(q.stem))) {
      stem = `${stem.trimEnd()}\n\n${refs.join('\n\n')}`;
    }
  }

  const out = {
    id,
    type: q.type,
    course,
    seq: st.seq,
    stem,
    ...(q.options ? { options: q.options } : {}),
    ...(q.answer ? { answer: q.answer } : {}),
    ...(q.blanks ? { blanks: q.blanks } : {}),
    ...(q.refAnswer ? { refAnswer: q.refAnswer } : {}),
    ...(q.analysis ? { analysis: q.analysis } : {}),
    ...(q.chapter ? { chapter: q.chapter } : {}),
    ...(q.difficulty ? { difficulty: q.difficulty } : {}),
    ...(q.groupId ? { groupId: q.groupId } : {}),
    ...(q.answerSource ? { answerSource: q.answerSource } : {}),
    ...(q.sourceRef ? { src: q.sourceRef } : {}),
    ...(refs.length ? { imageRefs: refs.map((r) => r.match(/\((.*)\)/)?.[1]).filter(Boolean) } : {}),
  };

  fs.appendFileSync(inboxPath(course), JSON.stringify(out) + '\n', 'utf8');
  st.stemHashes[key] = id;
  writeState(course, st);

  return {
    ok: true,
    id,
    seq: out.seq,
    qtype: out.type,
    stem: String(out.stem).slice(0, 40),
    ...(refs.length ? { images: out.imageRefs } : {}),
  };
}

export function addMany(course, list) {
  if (!Array.isArray(list)) {
    return { ok: false, code: 'NOT_ARRAY', detail: '批量录入需要 JSON 数组', hint: '把多道题放进 [... ]' };
  }
  if (list.length === 0) return { ok: true, total: 0, added: 0, failed: 0, failures: [] };

  const failures = [];
  const okIds = [];
  for (let i = 0; i < list.length; i++) {
    const r = addQuestion(course, list[i]);
    if (r.ok) okIds.push({ index: i, id: r.id, seq: r.seq });
    else failures.push({ index: i, ...r });
  }

  return {
    ok: failures.length === 0,
    total: list.length,
    added: okIds.length,
    failed: failures.length,
    ids: okIds.map((x) => x.id),
    failures,
    hint: failures.length
      ? '其余已入库；按 failures 里的 index 修正这几条后，单独再发一次即可，不要重发整批'
      : undefined,
  };
}

/**
 * 扫描素材目录，标出哪些图片已经录过（依据题目的 src 字段），
 * 并给出下一批建议处理的文件。用于目录驱动的批量录入与断点续做。
 */
export function scan(course, dir, batchSize = 5) {
  if (!courses()[course]) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  if (!fs.existsSync(dir)) {
    return { ok: false, code: 'DIR_NOT_FOUND', detail: `找不到目录 ${dir}`, hint: '先建目录再放截图' };
  }

  const exts = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
  const files = fs
    .readdirSync(dir)
    .filter((f) => exts.has(path.extname(f).toLowerCase()))
    .sort();

  const used = new Map();
  const record = (q) => {
    if (!q || !q.src) return;
    const base = path.basename(String(q.src));
    used.set(base, (used.get(base) || 0) + 1);
  };
  readJsonl(inboxPath(course)).forEach(record);
  readJsonl(path.join(courseDir(course), 'questions.jsonl')).forEach(record);

  const items = files.map((f) => ({ name: f, processed: used.has(f), questions: used.get(f) || 0 }));
  const remaining = items.filter((x) => !x.processed);

  return {
    ok: true,
    dir,
    total: files.length,
    done: items.length - remaining.length,
    remaining: remaining.length,
    nextBatch: remaining
      .slice(0, batchSize)
      .map((x) => path.join(dir, x.name).replace(/\\/g, '/')),
    hint: remaining.length
      ? `还有 ${remaining.length} 张没处理，先把 nextBatch 这几张识别并 add-many`
      : '全部处理完了，可以 finalize',
    items,
  };
}

/** 新建课程（写进 courses.json）。已存在则返回当前配置，不覆盖。 */
export function addCourse(key, meta = {}) {
  if (!/^[a-z][a-z0-9-]{1,20}$/.test(String(key ?? ''))) {
    return { ok: false, code: 'BAD_KEY', detail: key, hint: 'key 用小写字母开头，只含小写字母/数字/连字符' };
  }
  const all = courses();
  if (all[key]) {
    return { ok: false, code: 'EXISTS', detail: `课程 ${key} 已存在`, current: all[key], hint: '直接用这个 key 继续录题即可' };
  }
  const prefix = String(meta.prefix || key.slice(0, 3)).toLowerCase();
  if (!/^[a-z]{2,4}$/.test(prefix)) {
    return { ok: false, code: 'BAD_PREFIX', detail: prefix, hint: 'prefix 用 2-4 个小写字母，会作为题号前缀' };
  }
  const used = Object.values(all).some((c) => c.prefix === prefix);
  if (used) return { ok: false, code: 'PREFIX_TAKEN', detail: prefix, hint: '换一个 prefix，避免题号撞车' };

  all[key] = {
    prefix,
    title: String(meta.title || key),
    groupSize: Number(meta.groupSize ?? meta['group-size'] ?? 50) || 50,
  };
  fs.writeFileSync(COURSES_PATH, JSON.stringify(all, null, 2), 'utf8');
  return { ok: true, key, ...all[key] };
}

/* ---------------- 分组定义（groups.json，可选） ---------------- */

function groupsPath(course) {
  return path.join(courseDir(course), 'groups.json');
}

/** 按尺寸生成分组定义（会覆盖已有定义） */
export function groupGen(course, size) {
  if (!courses()[course]) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  const qs = readJsonl(path.join(courseDir(course), 'questions.jsonl')).sort((a, b) => a.seq - b.seq);
  if (!qs.length) return { ok: false, code: 'NO_QUESTIONS', detail: '还没有题目，先录题' };

  const s = Math.max(1, Math.floor(size) || 10);
  const groups = [];
  for (let i = 0, no = 1; i < qs.length; i += s, no++) {
    groups.push({ groupNo: no, questionIds: qs.slice(i, i + s).map((q) => q.id) });
  }
  fs.writeFileSync(groupsPath(course), JSON.stringify(groups, null, 2), 'utf8');
  return { ok: true, course, groups: groups.length, size: s, hint: 'finalize 时会把分组打进 .gagg' };
}

export function groupList(course) {
  if (!courses()[course]) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  const gs = readJson(groupsPath(course), null);
  const total = readJsonl(path.join(courseDir(course), 'questions.jsonl')).length;
  if (!gs) {
    return { ok: true, course, groups: [], total, hint: '还没有分组定义，用 group-gen --size 10 生成' };
  }
  const inGroups = new Set(gs.flatMap((g) => g.questionIds));
  return {
    ok: true,
    course,
    total,
    groups: gs.map((g) => ({ groupNo: g.groupNo, count: g.questionIds.length, title: g.title })),
    ungrouped: total - inGroups.size,
  };
}

/** 把题目从一组移到另一组（目标组不存在则新建） */
export function groupMove(course, fromNo, toNo, ids) {
  if (!courses()[course]) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  const gs = readJson(groupsPath(course), null);
  if (!gs) return { ok: false, code: 'NO_GROUPS', hint: '先跑 group-gen 生成分组' };

  const from = gs.find((g) => g.groupNo === fromNo);
  if (!from) return { ok: false, code: 'NO_SUCH_GROUP', detail: `第 ${fromNo} 组不存在` };

  let to = gs.find((g) => g.groupNo === toNo);
  if (!to) {
    to = { groupNo: toNo, questionIds: [] };
    gs.push(to);
  }

  const moved = [];
  from.questionIds = from.questionIds.filter((id) => {
    if (ids.includes(id)) {
      moved.push(id);
      return false;
    }
    return true;
  });
  to.questionIds.push(...moved);

  // 移动后按题目 seq 重排，避免被移进来的题落在组尾
  const seqOf = new Map(
    readJsonl(path.join(courseDir(course), 'questions.jsonl')).map((q) => [q.id, q.seq ?? 0]),
  );
  to.questionIds.sort((a, b) => (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0));

  gs.sort((a, b) => a.groupNo - b.groupNo);
  fs.writeFileSync(groupsPath(course), JSON.stringify(gs, null, 2), 'utf8');
  return { ok: true, moved: moved.length, from: fromNo, to: toNo };
}

/** 直接写入分组定义 */
export function groupSet(course, groups) {
  if (!courses()[course]) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  if (!Array.isArray(groups) || !groups.length) {
    return { ok: false, code: 'BAD_GROUPS', detail: '需要一个非空数组' };
  }
  const valid = new Set(readJsonl(path.join(courseDir(course), 'questions.jsonl')).map((q) => q.id));
  const cleaned = [];
  for (const g of groups) {
    const ids = (g.questionIds ?? []).filter((id) => valid.has(id));
    if (!ids.length) continue;
    cleaned.push({ groupNo: Number(g.groupNo), questionIds: ids, ...(g.title ? { title: g.title } : {}) });
  }
  if (!cleaned.length) return { ok: false, code: 'NO_VALID_GROUP', detail: '没有任何有效题目' };
  fs.writeFileSync(groupsPath(course), JSON.stringify(cleaned, null, 2), 'utf8');
  return { ok: true, groups: cleaned.length, questions: cleaned.reduce((n, g) => n + g.questionIds.length, 0) };
}

export function list(course) {
  const meta = courses()[course];
  if (!meta) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  const inbox = readJsonl(inboxPath(course));
  const done = readJsonl(path.join(courseDir(course), 'questions.jsonl'));
  return {
    ok: true,
    course,
    title: meta.title,
    pending: inbox.length,
    committed: done.length,
    items: inbox.map((q) => ({ id: q.id, type: q.type, stem: String(q.stem).slice(0, 30) })),
  };
}

export function undo(course) {
  const p = inboxPath(course);
  const inbox = readJsonl(p);
  if (!inbox.length) return { ok: false, code: 'EMPTY', detail: '没有待提交的题' };
  const removed = inbox.pop();
  fs.writeFileSync(p, inbox.map((q) => JSON.stringify(q)).join('\n') + (inbox.length ? '\n' : ''), 'utf8');
  const st = readState(course);
  st.seq = Math.max(0, st.seq - 1);
  writeState(course, st);
  return { ok: true, removed: removed.id };
}

export function finalize(course) {
  const meta = courses()[course];
  if (!meta) return { ok: false, code: 'UNKNOWN_COURSE', detail: course };
  const dir = courseDir(course);
  const inbox = readJsonl(inboxPath(course));
  const existing = readJsonl(path.join(dir, 'questions.jsonl'));

  const merged = new Map();
  for (const q of existing) merged.set(q.id, q);
  for (const q of inbox) merged.set(q.id, q);

  const all = [...merged.values()].sort((a, b) => a.seq - b.seq);
  fs.writeFileSync(path.join(dir, 'questions.jsonl'), all.map((q) => JSON.stringify(q)).join('\n') + '\n', 'utf8');

  const today = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    path.join(dir, 'pack.json'),
    JSON.stringify(
      { format: 'gagg/1', packId: course, title: meta.title, course, version: today, groupSize: meta.groupSize ?? 50 },
      null,
      2,
    ),
    'utf8',
  );

  // 校验
  const v = spawnSync('node', ['tools/validate.mjs', path.join(dir, 'questions.jsonl')], { encoding: 'utf8' });
  const validateOk = v.status === 0;

  // 打包
  let packaged = false;
  if (validateOk) {
    const b = spawnSync('node', ['tools/build-pack.mjs', course], { encoding: 'utf8' });
    packaged = b.status === 0;
  }

  if (validateOk && packaged) {
    fs.writeFileSync(inboxPath(course), '', 'utf8');
  }

  return {
    ok: validateOk && packaged,
    course,
    total: all.length,
    merged: inbox.length,
    validateOk,
    packaged,
    report: (v.stdout ?? '').trim().split('\n').slice(-6).join('\n'),
  };
}

/* ---------------- CLI ---------------- */

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const isCli = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('tools/gagg-tool.mjs');

if (isCli) {
  const [cmd, ...rest] = process.argv.slice(2);
  const argOf = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const has = (flag) => rest.includes(flag);
  const course = argOf('--course');

  const print = (o) => console.log(JSON.stringify(o, null, 2));

  if (cmd === 'add') {
    let raw = null;
    if (has('--stdin')) {
      try {
        raw = JSON.parse(await readStdin());
      } catch (e) {
        print({ ok: false, code: 'BAD_JSON', detail: String(e.message), hint: '标准输入不是合法 JSON' });
        process.exit(1);
      }
    } else {
      const fileArg = argOf('--file');
      const jsonArg = argOf('--json');
      raw = fileArg ? readJson(fileArg, null) : jsonArg ? JSON.parse(jsonArg) : null;
    }
    if (!raw || !course) {
      print({ ok: false, detail: '用法: add --course <key> --stdin | --file <q.json> | --json <...>' });
      process.exit(1);
    }
    const r = addQuestion(course, raw);
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'add-many') {
    let raw = null;
    if (has('--stdin')) {
      try {
        raw = JSON.parse(await readStdin());
      } catch (e) {
        print({ ok: false, code: 'BAD_JSON', detail: String(e.message), hint: '标准输入不是合法 JSON 数组' });
        process.exit(1);
      }
    } else {
      const fileArg = argOf('--file');
      raw = fileArg ? readJson(fileArg, null) : null;
    }
    if (!raw || !course) {
      print({ ok: false, detail: '用法: add-many --course <key> --stdin | --file <list.json>' });
      process.exit(1);
    }
    const r = addMany(course, raw);
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'course-add') {
    const key = argOf('--key') || course;
    if (!key) {
      print({ ok: false, detail: '用法: course-add --key <key> --prefix <pfx> --title <标题> --group-size <n>' });
      process.exit(1);
    }
    const r = addCourse(key, {
      prefix: argOf('--prefix'),
      title: argOf('--title'),
      groupSize: argOf('--group-size'),
    });
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'group-gen') {
    const size = Number(argOf('--size') || 10);
    if (!course) {
      print({ ok: false, detail: '用法: group-gen --course <key> --size 10' });
      process.exit(1);
    }
    const r = groupGen(course, size);
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'group-list') {
    print(groupList(course));
  } else if (cmd === 'group-move') {
    const from = Number(argOf('--from'));
    const to = Number(argOf('--to'));
    const ids = String(argOf('--ids') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!course || !from || !to || !ids.length) {
      print({ ok: false, detail: '用法: group-move --course <key> --from 1 --to 2 --ids id1,id2' });
      process.exit(1);
    }
    const r = groupMove(course, from, to, ids);
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'group-set') {
    const fileArg = argOf('--file');
    const raw = fileArg ? readJson(fileArg, null) : null;
    if (!course || !raw) {
      print({ ok: false, detail: '用法: group-set --course <key> --file groups.json' });
      process.exit(1);
    }
    const r = groupSet(course, raw);
    print(r);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'scan') {
    const dir = argOf('--dir');
    const batch = Number(argOf('--batch') || 5);
    if (!course || !dir) {
      print({ ok: false, detail: '用法: scan --course <key> --dir <素材目录> [--batch 5]' });
      process.exit(1);
    }
    print(scan(course, dir, batch));
  } else if (cmd === 'list') {
    print(list(course));
  } else if (cmd === 'undo') {
    print(undo(course));
  } else if (cmd === 'finalize') {
    print(finalize(course));
  } else {
    console.log(`用法:
  course-add --key <key> --prefix <pfx> --title <标题> [--group-size 20]
  add        --course <key> --stdin | --file <json> | --json <...>
  add-many   --course <key> --stdin | --file <list.json>
  scan       --course <key> --dir <素材目录> [--batch 5]
  group-gen  --course <key> --size 10
  group-list --course <key>
  group-move --course <key> --from 1 --to 2 --ids id1,id2
  group-set  --course <key> --file groups.json
  list       --course <key>
  undo       --course <key>
  finalize   --course <key>`);
  }
}
