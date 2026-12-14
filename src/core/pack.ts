import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import { db } from './db';
import type { Pack, QType, Question } from './types';

/* ---------------- 校验 ---------------- */

const optionSchema = z.object({ k: z.string().regex(/^[A-F]$/), v: z.string().min(1) });

const questionSchema = z.object({
  id: z.string().min(3),
  type: z.enum(['single', 'multi', 'fill', 'judge', 'essay']),
  course: z.string().min(1),
  seq: z.number().int().positive(),
  stem: z.string().min(1),
  chapter: z.string().optional(),
  options: z.array(optionSchema).min(2).max(6).optional(),
  answer: z.array(z.string().min(1)).min(1).optional(),
  blanks: z.array(z.array(z.string().min(1)).min(1)).min(1).optional(),
  refAnswer: z.string().optional(),
  analysis: z.string().optional(),
  difficulty: z.number().int().min(1).max(3).optional(),
  tags: z.array(z.string()).optional(),
  groupId: z.string().optional(),
  src: z.string().optional(),
});

const manifestSchema = z.object({
  format: z.string().default('gagg/1'),
  packId: z.string().min(1),
  title: z.string().min(1),
  course: z.string().min(1),
  version: z.string().default('1'),
  groupSize: z.number().int().positive().default(50),
  count: z.number().int().nonnegative().optional(),
  createdAt: z.string().optional(),
});

export interface ImportIssue {
  level: 'error' | 'warn';
  line?: number;
  id?: string;
  message: string;
}

export interface ImportReport {
  ok: boolean;
  pack?: Pack;
  imported: number;
  issues: ImportIssue[];
}

/* ---------------- 单题业务校验（超出 schema 的部分） ---------------- */

function semanticCheck(q: Question, i: ImportIssue[], line: number, id: string) {
  const push = (message: string, level: 'error' | 'warn' = 'error') =>
    i.push({ level, line, id, message });

  if (q.type === 'single' || q.type === 'multi') {
    const keys = new Set((q.options ?? []).map((o) => o.k));
    if (!q.options || q.options.length < 2) push('缺少选项');
    if (!q.answer || q.answer.length === 0) push('缺少答案');
    else {
      for (const a of q.answer) if (!keys.has(a)) push(`答案 ${a} 不在选项中`);
      if (q.type === 'single' && q.answer.length !== 1) push('单选题答案应只有 1 项');
      if (q.type === 'multi' && q.answer.length < 2) push('多选题答案应至少 2 项');
    }
    if (new Set((q.options ?? []).map((o) => o.k)).size !== (q.options ?? []).length)
      push('选项 key 重复');
  }
  if (q.type === 'judge') {
    if (!q.answer || q.answer.length !== 1 || !['T', 'F'].includes(q.answer[0]))
      push('判断题答案应为 ["T"] 或 ["F"]');
  }
  if (q.type === 'fill' && (!q.blanks || q.blanks.length === 0)) push('填空题缺少 blanks');
  if (q.type === 'essay' && !q.refAnswer) push('大题缺少参考答案 refAnswer');

  // 富文本括号配对
  const dollars = (q.stem.match(/\$/g) ?? []).length;
  if (dollars % 2 !== 0) push('题干中的 $ 未成对', 'warn');
}

/* ---------------- 解包导入 ---------------- */

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

function mimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? 'application/octet-stream';
}

function toBlob(u8: Uint8Array, mime: string): Blob {
  const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
  return new Blob([ab], { type: mime });
}

