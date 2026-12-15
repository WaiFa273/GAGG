import type { ReactNode } from 'react';
import { DIFF_LABEL, QTYPE_LABEL, type Option, type QType } from '../core/types';

/** 题目可编辑字段（Question 与待入库 Item 的公共子集） */
export interface QuestionForm {
  type: QType;
  stem: string;
  options?: Option[];
  answer?: string[];
  blanks?: string[][];
  refAnswer?: string;
  analysis?: string;
  chapter?: string;
  difficulty?: number;
}

const TYPES: QType[] = ['single', 'multi', 'judge', 'fill', 'essay'];
const DIFFS = [1, 2, 3];

/** 题型切换时补齐/清空对应字段 */
export function questionTypePatch(q: QuestionForm, t: QType): Partial<QuestionForm> {
  const next: Partial<QuestionForm> = { type: t };
  if (t === 'single' || t === 'multi') {
    if (!q.options?.length) {
      next.options = [
        { k: 'A', v: '' },
        { k: 'B', v: '' },
        { k: 'C', v: '' },
        { k: 'D', v: '' },
      ];
    }
    next.answer = [];
  } else if (t === 'judge') {
    next.options = undefined;
    next.answer = [];
  } else if (t === 'fill') {
    next.options = undefined;
    next.answer = undefined;
    if (!q.blanks?.length) next.blanks = [['']];
  } else if (t === 'essay') {
    next.options = undefined;
    next.answer = undefined;
    next.blanks = undefined;
  }
  return next;
}

/**
 * 题目字段编辑区：题型 / 题干 / 选项+答案 / 判断 / 填空 / 大题 / 解析 / 章节+难度
 * 题目编辑页（QuestionEdit）和待入库详情（AIRecord.DetailPanel）共用。
 */
