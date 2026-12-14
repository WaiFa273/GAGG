import { db, ensureGroups, getSetting } from './db';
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

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 分组练习：按 groups 表取该组题目，优先复用已有会话，保证断点续做 */
export async function resolveGroupSession(
  packId: string,
  groupNo: number,
  groupSize: number,
): Promise<LoadedSession> {
  const groups = await db.groups.where('packId').equals(packId).toArray();
  // 题库还没分组（新导入 / 老库升级后尚未访问），现场切一次
  const list = groups.length ? groups.sort((a, b) => a.groupNo - b.groupNo) : await ensureGroups(packId, groupSize);
  const g = list.find((x) => x.groupNo === groupNo);

  if (!g || g.id === undefined) {
    const session: Session = {
      packId,
      kind: 'group',
      title: `第 ${groupNo} 组`,
      filter: { groupNo },
      questionIds: [],
      cursor: 0,
      answers: [],
      startedAt: Date.now(),
      groupIndex: groupNo - 1,
    };
    const id = await db.sessions.add(session);
    session.id = id;
    return { session, questions: [] };
  }

  const qs = await db.questions.bulkGet(g.questionIds);
  const map = new Map(qs.filter((q): q is Question => !!q).map((q) => [q.id, q]));
  const ids = g.questionIds.filter((id) => map.has(id));
  const questions = ids.map((id) => map.get(id)!);

  const sessions = await db.sessions.where('packId').equals(packId).toArray();
  const target =
    sessions.find((s) => s.kind === 'group' && s.groupId === g.id) ??
    sessions.find((s) => s.kind === 'group' && s.groupId === undefined && sameIds(s.questionIds, ids));

  if (target) {
    // 分组被编辑过：保留仍在本组里的题的作答，其余丢弃，游标夹紧
    if (!sameIds(target.questionIds, ids)) {
      target.questionIds = ids;
      target.answers = target.answers.filter((a) => ids.includes(a.qid));
      target.cursor = Math.min(target.cursor, Math.max(0, ids.length - 1));
      delete target.finishedAt;
    }
    if (target.groupId !== g.id) target.groupId = g.id;
    if (target.id !== undefined) await db.sessions.put(target);
    return { session: target, questions };
  }

  const shuffleQ = await getSetting<boolean>('shuffleQuestions', false);
  const shuffleOpt = await getSetting<boolean>('shuffleOptions', false);
  const orderedIds = shuffleQ && ids.length > 1 ? shuffle(ids) : ids;

  const optOrder: Record<string, string[]> = {};
  if (shuffleOpt) {
    for (const one of questions) {
      if (one.options && one.options.length > 1) {
        optOrder[one.id] = shuffle(one.options.map((o) => o.k));
      }
    }
  }

  const session: Session = {
    packId,
    kind: 'group',
    title: g.title?.trim() || `第 ${groupNo} 组`,
    filter: { groupNo, groupId: g.id },
    questionIds: orderedIds,
    cursor: 0,
    answers: [],
    startedAt: Date.now(),
    groupIndex: groupNo - 1,
    groupId: g.id,
    ...(Object.keys(optOrder).length ? { optOrder } : {}),
  };
  const id = await db.sessions.add(session);
  session.id = id;

  const qmap = new Map(questions.map((x) => [x.id, x]));
  const orderedQuestions = orderedIds.map((qid) => qmap.get(qid)!).filter(Boolean);
  return { session, questions: orderedQuestions };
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

/**
 * 把已经判对的题改判为错（蒙对的、或者自己想标记）。
 * 不能简单「再记一次错」——那会让 attempts +1、正确率虚高。
 * 正确做法是回滚这次答对带来的 correct / streak，再补记一次错误。
 */
export async function overrideToWrong(
  sessionId: number,
  qid: string,
  packId: string,
): Promise<QStat | undefined> {
  const s = await db.stats.get(qid);
  if (s) {
    if (s.correct > 0) s.correct -= 1;
    if (s.streak > 0) s.streak -= 1;
    s.wrongCount += 1;
    s.streak = 0;
    s.mastered = 0;
    s.lastWrong = Date.now();
    await db.stats.put(s);
  } else {
    // 理论上不会发生（没统计说明没答过），保底建一条，避免标记丢失
    await db.stats.put({
      qid,
      packId,
      attempts: 1,
      correct: 0,
      wrongCount: 1,
      streak: 0,
      mastered: 0,
      starred: 0,
      lastWrong: Date.now(),
    });
  }
  const sess = await db.sessions.get(sessionId);
  if (sess) {
    const a = sess.answers.find((x) => x.qid === qid);
    if (a) {
      a.correct = false;
      await db.sessions.put(sess);
    }
  }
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
export async function resetGroupProgress(
  packId: string,
  questionIds: string[],
  groupId?: number,
): Promise<number> {
  const sessions = await db.sessions.where('packId').equals(packId).toArray();
  const target =
    groupId !== undefined
      ? sessions.find((s) => s.kind === 'group' && s.groupId === groupId)
      : sessions.find((s) => s.kind === 'group' && sameIds(s.questionIds, questionIds));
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
