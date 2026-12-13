import Dexie, { type Table } from 'dexie';
import { DEFAULT_GROUP_SIZE } from './types';
import type { Pack, PackImage, QStat, Question, Session, Setting } from './types';

class GaggDB extends Dexie {
  packs!: Table<Pack, string>;
  questions!: Table<Question, string>;
  stats!: Table<QStat, string>;
  sessions!: Table<Session, number>;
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

/* ---------------- 分组视图（核心） ---------------- */

export interface GroupInfo {
  index: number; // 0 基
  no: number; // 1 基，显示用
  questionIds: string[];
  startSeq: number; // 组内首题的 seq，用于显示「第 1-50 题」
  endSeq: number;
  done: number; // 已答数
  correct: number;
  finished: boolean;
  sessionId?: number;
}

/**
 * 分组是视图，不是数据。
 * 取题 → 按 seq 升序 → 每 groupSize 条切一刀。
 */
export async function buildGroups(
  packId: string,
  groupSize: number,
  opts: { onlyUnseen?: boolean; onlyWrong?: boolean } = {},
): Promise<GroupInfo[]> {
  let qs = await db.questions.where('packId').equals(packId).toArray();
  qs.sort((a, b) => a.seq - b.seq);

  if (opts.onlyUnseen || opts.onlyWrong) {
    const stats = await db.stats.bulkGet(qs.map((q) => q.id));
    qs = qs.filter((_, i) => {
      const s = stats[i];
      if (opts.onlyUnseen && s && s.attempts > 0) return false;
      if (opts.onlyWrong && (!s || s.wrongCount === 0 || s.mastered === 1)) return false;
      return true;
    });
  }

  const sessions = await db.sessions.where('packId').equals(packId).toArray();
  const bySession = new Map<number, Session>();
  for (const s of sessions) bySession.set(s.id!, s);

  const groups: GroupInfo[] = [];
  for (let i = 0; i < qs.length; i += groupSize) {
    const slice = qs.slice(i, i + groupSize);
    const ids = slice.map((q) => q.id);
    const matched = sessions.find(
      (s) => s.kind === 'group' && s.questionIds.length === ids.length && s.questionIds[0] === ids[0],
    );
    groups.push({
      index: i / groupSize,
      no: i / groupSize + 1,
      questionIds: ids,
      startSeq: slice[0].seq,
      endSeq: slice[slice.length - 1].seq,
      done: matched ? matched.answers.length : 0,
      correct: matched ? matched.answers.filter((a) => a.correct).length : 0,
      finished: !!matched?.finishedAt,
      sessionId: matched?.id,
    });
  }
  return groups;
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
