import Dexie, { type Table } from 'dexie';
import { DEFAULT_GROUP_SIZE } from './types';
import type { Group, Pack, PackImage, QStat, Question, Session, Setting } from './types';

class GaggDB extends Dexie {
  packs!: Table<Pack, string>;
  questions!: Table<Question, string>;
  stats!: Table<QStat, string>;
  sessions!: Table<Session, number>;
  groups!: Table<Group, number>;
  images!: Table<PackImage, string>;
  settings!: Table<Setting, string>;

  constructor() {
    super('gagg');
    this.version(1).stores({
      packs: 'id, course',
      // [course+seq] 复合索引是分组视图的基础：按 seq 升序切片
      questions: 'id, packId, course, [course+seq], [packId+seq], chapter, type',
      // mastered / lastWrong 用于错题池筛选
      stats: 'qid, packId, mastered, lastSeen, lastWrong',
      sessions: '++id, packId, kind, finishedAt',
      images: 'key, packId',
      settings: 'key',
    });

    // v2：分组从「按 seq 切片的虚拟视图」改为实体表，支持任意组合与手动编辑
    this.version(2)
      .stores({
        groups: '++id, packId, [packId+groupNo]',
        sessions: '++id, packId, kind, finishedAt, groupId',
      })
      .upgrade(async (tx) => {
        const packs = await tx.table('packs').toArray();
        const questions = await tx.table('questions').toArray();
        const groups = tx.table('groups');
        for (const p of packs) {
          const qs = questions
            .filter((q) => q.packId === p.id)
            .sort((a, b) => a.seq - b.seq);
          const size = p.groupSize > 0 ? p.groupSize : DEFAULT_GROUP_SIZE;
          for (let i = 0, no = 1; i < qs.length; i += size, no++) {
            await groups.add({
              packId: p.id,
              groupNo: no,
              questionIds: qs.slice(i, i + size).map((q) => q.id),
              createdAt: Date.now(),
            });
          }
        }
      });
  }
}

export const db = new GaggDB();

/* ---------------- 习题状态读写 ---------------- */

export async function getStat(qid: string): Promise<QStat | undefined> {
  return db.stats.get(qid);
}

export async function ensureStat(qid: string, packId: string): Promise<QStat> {
  const exist = await db.stats.get(qid);
  if (exist) return exist;
  const fresh: QStat = {
    qid,
    packId,
    attempts: 0,
    correct: 0,
    wrongCount: 0,
    streak: 0,
    mastered: 0,
    starred: 0,
  };
  await db.stats.put(fresh);
  return fresh;
}

/** 记录一次作答，返回更新后的状态 */
export async function applyAnswer(
  qid: string,
  packId: string,
  correct: boolean,
  masterStreak: number,
): Promise<QStat> {
  const s = await ensureStat(qid, packId);
  const now = Date.now();
  s.attempts += 1;
  s.lastSeen = now;
  if (correct) {
    s.correct += 1;
    s.streak += 1;
    if (s.streak >= masterStreak) s.mastered = 1;
  } else {
    s.wrongCount += 1;
    s.streak = 0;
    s.mastered = 0;
    s.lastWrong = now;
  }
  await db.stats.put(s);
  return s;
}

export async function toggleStar(qid: string, packId: string): Promise<QStat> {
  const s = await ensureStat(qid, packId);
  s.starred = s.starred ? 0 : 1;
  await db.stats.put(s);
  return s;
}

/* ---------------- 分组（持久化实体） ---------------- */

export interface GroupInfo {
  groupId: number; // groups 表主键
  no: number; // 显示与路由用的组号
  label: string; // 展示名：自定义名 > 章节名 > 第 N 组
  questionIds: string[];
  startSeq: number;
  endSeq: number;
  done: number;
  correct: number;
  finished: boolean;
  sessionId?: number;
  title?: string;
}

/**
 * 分组的展示名。没有自定义名称时用组内题目的章节名，
 * 比「第 3 组」有信息量得多。
 */
