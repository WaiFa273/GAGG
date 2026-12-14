import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { db, ensureGroups, effectiveGroupSize } from '../core/db';
import { grade } from '../core/grade';
import { QTYPE_LABEL, type Question } from '../core/types';
import { RichText } from '../ui/RichText';

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const JUDGE = [
  { k: 'T', v: '正确' },
  { k: 'F', v: '错误' },
];

/**
 * 背诵模式：队列闯关。
 * 答对出队；答错插回队列第 3 位（避免立刻重逢），直到队列清空。
 * 不写入作答统计，纯记忆训练，不影响错题池。
 */
export default function Recite() {
  const { packId = '', no = '1' } = useParams();
  const nav = useNavigate();
  const groupNo = Number(no);

  const [byId, setById] = useState<Map<string, Question>>(new Map());
  const [queue, setQueue] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [done, setDone] = useState(0);
  const [wrongCount, setWrongCount] = useState(0);
  const [sel, setSel] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [state, setState] = useState<'idle' | 'right' | 'wrong'>('idle');
  const [title, setTitle] = useState('');

  const load = useCallback(async () => {
    const p = await db.packs.get(packId);
    if (!p) return;
    const gs = await ensureGroups(packId, await effectiveGroupSize(p));
    const g = gs.find((x) => x.groupNo === groupNo);
    if (!g) return;
    const qs = (await db.questions.bulkGet(g.questionIds)).filter((q): q is Question => !!q);
    setById(new Map(qs.map((q) => [q.id, q])));
    // 大题不适合闯关（要自评），先剔除
    const ids = shuffle(qs.filter((q) => q.type !== 'essay').map((q) => q.id));
    setQueue(ids);
    setTotal(ids.length);
    setTitle(g.title?.trim() || `第 ${groupNo} 组`);
  }, [packId, groupNo]);

  useEffect(() => {
    void load();
  }, [load]);

  const cur = queue.length ? byId.get(queue[0]) : undefined;

  function advance(correct: boolean) {
    setQueue((prev) => {
      if (!prev.length) return prev;
      const [head, ...rest] = prev;
      if (correct) {
        setDone((d) => d + 1);
        return rest;
      }
      setWrongCount((w) => w + 1);
      const pos = Math.min(rest.length, 2);
      return [...rest.slice(0, pos), head, ...rest.slice(pos)];
    });
    setSel([]);
    setInput('');
    setState('idle');
  }

  function answer(given: string | string[]) {
    if (!cur || state !== 'idle') return;
    const res = grade(cur, given);
    setState(res.correct ? 'right' : 'wrong');
    if (res.correct) window.setTimeout(() => advance(true), 450);
  }

  function pick(k: string) {
    if (!cur || state !== 'idle') return;
    if (cur.type === 'multi') {
      setSel((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
      return;
    }
    setSel([k]);
    answer(k);
  }

  if (total === 0) {
    return (
      <div className="empty">
        <p>这一组没有可用于背诵的题</p>
        <button className="btn" onClick={() => nav(-1)}>
          返回
        </button>
      </div>
    );
  }

  // 完成
  if (!cur) {
    return (
      <div>
        <header className="topbar">
          <button className="icon-btn" onClick={() => nav(-1)}>
            ‹
          </button>
          <h1 style={{ fontSize: 17 }}>背诵完成</h1>
          <span className="sub" />
        </header>
        <div className="card" style={{ textAlign: 'center', padding: '32px 20px' }}>
          <div style={{ fontSize: 40, marginBottom: 10 }}>✓</div>
          <div style={{ fontSize: 18, fontWeight: 650, marginBottom: 6 }}>这一组都会了</div>
          <div className="muted">
            共 {total} 题 · 答对 {done} 次 · 答错 {wrongCount} 次
          </div>
          <button className="btn primary block" style={{ marginTop: 22 }} onClick={() => load()}>
            再来一轮
          </button>
          <button className="btn ghost block" style={{ marginTop: 8 }} onClick={() => nav(-1)}>
            返回
          </button>
        </div>
      </div>
    );
  }

  const options = cur.type === 'judge' ? JUDGE : (cur.options ?? []);
  const rightAnswer =
    cur.type === 'fill'
      ? (cur.blanks ?? []).map((b, i) => `第${i + 1}空：${b.join(' / ')}`).join('；')
      : (cur.answer ?? []).join('');

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}>
          ‹
        </button>
        <h1 style={{ fontSize: 16 }}>{title} · 背诵</h1>
        <span className="sub mono-num">
          剩 {queue.length} / {total}
        </span>
      </header>

      <div className="card">
        <div className="bar" style={{ marginBottom: 12 }}>
          <i style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
        </div>

        <div className="q-meta">
          <span className="chip">{QTYPE_LABEL[cur.type]}</span>
          {cur.chapter && <span>{cur.chapter}</span>}
        </div>

        <RichText text={cur.stem} packId={packId} className="q-stem" />

        {(cur.type === 'single' || cur.type === 'multi' || cur.type === 'judge') && (
          <div className="options">
            {options.map((o) => {
              const picked = sel.includes(o.k);
              const isKey = (cur.answer ?? []).includes(o.k);
              const cls =
                state !== 'idle'
                  ? isKey
                    ? 'right'
                    : picked
                      ? 'wrong'
                      : ''
                  : picked
                    ? 'sel'
                    : '';
              return (
                <button key={o.k} className={`opt ${cls}`} onClick={() => pick(o.k)}>
                  <span className="k">{o.k === 'T' ? '对' : o.k === 'F' ? '错' : o.k}</span>
                  <span className="body">
                    <RichText text={o.v} packId={packId} />
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {cur.type === 'multi' && state === 'idle' && (
          <button
            className="btn primary block"
            style={{ marginTop: 12 }}
            disabled={!sel.length}
            onClick={() => answer(sel)}
          >
            确认（已选 {sel.length}）
          </button>
        )}

        {cur.type === 'fill' && (
          <div style={{ marginTop: 12 }}>
            {(cur.blanks ?? []).map((_, i) => (
              <div key={i} className="blank-row">
                <input
                  className={`blank-input ${state !== 'idle' ? 'wrong' : ''}`}
                  value={i === 0 ? input : ''}
                  disabled={state !== 'idle'}
                  placeholder={(cur.blanks?.length ?? 0) > 1 ? `第 ${i + 1} 空（暂支持单空背诵）` : '输入答案'}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && state === 'idle') answer([input]);
                  }}
                />
              </div>
            ))}
            {state === 'idle' && (
              <button className="btn primary block" style={{ marginTop: 10 }} onClick={() => answer([input])}>
                确认
              </button>
            )}
          </div>
        )}

        {state !== 'idle' && (
          <div className={`verdict ${state === 'right' ? 'ok' : 'bad'}`} style={{ marginTop: 12 }}>
            {state === 'right' ? '✓ 正确' : '✗ 错误'}
            {state === 'wrong' && rightAnswer && (
              <span style={{ fontWeight: 500, color: 'var(--text)', fontSize: 14 }}>答案：{rightAnswer}</span>
            )}
            {state === 'wrong' && (
              <button
                className="btn"
                style={{ marginLeft: 'auto', minHeight: 30, padding: '0 12px', fontSize: 13 }}
                onClick={() => advance(false)}
              >
                继续
              </button>
            )}
          </div>
        )}
      </div>

      <p className="muted" style={{ textAlign: 'center', marginTop: 14, fontSize: 12 }}>
        答错的题会插到后面，直到全部答对。本模式不计入成绩与错题池。
      </p>
    </div>
  );
}