export function QuestionFields({
  q,
  onPatch,
  stemAction,
}: {
  q: QuestionForm;
  onPatch: (p: Partial<QuestionForm>) => void;
  /** 题干卡片标题右侧的附加操作（例如「插入图片」） */
  stemAction?: ReactNode;
}) {
  const letters = (q.options ?? []).map((o) => o.k);
  const answerStr = (q.answer ?? []).join('');

  function setOption(i: number, v: string) {
    const next = [...(q.options ?? [])];
    next[i] = { ...next[i], v };
    onPatch({ options: next });
  }
  function addOption() {
    const opts = q.options ?? [];
    if (opts.length >= 6) return;
    const k = String.fromCharCode(65 + opts.length);
    onPatch({ options: [...opts, { k, v: '' }] });
  }
  function removeOption(i: number) {
    const opts = q.options ?? [];
    if (opts.length <= 2) return;
    const next = opts.filter((_, x) => x !== i).map((o, x) => ({ ...o, k: String.fromCharCode(65 + x) }));
    onPatch({ options: next, answer: (q.answer ?? []).filter((a) => next.some((o) => o.k === a)) });
  }

  return (
    <>
      <div className="card">
        <div className="muted" style={{ marginBottom: 8 }}>
          题型
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {TYPES.map((t) => (
            <button
              key={t}
              className="btn"
              style={{
                minHeight: 34,
                padding: '0 14px',
                fontSize: 13,
                ...(q.type === t ? { background: 'var(--primary)', color: '#fff' } : {}),
              }}
              onClick={() => onPatch(questionTypePatch(q, t))}
            >
              {QTYPE_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span style={{ fontWeight: 600 }}>题干</span>
          {stemAction ?? <span />}
        </div>
        <textarea
          className="blank-input"
          style={{ minHeight: 130, resize: 'vertical', lineHeight: 1.7 }}
          value={q.stem}
          onChange={(e) => onPatch({ stem: e.target.value })}
          placeholder="支持 $行内公式$ 与 $$独占一行的公式$$，图片用 ![](img/xxx.png)"
        />
      </div>

      {(q.type === 'single' || q.type === 'multi') && (
        <div className="card">
          <div className="row between" style={{ marginBottom: 8 }}>
            <span style={{ fontWeight: 600 }}>选项</span>
            <span className="muted">
              正确答案：
              <b style={{ color: 'var(--primary)' }}>{answerStr || '待设置'}</b>
            </span>
          </div>
          {(q.options ?? []).map((o, i) => (
            <div key={o.k} className="row" style={{ gap: 8, marginBottom: 8 }}>
              <span className="mono-num" style={{ width: 20, color: 'var(--muted)' }}>
                {o.k}
              </span>
              <input
                className="blank-input"
                style={{ flex: 1 }}
                value={o.v}
                onChange={(e) => setOption(i, e.target.value)}
              />
              <button
                className="icon-btn"
                style={{ width: 34, height: 34, fontSize: 15 }}
                onClick={() => removeOption(i)}
                disabled={(q.options ?? []).length <= 2}
              >
                ×
              </button>
            </div>
          ))}
          <button className="btn ghost block" style={{ marginTop: 4 }} onClick={addOption}>
            + 增加选项
          </button>

          <div style={{ marginTop: 12 }}>
            <div className="muted" style={{ marginBottom: 6 }}>
              答案{q.type === 'multi' ? '（多选，如 ACD）' : '（单选，如 B）'}
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {letters.map((k) => {
                const picked = (q.answer ?? []).includes(k);
                return (
                  <button
                    key={k}
                    className="btn"
                    style={{
                      minWidth: 44,
                      ...(picked ? { background: 'var(--primary)', color: '#fff' } : {}),
                    }}
                    onClick={() => {
                      if (q.type === 'single') onPatch({ answer: [k] });
                      else {
                        const cur = q.answer ?? [];
                        onPatch({ answer: picked ? cur.filter((x) => x !== k) : [...cur, k].sort() });
                      }
                    }}
                  >
                    {k}
                  </button>
                );
              })}
              <button className="btn ghost" onClick={() => onPatch({ answer: [] })}>
                待设置
              </button>
            </div>
          </div>
        </div>
      )}

      {q.type === 'judge' && (
        <div className="card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>答案</div>
          <div className="row" style={{ gap: 8 }}>
            {[
              ['T', '正确'],
              ['F', '错误'],
            ].map(([k, label]) => (
              <button
                key={k}
                className="btn"
                style={{
                  flex: 1,
                  ...((q.answer ?? [])[0] === k ? { background: 'var(--primary)', color: '#fff' } : {}),
                }}
                onClick={() => onPatch({ answer: [k] })}
              >
                {label}
              </button>
            ))}
            <button className="btn ghost" style={{ flex: 1 }} onClick={() => onPatch({ answer: [] })}>
              待设置
            </button>
          </div>
        </div>
      )}

      {q.type === 'fill' && (
        <div className="card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>答案（一行一空，同一空多个可接受答案用 / 分隔）</div>
          <textarea
            className="blank-input"
            style={{ minHeight: 90, resize: 'vertical', lineHeight: 1.8 }}
            value={(q.blanks ?? []).map((b) => b.join(' / ')).join('\n')}
            onChange={(e) =>
              onPatch({
                blanks: e.target.value
                  .split('\n')
                  .map((line) => line.split('/').map((x) => x.trim()).filter(Boolean))
                  .filter((b) => b.length),
              })
            }
            placeholder={'adapt / adapts\n3 / 0.3'}
          />
        </div>
      )}

      {q.type === 'essay' && (
        <div className="card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>参考答案</div>
          <textarea
            className="blank-input"
            style={{ minHeight: 110, resize: 'vertical', lineHeight: 1.8 }}
            value={q.refAnswer ?? ''}
            onChange={(e) => onPatch({ refAnswer: e.target.value })}
          />
        </div>
      )}

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>解析</div>
        <textarea
          className="blank-input"
          style={{ minHeight: 90, resize: 'vertical', lineHeight: 1.8 }}
          value={q.analysis ?? ''}
          onChange={(e) => onPatch({ analysis: e.target.value })}
          placeholder="可留空"
        />
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>归类</div>
        <div className="row" style={{ gap: 8, marginBottom: 10 }}>
          <input
            className="blank-input"
            style={{ flex: 1 }}
            value={q.chapter ?? ''}
            onChange={(e) => onPatch({ chapter: e.target.value })}
            placeholder="章节，如 第一章"
          />
        </div>
        <div className="row" style={{ gap: 8 }}>
          {DIFFS.map((d) => (
            <button
              key={d}
              className="btn"
              style={{
                flex: 1,
                ...(q.difficulty === d ? { background: 'var(--primary)', color: '#fff' } : {}),
              }}
              onClick={() => onPatch({ difficulty: q.difficulty === d ? undefined : d })}
            >
              {DIFF_LABEL[d]}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