export function groupLabel(g: Group, byId: Map<string, Question>): string {
  const custom = g.title?.trim();
  if (custom) return custom;
  const chapters = [...new Set(g.questionIds.map((id) => byId.get(id)?.chapter).filter(Boolean))] as string[];
  if (chapters.length === 1) return chapters[0];
  if (chapters.length > 1) return `${chapters[0]} 等 ${chapters.length} 节`;
  return `第 ${g.groupNo} 组`;
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 分组排序：默认分组永久置底，其余按组号升序 */
export function sortGroups(gs: Group[]): Group[] {
  return [...gs].sort((a, b) => {
    const ad = a.title === DEFAULT_GROUP_TITLE ? 1 : 0;
    const bd = b.title === DEFAULT_GROUP_TITLE ? 1 : 0;
    if (ad !== bd) return ad - bd;
    return a.groupNo - b.groupNo;
  });
}

/**
 * 取该题库的分组；没有就按 groupSize 现切并落库。
 * 无论哪种情况，都保证「默认分组」存在（空的也建）。
 */
export async function ensureGroups(packId: string, groupSize: number): Promise<Group[]> {
  let exist = await db.groups.where('packId').equals(packId).toArray();

  if (!exist.length) {
    const qs = await db.questions.where('packId').equals(packId).toArray();
    qs.sort((a, b) => a.seq - b.seq);
    const size = groupSize > 0 ? groupSize : DEFAULT_GROUP_SIZE;

    const list: Group[] = [];
    for (let i = 0, no = 1; i < qs.length; i += size, no++) {
      list.push({
        packId,
        groupNo: no,
        questionIds: qs.slice(i, i + size).map((q) => q.id),
        createdAt: Date.now(),
      });
    }
    if (list.length) {
      await db.groups.bulkAdd(list);
      exist = await db.groups.where('packId').equals(packId).toArray();
    }
  }

  // 默认分组必须一直存在
  if (!exist.some((g) => g.title === DEFAULT_GROUP_TITLE)) {
    await getOrCreateDefaultGroup(packId);
    exist = await db.groups.where('packId').equals(packId).toArray();
  }

  return sortGroups(exist);
}

export const DEFAULT_GROUP_TITLE = '默认分组';

/** 彻底删掉题库里的一道题：题目、分组引用、答题统计、题数 */
export async function deleteQuestionFromPack(packId: string, id: string): Promise<void> {
  await db.questions.delete(id);
  const gs = await db.groups.where('packId').equals(packId).toArray();
  for (const g of gs) {
    if (g.questionIds.includes(id)) {
      g.questionIds = g.questionIds.filter((x) => x !== id);
      g.updatedAt = Date.now();
      await db.groups.put(g);
    }
  }
  await db.stats.delete(id);
  const p = await db.packs.get(packId);
  if (p) {
    const total = await db.questions.where('packId').equals(packId).count();
    await db.packs.put({ ...p, count: total });
  }
}

/** 取或创建「默认分组」（所有未归类题目的归属地） */
export async function getOrCreateDefaultGroup(packId: string): Promise<Group> {
  const gs = await db.groups.where('packId').equals(packId).toArray();
  const exist = gs.find((g) => g.title === DEFAULT_GROUP_TITLE);
  if (exist) return exist;
  const nextNo = gs.reduce((m, g) => Math.max(m, g.groupNo), 0) + 1;
  const id = await db.groups.add({
    packId,
    groupNo: nextNo,
    questionIds: [],
    title: DEFAULT_GROUP_TITLE,
    createdAt: Date.now(),
  });
  return (await db.groups.get(id))!;
}

/** 把所有不属于任何分组的题收进「默认分组」 */
export async function sweepUngrouped(packId: string): Promise<number> {
  const gs = await db.groups.where('packId').equals(packId).toArray();
  if (!gs.length) return 0;
  const inAny = new Set(gs.flatMap((g) => g.questionIds));
  const all = await db.questions.where('packId').equals(packId).toArray();
  const orphans = all.filter((q) => !inAny.has(q.id)).sort((a, b) => a.seq - b.seq);
  if (!orphans.length) return 0;
  const def = await getOrCreateDefaultGroup(packId);
  def.questionIds.push(...orphans.map((q) => q.id));
  def.updatedAt = Date.now();
  await db.groups.put(def);
  return orphans.length;
}

/**
 * 没有自定义名的分组，用组内章节名把 title 落库，
 * 这样分组名是真实数据（可改、可导出），而不是每次临时算出来。
 * 章节也推不出来的组保持无 title，继续显示「第 N 组」。
 */
export async function ensureGroupTitles(packId: string): Promise<number> {
  const gs = await db.groups.where('packId').equals(packId).toArray();
  const need = gs.filter((g) => !g.title?.trim());
  if (!need.length) return 0;

  const qs = await db.questions.bulkGet(need.flatMap((g) => g.questionIds));
  const byId = new Map(qs.filter((q): q is Question => !!q).map((q) => [q.id, q]));
  let written = 0;
  for (const g of need) {
    const label = groupLabel(g, byId);
    if (label !== `第 ${g.groupNo} 组`) {
      g.title = label;
      g.updatedAt = Date.now();
      await db.groups.put(g);
      written += 1;
    }
  }
  return written;
}

/** 分组视图：读实体分组 + 关联会话，算出每组的完成度 */
export async function buildGroups(
  packId: string,
  groupSize: number,
  opts: { onlyUnseen?: boolean; onlyWrong?: boolean } = {},
): Promise<GroupInfo[]> {
  await ensureGroups(packId, groupSize);
  await sweepUngrouped(packId);
  await ensureGroupTitles(packId);
  const groups = sortGroups(await db.groups.where('packId').equals(packId).toArray());

  const qs = await db.questions.where('packId').equals(packId).toArray();
  const byId = new Map(qs.map((q) => [q.id, q]));

  const sessions = await db.sessions.where('packId').equals(packId).toArray();
  const byGroup = new Map<number, Session>();
  const legacy: Session[] = [];
  for (const s of sessions) {
    if (s.kind !== 'group') continue;
    if (s.groupId !== undefined) byGroup.set(s.groupId, s);
    else legacy.push(s);
  }

  let statMap: Map<string, QStat> | null = null;
  if (opts.onlyUnseen || opts.onlyWrong) {
    const all = await db.stats.where('packId').equals(packId).toArray();
    statMap = new Map(all.map((s) => [s.qid, s]));
  }

  const out: GroupInfo[] = [];
  for (const g of groups) {
    let ids = g.questionIds.filter((id) => byId.has(id));
    if (statMap && opts.onlyUnseen) ids = ids.filter((id) => (statMap!.get(id)?.attempts ?? 0) === 0);
    if (statMap && opts.onlyWrong) {
      ids = ids.filter((id) => {
        const s = statMap!.get(id);
        return !!s && s.wrongCount > 0 && s.mastered === 0;
      });
    }
    // 只看未做 / 只看错题时，空组直接不显示
    if (!ids.length && statMap) continue;

    const seqs = ids.map((id) => byId.get(id)!.seq);
    const sess = (g.id !== undefined ? byGroup.get(g.id) : undefined) ?? legacy.find((s) => sameIds(s.questionIds, ids));

    out.push({
      groupId: g.id!,
      no: g.groupNo,
      label: groupLabel(g, byId),
      title: g.title,
      questionIds: ids,
      startSeq: seqs[0] ?? 0,
      endSeq: seqs[seqs.length - 1] ?? 0,
      done: sess ? sess.answers.length : 0,
      correct: sess ? sess.answers.filter((a) => a.correct).length : 0,
      finished: !!sess?.finishedAt,
      sessionId: sess?.id,
    });
  }
  return out;
}

/** 按新尺寸重新切分（重建所有组；旧会话解除绑定，改按题目 id 匹配） */
export async function regroup(packId: string, groupSize: number): Promise<number> {
  const qs = await db.questions.where('packId').equals(packId).toArray();
  qs.sort((a, b) => a.seq - b.seq);
  const size = Math.max(1, groupSize);

  await db.transaction('rw', [db.groups, db.sessions], async () => {
    await db.groups.where('packId').equals(packId).delete();

    // 分组重建后旧 groupId 已失效，清掉引用；切片一致的会话仍能按 id 列表匹配上
    const sessions = await db.sessions.where('packId').equals(packId).toArray();
    for (const s of sessions) {
      if (s.kind === 'group' && s.groupId !== undefined) {
        delete s.groupId;
        if (s.id !== undefined) await db.sessions.put(s);
      }
    }

    const list: Group[] = [];
    for (let i = 0, no = 1; i < qs.length; i += size, no++) {
      list.push({
        packId,
        groupNo: no,
        questionIds: qs.slice(i, i + size).map((q) => q.id),
        createdAt: Date.now(),
      });
    }
    if (list.length) await db.groups.bulkAdd(list);
  });

  return Math.ceil(qs.length / size);
}

/** 保存单个分组的题目列表 */
export async function updateGroupQuestions(groupId: number, questionIds: string[]): Promise<void> {
  const g = await db.groups.get(groupId);
  if (!g) return;
  g.questionIds = questionIds;
  g.updatedAt = Date.now();
  await db.groups.put(g);
}

export async function createGroup(packId: string, questionIds: string[], title?: string): Promise<number> {
  const all = await db.groups.where('packId').equals(packId).toArray();
  const nextNo = all.reduce((m, g) => Math.max(m, g.groupNo), 0) + 1;
  return db.groups.add({ packId, groupNo: nextNo, questionIds, title, createdAt: Date.now() });
}

/** 把一道题移动到指定分组（null = 移出所有分组）；组内按 seq 排序 */
export async function moveQuestionToGroup(
  packId: string,
  qid: string,
  targetGroupId: number | null,
): Promise<void> {
  const gs = await db.groups.where('packId').equals(packId).toArray();
  for (const g of gs) {
    if (g.questionIds.includes(qid)) {
      g.questionIds = g.questionIds.filter((x) => x !== qid);
      g.updatedAt = Date.now();
      await db.groups.put(g);
    }
  }
  if (targetGroupId === null) return;

  const t = await db.groups.get(targetGroupId);
  if (!t || t.questionIds.includes(qid)) return;
  t.questionIds.push(qid);
  const qs = await db.questions.bulkGet(t.questionIds);
  const seqOf = new Map(qs.filter((q): q is Question => !!q).map((q) => [q.id, q.seq]));
  t.questionIds.sort((a, b) => (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0));
  t.updatedAt = Date.now();
  await db.groups.put(t);
}

/** 查询一道题当前所在的分组 */
export async function groupOfQuestion(packId: string, qid: string): Promise<Group | undefined> {
  const gs = await db.groups.where('packId').equals(packId).toArray();
  return gs.find((g) => g.questionIds.includes(qid));
}

export async function renameGroup(groupId: number, title: string): Promise<void> {
  const g = await db.groups.get(groupId);
  if (!g) return;
  const t = title.trim();
  if (t) g.title = t;
  else delete g.title;
  g.updatedAt = Date.now();
  await db.groups.put(g);
}

export async function deleteGroup(groupId: number): Promise<void> {
  await db.groups.delete(groupId);
}

/** 课程整体进度 */
export async function courseProgress(packId: string) {  const total = await db.questions.where('packId').equals(packId).count();
  const stats = await db.stats.where('packId').equals(packId).toArray();
  const seen = stats.filter((s) => s.attempts > 0).length;
  const wrong = stats.filter((s) => s.wrongCount > 0 && s.mastered === 0).length;
  const mastered = stats.filter((s) => s.mastered === 1).length;
  const attempts = stats.reduce((n, s) => n + s.attempts, 0);
  const correct = stats.reduce((n, s) => n + s.correct, 0);
  return { total, seen, wrong, mastered, accuracy: attempts ? correct / attempts : 0 };
}

/* ---------------- 设置 ---------------- */

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const s = await db.settings.get(key);
  return s ? (s.value as T) : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

/** 全局每组成员数，默认取题库自带值 */
export async function effectiveGroupSize(pack: Pack): Promise<number> {
  const v = await getSetting<number>('groupSize', 0);
  return v && v > 0 ? v : pack.groupSize || DEFAULT_GROUP_SIZE;
}

export async function wipeAll(): Promise<void> {
  await db.transaction(
    'rw',
    [db.packs, db.questions, db.stats, db.sessions, db.images, db.settings],
    async () => {
      await Promise.all([
        db.packs.clear(),
        db.questions.clear(),
        db.stats.clear(),
        db.sessions.clear(),
        db.images.clear(),
        db.settings.clear(),
      ]);
    },
  );
}
