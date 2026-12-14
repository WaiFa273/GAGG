import { useEffect, useRef, useState, type TouchEvent as RTouchEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { applyAnswer, db, effectiveGroupSize, getSetting } from '../core/db';
import { grade, type Given, type GradeResult } from '../core/grade';
import {
  finishSession,
  overrideToWrong,
  resolveGroupSession,
  resolveWrongSession,
  saveAnswer,
  setCursor,
} from '../core/session';
import { DIFF_LABEL, MASTER_STREAK, QTYPE_LABEL, type Pack, type Question, type Session, type SessionAnswer } from '../core/types';
import { RichText } from '../ui/RichText';

interface Loaded {
  session: Session;
  questions: Question[];
}

/**
 * 单题的界面状态。qid 与题目绑定，
 * 渲染时若 qid 不匹配当前题就回退到初始值——避免切题瞬间用旧状态渲染新题。
 */
interface QView {
  qid: string;
  sel: string[];
  blanks: string[];
  essay: string;
  showRef: boolean;
  graded: GradeResult | null;
}

const JUDGE_OPTIONS = [
  { k: 'T', v: '正确' },
  { k: 'F', v: '错误' },
];

function buildView(q: Question, ans?: SessionAnswer): QView {
  const v: QView = {
    qid: q.id,
    sel: [],
    blanks: q.blanks ? q.blanks.map(() => '') : [],
    essay: '',
    showRef: false,
    graded: null,
  };
  if (!ans) return v;
  if (q.type === 'multi' && Array.isArray(ans.given)) v.sel = ans.given;
  else if (q.type === 'fill' && Array.isArray(ans.given)) v.blanks = ans.given;
  else if (q.type === 'essay') {
    v.essay = typeof ans.given === 'string' ? ans.given : '';
    v.showRef = true;
  } else if (typeof ans.given === 'string') v.sel = [ans.given];
  v.graded = { correct: ans.correct };
  return v;
}

const AUTO_NEXT_MS = 550;

export default function Practice() {
  const { packId = '', no = '1' } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const kind = sp.get('kind') === 'wrong' ? 'wrong' : 'group';
  const groupNo = Math.max(1, Number(no) || 1);

  const [pack, setPack] = useState<Pack | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [idx, setIdx] = useState(0);
  const [view, setView] = useState<QView | null>(null);
  const [sheet, setSheet] = useState(sp.get('sheet') === '1');
  const [busy, setBusy] = useState(false);
  const [autoNext, setAutoNext] = useState(true);
  const t0 = useRef(Date.now());

  const autoTimer = useRef<number | null>(null);
  const idxRef = useRef(0);
  idxRef.current = idx;
  const touchRef = useRef<{ x: number; y: number } | null>(null);

  const clearAutoTimer = () => {
    if (autoTimer.current !== null) {
      window.clearTimeout(autoTimer.current);
      autoTimer.current = null;
    }
  };

  /* ---------- 加载会话 ---------- */
  useEffect(() => {
    let alive = true;
    (async () => {
      const p = await db.packs.get(packId);
      if (!alive) return;
      setPack(p ?? null);
      const size = p ? await effectiveGroupSize(p) : 50;
      const d =
        kind === 'wrong'
          ? await resolveWrongSession(packId, groupNo, size)
          : await resolveGroupSession(packId, groupNo, size);
      const setting = await getSetting<boolean>('autoNext', true);
      if (!alive) return;
      setAutoNext(setting);
      const start = Math.min(d.session.cursor, Math.max(0, d.questions.length - 1));
      setLoaded(d);
      setIdx(start);
      const q = d.questions[start];
      setView(q ? buildView(q, d.session.answers.find((a) => a.qid === q.id)) : null);
      t0.current = Date.now();
    })();
    return () => {
      alive = false;
    };
  }, [packId, groupNo, kind]);

  useEffect(() => clearAutoTimer, []);

  if (!pack) {
    return (
      <div className="empty">
        <p>题库不存在</p>
        <button className="btn" onClick={() => nav('/')}>
          返回
        </button>
      </div>
    );
  }
  if (!loaded) return <div className="empty">加载中…</div>;
  if (loaded.questions.length === 0) {
    return (
      <div className="empty">
        <p>{kind === 'wrong' ? '这一组没有错题了' : '这一组没有题目'}</p>
        <button className="btn" onClick={() => nav(-1)}>
          返回
        </button>
      </div>
    );
  }

  const q = loaded.questions[idx];
  if (!q) return <div className="empty">题目已失效</div>;

  const sid = loaded.session.id!;
  const total = loaded.questions.length;
  // 若 view 与当前题不匹配（切题瞬间），直接用该题的持久化状态兜底
  const v: QView =
    view && view.qid === q.id
      ? view
      : buildView(q, loaded.session.answers.find((a) => a.qid === q.id));
  const graded = v.graded;
  const options = q.type === 'judge' ? JUDGE_OPTIONS : (q.options ?? []);
  // 选项乱序：按会话里记的顺序显示，字母按位置重排，但判分仍用原始的 k
  const optOrder = loaded.session.optOrder?.[q.id];
  const displayOptions = optOrder
    ? (optOrder.map((k) => options.find((o) => o.k === k)).filter(Boolean) as typeof options)
    : options;

  /** 只更新当前题的界面状态；若 qid 不匹配则先重置 */
  function patch(p: Partial<QView>) {
    setView((prev) => ({ ...(prev && prev.qid === q!.id ? prev : buildView(q!)), ...p }));
  }

  function syncAnswers(ans: SessionAnswer) {
    setLoaded((prev) => {
      if (!prev) return prev;
      const answers = [...prev.session.answers.filter((a) => a.qid !== ans.qid), ans];
      return { ...prev, session: { ...prev.session, answers } };
    });
  }

  /* ---------- 切题（原子操作，idx 与界面状态一起更新） ---------- */
  async function jumpTo(i: number) {
    const nq = loaded!.questions[i];
    if (!nq) return;
    clearAutoTimer();
    setIdx(i);
    setView(buildView(nq, loaded!.session.answers.find((a) => a.qid === nq.id)));
    t0.current = Date.now();
    setSheet(false);
    await setCursor(sid, i);
  }

  function scheduleAutoNext(fromIdx: number) {
    clearAutoTimer();
    if (fromIdx >= total - 1) return;
    autoTimer.current = window.setTimeout(() => {
      // 期间用户自己翻页了就不再跳
      if (idxRef.current === fromIdx) void jumpTo(fromIdx + 1);
    }, AUTO_NEXT_MS);
  }

  /* ---------- 提交 ---------- */
  async function commit(givenVal: Given, res: GradeResult) {
    const ans: SessionAnswer = {
      qid: q!.id,
      given: givenVal,
      correct: res.correct,
      at: Date.now(),
      ms: Date.now() - t0.current,
    };
    await saveAnswer(sid, ans);
    await applyAnswer(q!.id, packId, res.correct, MASTER_STREAK);
    patch({ graded: res });
    syncAnswers(ans);
    if (autoNext && res.correct && q!.type !== 'essay') scheduleAutoNext(idx);
  }

  function pickOption(k: string) {
    if (graded) return;
    if (q!.type === 'multi') {
      patch({ sel: v.sel.includes(k) ? v.sel.filter((x) => x !== k) : [...v.sel, k] });
      return;
    }
    patch({ sel: [k] });
    void commit(k, grade(q!, k));
  }

  function submitMulti() {
    if (v.sel.length === 0) return;
    void commit(v.sel, grade(q!, v.sel));
  }

  function submitFill() {
    const vals = v.blanks.map((x) => x.trim());
    // 允许空提交：不会就直接交，判错并显示答案
    void commit(vals, grade(q!, vals));
  }

  async function selfGrade(score: 0 | 0.5 | 1) {
    const ans: SessionAnswer = {
      qid: q!.id,
      given: v.essay,
      correct: score === 1,
      selfScore: score,
      at: Date.now(),
      ms: Date.now() - t0.current,
    };
    await saveAnswer(sid, ans);
    await applyAnswer(q!.id, packId, score === 1, MASTER_STREAK);
    patch({ graded: { correct: score === 1 } });
    syncAnswers(ans);
  }

  async function handleFinish() {
    setBusy(true);
    clearAutoTimer();
    await finishSession(sid);
    setBusy(false);
    nav(kind === 'wrong' ? '/wrong' : `/course/${packId}`);
  }

  const rightAnswerText =
    q.type === 'fill'
      ? (q.blanks ?? []).map((b, i) => `第${i + 1}空：${b.join(' / ')}`).join('；')
      : (q.answer ?? []).join('');

  const autoPending = !!graded && graded.correct && autoNext && q.type !== 'essay' && idx < total - 1;

  /* ---------- 左右滑动切题 ---------- */
  function onTouchStart(e: RTouchEvent) {
    const el = e.target as HTMLElement;
    // 输入框选词、公式横向滚动时不参与切题
    if (el.closest('input, textarea, .math-block, .katex-display')) {
      touchRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchRef.current = { x: t.clientX, y: t.clientY };
  }

  function onTouchEnd(e: RTouchEvent) {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // 横向位移要够大，且明显大于纵向，避免误触
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    if (dx < 0) {
      if (idx < total - 1) void jumpTo(idx + 1);
    } else if (idx > 0) {
      void jumpTo(idx - 1);
    }
  }

  /** 蒙对的题手动改判为错：回滚这次答对的统计，再记一次错 */
  async function markAsWrong() {
    if (!graded || !graded.correct) return;
    clearAutoTimer();
    await overrideToWrong(sid, q.id, packId);
    patch({ graded: { ...graded, correct: false } });
    setLoaded((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        session: {
          ...prev.session,
          answers: prev.session.answers.map((a) => (a.qid === q.id ? { ...a, correct: false } : a)),
        },
      };
    });
  }

  return (
    <div>
      <header className="topbar">
        <button
          className="icon-btn"
          onClick={() => {
            clearAutoTimer();
            nav(kind === 'wrong' ? '/wrong' : `/course/${packId}`);
          }}
        >
          ‹
        </button>
        <h1 style={{ fontSize: 16 }}>{loaded.session.title}</h1>
        <span className="sub mono-num">
          {idx + 1} / {total}
        </span>
        <button
          className="icon-btn"
          title="背诵模式"
          onClick={() => nav(`/recite/${packId}/${no}`)}
        >
          背
        </button>
        <button className="icon-btn" title="编辑本题" onClick={() => nav(`/edit/${packId}/${q.id}`)}>
          ✎
        </button>
        <button className="icon-btn" onClick={() => setSheet(true)}>
          ▦
        </button>
      </header>

      <div className="practice-split">
        <main onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          <div className="q-card">
            <div className="q-meta">
              <span className="chip">{QTYPE_LABEL[q.type]}</span>
              {q.chapter && <span>{q.chapter}</span>}
              {q.difficulty && <span>难度 {DIFF_LABEL[q.difficulty]}</span>}
            </div>

            <RichText text={q.stem} packId={packId} className="q-stem" />

            {(q.type === 'single' || q.type === 'multi' || q.type === 'judge') && (
              <div className="options">
                {displayOptions.map((o, oi) => {
                  const picked = v.sel.includes(o.k);
                  const isKey = (q.answer ?? []).includes(o.k);
                  const cls = graded
                    ? isKey
                      ? 'right'
                      : picked
                        ? 'wrong'
                        : ''
                    : picked
                      ? 'sel'
                      : '';
                  const shown = o.k === 'T' ? '对' : o.k === 'F' ? '错' : optOrder ? String.fromCharCode(65 + oi) : o.k;
                  return (
                    <button key={o.k} className={`opt ${cls}`} onClick={() => pickOption(o.k)}>
                      <span className="k">{shown}</span>
                      <span className="body">
                        <RichText text={o.v} packId={packId} />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {q.type === 'multi' && !graded && (
              <button
                className="btn primary block"
                style={{ marginTop: 14 }}
                disabled={v.sel.length === 0}
                onClick={submitMulti}
              >
                确认作答（已选 {v.sel.length} 项）
              </button>
            )}

            {q.type === 'fill' && (
              <div style={{ marginTop: 14 }}>
                {(q.blanks ?? []).map((_, i) => (
                  <div key={i} className="blank-row">
                    {(q.blanks?.length ?? 0) > 1 && <div className="hint">第 {i + 1} 空</div>}
                    <input
                      className={`blank-input ${graded ? (graded.blanks?.[i] ? 'right' : 'wrong') : ''}`}
                      value={v.blanks[i] ?? ''}
                      disabled={!!graded}
                      placeholder="输入答案"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint="done"
                      onFocus={(e) => {
                        // 键盘避让由原生负责；这里只把输入框滚进可视区，
                        // 长题干时保证输入框不会被顶部内容挤到屏幕外
                        const el = e.currentTarget;
                        window.setTimeout(
                          () => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
                          260,
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (!graded) submitFill();
                        }
                      }}
                      onChange={(e) => {
                        const next = [...v.blanks];
                        next[i] = e.target.value;
                        patch({ blanks: next });
                      }}
                    />
                  </div>
                ))}
                {!graded && (
                  <button className="btn primary block" style={{ marginTop: 12 }} onClick={submitFill}>
                    确认作答
                  </button>
                )}
                {!graded && v.blanks.every((x) => x.trim() === '') && (
                  <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12 }}>
                    不会也可以直接交，会判错并显示答案
                  </p>
                )}
              </div>
            )}

            {q.type === 'essay' && (
              <div style={{ marginTop: 14 }}>
                <textarea
                  className="blank-input"
                  style={{ minHeight: 110, resize: 'vertical' }}
                  placeholder="写下你的答案或思路（草稿不判分）"
                  value={v.essay}
                  onChange={(e) => patch({ essay: e.target.value })}
                />
                {!v.showRef && (
                  <button className="btn primary block" style={{ marginTop: 12 }} onClick={() => patch({ showRef: true })}>
                    查看参考答案
                  </button>
                )}
                {v.showRef && (
                  <>
                    <div className="analysis">
                      <div className="label">参考答案</div>
                      <RichText text={q.refAnswer ?? ''} packId={packId} />
                    </div>
                    {!graded && (
                      <div className="row" style={{ marginTop: 12, gap: 8 }}>
                        <button className="btn" style={{ flex: 1 }} onClick={() => selfGrade(1)}>
                          答对了
                        </button>
                        <button className="btn" style={{ flex: 1 }} onClick={() => selfGrade(0.5)}>
                          半对
                        </button>
                        <button className="btn" style={{ flex: 1 }} onClick={() => selfGrade(0)}>
                          没答对
                        </button>
                      </div>
                    )}
                    {graded && (
                      <div className="muted" style={{ marginTop: 10 }}>
                        {graded.correct ? '已标记为答对，连续答对 2 次后将移出错题' : '已记入错题'}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {graded && q.type !== 'essay' && (
              <>
                <div className={`verdict ${graded.correct ? 'ok' : 'bad'}`}>
                  {graded.correct ? '✓ 正确' : '✗ 错误'}
                  {!graded.correct && rightAnswerText && (
                    <span style={{ fontWeight: 500, color: 'var(--text)', fontSize: 14 }}>
                      正确答案：{rightAnswerText}
                    </span>
                  )}
                  {autoPending && <span className="auto-hint">即将进入下一题…</span>}
                  {graded.correct && !autoPending && (
                    <button
                      className="btn ghost"
                      style={{ marginLeft: 'auto', minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
                      onClick={markAsWrong}
                    >
                      算错
                    </button>
                  )}
                </div>
                {q.analysis && (
                  <div className="analysis">
                    <div className="label">解析</div>
                    <RichText text={q.analysis} packId={packId} />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="foot-actions">
            <button className="btn" style={{ flex: 1 }} disabled={idx === 0} onClick={() => jumpTo(idx - 1)}>
              上一题
            </button>
            {idx < total - 1 ? (
              <button className="btn primary" style={{ flex: 2 }} onClick={() => jumpTo(idx + 1)}>
                下一题
              </button>
            ) : (
              <button className="btn primary" style={{ flex: 2 }} disabled={busy} onClick={handleFinish}>
                完成本组（{loaded.session.answers.length}/{total}）
              </button>
            )}
          </div>
        </main>

        <aside className="side">
          <AnswerSheet
            ids={loaded.questions.map((x) => x.id)}
            answers={loaded.session.answers}
            current={idx}
            onJump={jumpTo}
          />
        </aside>
      </div>

      {sheet && (
        <>
          <div className="sheet-mask" onClick={() => setSheet(false)} />
          <div className="sheet">
            <h3>
              答题卡 · 已答 {loaded.session.answers.length}/{total}
            </h3>
            <AnswerSheet
              ids={loaded.questions.map((x) => x.id)}
              answers={loaded.session.answers}
              current={idx}
              onJump={jumpTo}
            />
          </div>
        </>
      )}
    </div>
  );
}

function AnswerSheet({
  ids,
  answers,
  current,
  onJump,
}: {
  ids: string[];
  answers: SessionAnswer[];
  current: number;
  onJump: (i: number) => void;
}) {
  const map = new Map(answers.map((a) => [a.qid, a.correct]));
  return (
    <div className="grid-sheet">
      {ids.map((id, i) => {
        const done = map.has(id);
        const wrong = done && map.get(id) === false;
        return (
          <button
            key={id}
            className={`${done ? (wrong ? 'wrong' : 'done') : ''} ${i === current ? 'cur' : ''}`}
            onClick={() => onJump(i)}
          >
            {i + 1}
          </button>
        );
      })}
    </div>
  );
}
