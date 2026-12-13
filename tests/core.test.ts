import 'fake-indexeddb/auto';
import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyAnswer, buildGroups, courseProgress, db, wipeAll } from '../src/core/db';
import { grade, normFill } from '../src/core/grade';
import { importPackFromFile } from '../src/core/pack';
import { loadSession, resolveGroupSession, resolveWrongSession, saveAnswer, setCursor } from '../src/core/session';
import type { Question } from '../src/core/types';

function makeFile(buf: Uint8Array, name: string): File {
  return new File([buf as unknown as BlobPart], name, { type: 'application/zip' });
}

async function importRealPack() {
  const buf = new Uint8Array(fs.readFileSync('content/marxism.gagg'));
  const report = await importPackFromFile(makeFile(buf, 'marxism.gagg'));
  return report;
}

beforeEach(async () => {
  await wipeAll();
});

describe('判分器', () => {
  const single: Question = {
    id: 'mks-0001', packId: 'marxism', type: 'single', course: 'marxism', seq: 1,
    stem: 'x', options: [{ k: 'A', v: 'a' }, { k: 'B', v: 'b' }], answer: ['B'],
  };
  const multi: Question = { ...single, type: 'multi', answer: ['A', 'C'] };
  const fill: Question = {
    id: 'mks-0002', packId: 'marxism', type: 'fill', course: 'marxism', seq: 2, stem: 'x',
    blanks: [['adapt', 'adapts'], ['3/10', '0.3']],
  };
  const judge: Question = { ...single, type: 'judge', answer: ['T'] };
  const essay: Question = { ...single, type: 'essay', refAnswer: 'ref' };

  it('单选', () => {
    expect(grade(single, 'B').correct).toBe(true);
    expect(grade(single, 'b').correct).toBe(true); // 大小写不敏感
    expect(grade(single, 'A').correct).toBe(false);
    expect(grade(single, null).correct).toBe(false);
  });

  it('多选与顺序无关，漏选错选均判错', () => {
    expect(grade(multi, ['C', 'A']).correct).toBe(true);
    expect(grade(multi, ['A']).correct).toBe(false);
    expect(grade(multi, ['A', 'B', 'C']).correct).toBe(false);
  });

  it('判断', () => {
    expect(grade(judge, 'T').correct).toBe(true);
    expect(grade(judge, 'F').correct).toBe(false);
  });

  it('填空逐空判定', () => {
    const r = grade(fill, ['Adapts', '0.3']);
    expect(r.correct).toBe(true);
    expect(r.blanks).toEqual([true, true]);

    const r2 = grade(fill, ['adapt', '1/3']);
    expect(r2.correct).toBe(false);
    expect(r2.blanks).toEqual([true, false]);
  });

  it('归一化：全角、尾部标点、公式', () => {
    expect(normFill('  ＡＢＣ。 ')).toBe('abc');
    expect(normFill('$\\frac{3}{10}$')).toBe('\\frac{3}{10}');
  });

  it('大题挂起等待自评', () => {
    expect(grade(essay, 'my answer').pending).toBe(true);
  });
});

describe('题库包导入', () => {
  it('导入真实 marxism.gagg', async () => {
    const r = await importRealPack();
    expect(r.ok).toBe(true);
    expect(r.imported).toBe(398);
    expect(r.issues.filter((i) => i.level === 'error')).toHaveLength(0);

    const pack = await db.packs.get('marxism');
    expect(pack?.count).toBe(398);
    expect(pack?.groupSize).toBe(50);

    const singles = await db.questions.where('packId').equals('marxism').filter((q) => q.type === 'single').count();
    const multis = await db.questions.where('packId').equals('marxism').filter((q) => q.type === 'multi').count();
    expect(singles).toBe(300);
    expect(multis).toBe(98);
  });

  it('恶意/损坏包被拒', async () => {
    const r1 = await importPackFromFile(makeFile(new Uint8Array([1, 2, 3]), 'bad.gagg'));
    expect(r1.ok).toBe(false);

    const zipped = zipSync({ 'manifest.json': strToU8('{"packId":"x"}'), 'questions.jsonl': strToU8('') });
    const r2 = await importPackFromFile(makeFile(zipped, 'half.gagg'));
    expect(r2.ok).toBe(false);
  });

  it('坏行会被拦截并报出行号', async () => {
    const manifest = {
      format: 'gagg/1', packId: 't', title: 'T', course: 'misc', version: '1', groupSize: 50,
    };
    const bad = JSON.stringify({ id: 'misc-0001', type: 'single', course: 'misc', seq: 1, stem: 'x', options: [{ k: 'A', v: 'a' }], answer: ['B'] });
    const zipped = zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'questions.jsonl': strToU8(bad + '\n'),
    });
    const r = await importPackFromFile(makeFile(zipped, 'bad2.gagg'));
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.line === 1)).toBe(true);
  });
});