export async function importPackFromFile(file: File): Promise<ImportReport> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(buf);
  } catch {
    return { ok: false, imported: 0, issues: [{ level: 'error', message: '不是有效的 zip 包（.gagg）' }] };
  }

  const issues: ImportIssue[] = [];
  const manifestRaw = entries['manifest.json'];
  if (!manifestRaw) return { ok: false, imported: 0, issues: [{ level: 'error', message: '缺少 manifest.json' }] };

  let manifest: z.infer<typeof manifestSchema>;
  try {
    manifest = manifestSchema.parse(JSON.parse(strFromU8(manifestRaw)));
  } catch (e) {
    return { ok: false, imported: 0, issues: [{ level: 'error', message: `manifest.json 不合法：${(e as Error).message}` }] };
  }

  const qRaw = entries['questions.jsonl'];
  if (!qRaw) return { ok: false, imported: 0, issues: [{ level: 'error', message: '缺少 questions.jsonl' }] };

  const lines = strFromU8(qRaw).split('\n').filter((l) => l.trim() !== '');
  const parsed: Question[] = [];
  const seen = new Set<string>();

  lines.forEach((line, idx) => {
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      issues.push({ level: 'error', line: idx + 1, message: 'JSON 解析失败' });
      return;
    }
    const r = questionSchema.safeParse(obj);
    if (!r.success) {
      const first = r.error.issues[0];
      issues.push({
        level: 'error',
        line: idx + 1,
        message: `字段不合法 ${first.path.join('.')}: ${first.message}`,
      });
      return;
    }
    const q = r.data as Question;
    if (seen.has(q.id)) {
      issues.push({ level: 'error', line: idx + 1, id: q.id, message: '题目 id 重复' });
      return;
    }
    seen.add(q.id);
    semanticCheck(q, issues, idx + 1, q.id);
    parsed.push({ ...q, packId: manifest.course });
  });

  // 可选：包内自带分组定义（groups.json），没有就按 groupSize 自动切
  let groupDefs: { groupNo: number; questionIds: string[]; title?: string }[] | null = null;
  const groupsRaw = entries['groups.json'];
  if (groupsRaw) {
    try {
      const arr = JSON.parse(strFromU8(groupsRaw));
      if (Array.isArray(arr)) groupDefs = arr;
      else issues.push({ level: 'warn', message: 'groups.json 不是数组，已忽略' });
    } catch {
      issues.push({ level: 'warn', message: 'groups.json 解析失败，将按每组题数自动分组' });
    }
  }

  // 图片引用完整性
  for (const q of parsed) {
    const refs = [...q.stem.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
    for (const r of refs) {
      if (!entries[r]) issues.push({ level: 'error', id: q.id, message: `图片缺失 ${r}` });
    }
  }

  // 分组定义与题目对齐：剔除不存在的题号、重复组号、空组
  if (groupDefs) {
    const valid = new Set(parsed.map((q) => q.id));
    const seenNo = new Set<number>();
    groupDefs = groupDefs.filter((g, i) => {
      if (typeof g?.groupNo !== 'number' || seenNo.has(g.groupNo)) {
        issues.push({ level: 'warn', message: `groups.json 第 ${i + 1} 项组号非法或重复，已忽略` });
        return false;
      }
      seenNo.add(g.groupNo);
      const ids = (Array.isArray(g.questionIds) ? g.questionIds : []).filter((id) => valid.has(id));
      if (!ids.length) {
        issues.push({ level: 'warn', message: `第 ${g.groupNo} 组没有有效题目，已忽略` });
        return false;
      }
      g.questionIds = ids;
      return true;
    });
    if (!groupDefs.length) groupDefs = null;
  }

  const errors = issues.filter((i) => i.level === 'error');
  if (errors.length > 0) {
    return { ok: false, imported: 0, issues };
  }

  const packId = manifest.packId;
  const pack: Pack = {
    id: packId,
    title: manifest.title,
    course: manifest.course,
    version: manifest.version,
    groupSize: manifest.groupSize,
    count: parsed.length,
    importedAt: Date.now(),
  };

  await db.transaction('rw', [db.packs, db.questions, db.images, db.groups], async () => {
    // 覆盖式导入：先清旧题与图片，保留 stats（qid 不变则答题记录延续）
    await db.questions.where('packId').equals(packId).delete();
    await db.images.where('packId').equals(packId).delete();
    // 分组由题目派生，一并清掉，下次访问按新的 groupSize 重建
    await db.groups.where('packId').equals(packId).delete();
    if (groupDefs) {
      await db.groups.bulkAdd(
        groupDefs.map((g) => ({
          packId,
          groupNo: g.groupNo,
          questionIds: g.questionIds,
          ...(g.title ? { title: g.title } : {}),
          createdAt: Date.now(),
        })),
      );
    }
    await db.questions.bulkPut(parsed.map((q) => ({ ...q, packId })));
    const imgs = Object.keys(entries)
      .filter((k) => k.startsWith('img/'))
      .map((k) => ({
        key: `${packId}:${k}`,
        packId,
        blob: toBlob(entries[k], mimeOf(k)),
      }));
    if (imgs.length) await db.images.bulkPut(imgs);
    await db.packs.put(pack);
  });

  return { ok: true, pack, imported: parsed.length, issues };
}

export async function removePack(packId: string) {
  await db.transaction(
    'rw',
    [db.packs, db.questions, db.images, db.stats, db.sessions, db.groups],
    async () => {
      await db.questions.where('packId').equals(packId).delete();
      await db.images.where('packId').equals(packId).delete();
      await db.stats.where('packId').equals(packId).delete();
      await db.sessions.where('packId').equals(packId).delete();
      await db.groups.where('packId').equals(packId).delete();
      await db.packs.delete(packId);
    },
  );
}

export function qtypeOf(v: string): QType {
  return v as QType;
}
