import { db } from './db';
import type { QStat, Question, Session, SessionAnswer } from './types';

export interface LoadedSession {
  session: Session;
  questions: Question[];
}

async function questionsOf(packId: string): Promise<Question[]> {
  const qs = await db.questions.where('packId').equals(packId).toArray();
  qs.sort((a, b) => a.seq - b.seq);
  return qs;
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 分组练习：优先复用未完成会话，保证断点续做 */
export async function resolveGroupSession(
  packId: string,
  groupNo: number,
  groupSize: number,
): Promise<LoadedSession> {
  const all = await questionsOf(packId);
  const slice = all.slice((groupNo - 1) * groupSize, groupNo * groupSize);

  const exist = (await db.sessions.where('packId').equals(packId).toArray()).find(
    (s) => s.kind === 'group' && sameIds(s.questionIds, slice.map((q) => q.id)),
  );

  if (exist) {
    const map = new Map(slice.map((q) => [q.id, q]));
    return { session: exist, questions: slice.filter((q) => map.has(q.id)) };
  }

  const session: Session = {
    packId,
    kind: 'group',
    title: `第 ${groupNo} 组`,
    filter: { groupNo, groupSize },
    questionIds: slice.map((q) => q.id),
    cursor: 0,
    answers: [],
    startedAt: Date.now(),
    groupIndex: groupNo - 1,
  };
  const id = await db.sessions.add(session);
  session.id = id;
  return { session, questions: slice };
}

/** 错题重练：按 groupSize 切组，groupNo 从 1 开始 */
export async function resolveWrongSession(
  packId: string,
  groupNo: number,
  groupSize: number,
): Promise<LoadedSession> {
  const all = await questionsOf(packId);
  const stats = await db.stats.where('packId').equals(packId).toArray();
  const byId = new Map(stats.map((s) => [s.qid, s]));
  const wrong = all.filter((q) => {
    const s = byId.get(q.id);
    return s && s.wrongCount > 0 && s.mastered === 0;
  });
  const slice = wrong.slice((groupNo - 1) * groupSize, groupNo * groupSize);

  const session: Session = {
    packId,
    kind: 'wrong',
    title: `错题 第 ${groupNo} 组`,
    filter: { groupNo, groupSize, wrong: true },
    questionIds: slice.map((q) => q.id),
    cursor: 0,
    answers: [],
    startedAt: Date.now(),
    groupIndex: groupNo - 1,
  };
  const id = await db.sessions.add(session);
  session.id = id;
  return { session, questions: slice };
}

/** 从 id 列表建会话（收藏/用户标签/随机混练都用这个） */
export async function resolveCustomSession(
  packId: string,
  kind: Session['kind'],
  title: string,
  ids: string[],
): Promise<LoadedSession> {
  const qs = await db.questions.bulkGet(ids);
  const questions = qs.filter((q): q is Question => !!q);
  const session: Session = {
    packId,
    kind,
    title,
    filter: {},
    questionIds: questions.map((q) => q.id),
    cursor: 0,
    answers: [],
    startedAt: Date.now(),
  };
  const id = await db.sessions.add(session);
  session.id = id;
  return { session, questions };
}

export async function loadSession(sessionId: number): Promise<LoadedSession | null> {
  const session = await db.sessions.get(sessionId);
  if (!session) return null;
  const qs = await db.questions.bulkGet(session.questionIds);
  const map = new Map(qs.filter((q): q is Question => !!q).map((q) => [q.id, q]));
  const questions = session.questionIds.map((id) => map.get(id)).filter((q): q is Question => !!q);
  return { session, questions };
}

export async function saveAnswer(sessionId: number, ans: SessionAnswer): Promise<void> {
  const s = await db.sessions.get(sessionId);
  if (!s) return;
  const idx = s.answers.findIndex((a) => a.qid === ans.qid);
  if (idx >= 0) s.answers[idx] = ans;
  else s.answers.push(ans);
  await db.sessions.put(s);
}

export async function setCursor(sessionId: number, cursor: number): Promise<void> {
  const s = await db.sessions.get(sessionId);
  if (!s) return;
  s.cursor = cursor;
  await db.sessions.put(s);
}

export async function finishSession(sessionId: number): Promise<Session | undefined> {
  const s = await db.sessions.get(sessionId);
  if (!s) return;
  s.finishedAt = Date.now();
  s.cursor = s.questionIds.length - 1;
  await db.sessions.put(s);
  return s;
}

export async function resetSession(sessionId: number): Promise<void> {
  const s = await db.sessions.get(sessionId);
  if (!s) return;
  s.answers = [];
  s.cursor = 0;
  s.startedAt = Date.now();
  delete s.finishedAt;
  await db.sessions.put(s);
}

/**
 * 重置某一组的作答进度，可以重新从头练。
 *
 * 只动两处：
 *  1. 删除该组的会话（cursor / answers / finishedAt），组状态回到「未开始」
 *  2. 清空题目的进度字段（attempts / correct / streak），「已做」和正确率随之归零
 *
 * 刻意不动：wrongCount、mastered、starred。
 * 所以错题池、收藏、已掌握状态都保持原样 —— 重置的是「做过没」，不是「错过没」。
 *
 * @returns 实际更新了多少道题的统计
 */
export async function resetGroupProgress(packId: string, questionIds: string[]): Promise<number> {
  const sessions = await db.sessions.where('packId').equals(packId).toArray();
  const target = sessions.find((s) => s.kind === 'group' && sameIds(s.questionIds, questionIds));
  if (target?.id !== undefined) await db.sessions.delete(target.id);

  const stats = await db.stats.bulkGet(questionIds);
  const dirty: QStat[] = [];
  for (const s of stats) {
    if (!s) continue;
    if (s.attempts === 0 && s.correct === 0 && s.streak === 0) continue;
    s.attempts = 0;
    s.correct = 0;
    s.streak = 0;
    delete s.lastSeen;
    dirty.push(s);
  }
  if (dirty.length) await db.stats.bulkPut(dirty);
  return dirty.length;
}