describe('分组视图', () => {
  it('398 题按 50 切成 8 组，末组 48 题', async () => {
    await importRealPack();
    const groups = await buildGroups('marxism', 50);
    expect(groups).toHaveLength(8);
    expect(groups[0].questionIds).toHaveLength(50);
    expect(groups[7].questionIds).toHaveLength(48);
    expect(groups[0].startSeq).toBe(1);
    expect(groups[7].endSeq).toBe(398);
  });

  it('按 seq 顺序切分，不重不漏', async () => {
    await importRealPack();
    const groups = await buildGroups('marxism', 50);
    const all = groups.flatMap((g) => g.questionIds);
    expect(new Set(all).size).toBe(398);
    const qs = await db.questions.bulkGet(all);
    const seqs = qs.map((q) => q!.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });
});

describe('作答与断点续做', () => {
  it('作答写入 stats 与 session，cursor 可恢复', async () => {
    await importRealPack();
    const { session, questions } = await resolveGroupSession('marxism', 1, 50);
    expect(session.cursor).toBe(0);

    await saveAnswer(session.id!, { qid: questions[0].id, given: 'B', correct: true, at: Date.now() });
    await applyAnswer(questions[0].id, 'marxism', true, 2);
    await setCursor(session.id!, 1);

    // 重新进入同一组：应复用同一个 session 并停留在第 2 题
    const again = await resolveGroupSession('marxism', 1, 50);
    expect(again.session.id).toBe(session.id);
    expect(again.session.cursor).toBe(1);
    expect(again.session.answers).toHaveLength(1);
  });

  it('重复作答同一题不产生重复记录', async () => {
    await importRealPack();
    const { session, questions } = await resolveGroupSession('marxism', 1, 50);
    const q = questions[0];
    await saveAnswer(session.id!, { qid: q.id, given: 'A', correct: false, at: Date.now() });
    await saveAnswer(session.id!, { qid: q.id, given: 'B', correct: true, at: Date.now() });
    const s = await loadSession(session.id!);
    expect(s!.session.answers).toHaveLength(1);
    expect(s!.session.answers[0].correct).toBe(true);
  });
});

describe('错题池', () => {
  it('答错进池，连续答对 2 次移出', async () => {
    await importRealPack();
    const { questions } = await resolveGroupSession('marxism', 1, 50);
    const q = questions[0];

    await applyAnswer(q.id, 'marxism', false, 2);
    let wrong = await resolveWrongSession('marxism', 1, 50);
    expect(wrong.questions.map((x) => x.id)).toContain(q.id);

    await applyAnswer(q.id, 'marxism', true, 2); // streak = 1
    wrong = await resolveWrongSession('marxism', 1, 50);
    expect(wrong.questions.map((x) => x.id)).toContain(q.id);

    await applyAnswer(q.id, 'marxism', true, 2); // streak = 2 → 掌握
    wrong = await resolveWrongSession('marxism', 1, 50);
    expect(wrong.questions.map((x) => x.id)).not.toContain(q.id);

    const stat = await db.stats.get(q.id);
    expect(stat?.mastered).toBe(1);
  });

  it('再次答错会重置 streak 并回池', async () => {
    await importRealPack();
    const { questions } = await resolveGroupSession('marxism', 1, 50);
    const q = questions[0];
    await applyAnswer(q.id, 'marxism', false, 2);
    await applyAnswer(q.id, 'marxism', true, 2);
    await applyAnswer(q.id, 'marxism', false, 2);
    const stat = await db.stats.get(q.id);
    expect(stat?.streak).toBe(0);
    expect(stat?.mastered).toBe(0);
    expect(stat?.wrongCount).toBe(2);
  });

  it('课程进度统计正确', async () => {
    await importRealPack();
    const { questions } = await resolveGroupSession('marxism', 1, 50);
    await applyAnswer(questions[0].id, 'marxism', true, 2);
    await applyAnswer(questions[1].id, 'marxism', false, 2);
    const p = await courseProgress('marxism');
    expect(p.total).toBe(398);
    expect(p.seen).toBe(2);
    expect(p.wrong).toBe(1);
    expect(p.accuracy).toBeCloseTo(0.5);
  });
});
