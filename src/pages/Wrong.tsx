import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { db, effectiveGroupSize } from '../core/db';
import type { Pack, Question } from '../core/types';
import { QTYPE_LABEL } from '../core/types';
import { RichText } from '../ui/RichText';

interface PackStat {
  pack: Pack;
  wrong: number;
  groups: number;
  size: number;
}

export default function Wrong() {
  const nav = useNavigate();
  const [stats, setStats] = useState<PackStat[]>([]);
  const [active, setActive] = useState('');
  const [list, setList] = useState<Question[]>([]);
  const [open, setOpen] = useState('');

  const loadStats = useCallback(async () => {
    const ps = await db.packs.toArray();
    const out: PackStat[] = [];
    for (const p of ps) {
      const s = await db.stats.where('packId').equals(p.id).toArray();
      const wrong = s.filter((x) => x.wrongCount > 0 && x.mastered === 0).length;
      const size = await effectiveGroupSize(p);
      out.push({ pack: p, wrong, groups: Math.ceil(wrong / size), size });
    }
    setStats(out);
    setActive((cur) => cur || out.find((o) => o.wrong > 0)?.pack.id || out[0]?.pack.id || '');
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    (async () => {
      const s = await db.stats.where('packId').equals(active).toArray();
      const ids = s
        .filter((x) => x.wrongCount > 0 && x.mastered === 0)
        .sort((a, b) => (b.lastWrong ?? 0) - (a.lastWrong ?? 0))
        .map((x) => x.qid);
      const qs = await db.questions.bulkGet(ids);
      if (!alive) return;
      setList(qs.filter((q): q is Question => !!q));
    })();
    return () => {
      alive = false;
    };
  }, [active]);

  const cur = stats.find((s) => s.pack.id === active);

  return (
    <div>
      <header className="topbar">
        <h1>错题</h1>
        <span className="sub">{cur ? `${cur.wrong} 题待复习` : ''}</span>
      </header>

      {stats.length === 0 && (
        <div className="empty">
          <div className="big">✗</div>
          <p>还没有导入题库</p>
        </div>
      )}

      {stats.length > 1 && (
        <div className="row" style={{ gap: 8, overflowX: 'auto', paddingBottom: 6 }}>
          {stats.map((s) => (
            <button
              key={s.pack.id}
              className="btn ghost"
              style={{
                minHeight: 36,
                padding: '0 12px',
                fontSize: 13,
                whiteSpace: 'nowrap',
                ...(s.pack.id === active
                  ? { background: 'var(--primary-soft)', color: 'var(--primary)', borderColor: 'transparent' }
                  : {}),
              }}
              onClick={() => setActive(s.pack.id)}
            >
              {s.pack.title}
              <span className="mono-num" style={{ opacity: 0.7, marginLeft: 4 }}>
                {s.wrong}
              </span>
            </button>
          ))}
        </div>
      )}

      {cur && cur.wrong > 0 && (
        <div className="card" style={{ marginTop: 8 }}>
          <div className="row between">
            <div>
              <div style={{ fontWeight: 650 }}>错题重练</div>
              <div className="muted">
                共 {cur.wrong} 题 · 每 {cur.size} 题一组，共 {cur.groups} 组
              </div>
            </div>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {Array.from({ length: cur.groups }, (_, i) => (
              <button
                key={i}
                className="btn primary"
                style={{ minHeight: 38, padding: '0 14px', fontSize: 13.5 }}
                onClick={() => nav(`/practice/${cur.pack.id}/${i + 1}?kind=wrong`)}
              >
                第 {i + 1} 组
              </button>
            ))}
          </div>
        </div>
      )}

      {cur && cur.wrong === 0 && (
        <div className="empty">
          <div className="big">✓</div>
          <p>这门课没有待复习的错题</p>
          <p style={{ fontSize: 13 }}>答对 2 次后题目会自动移出错题池</p>
        </div>
      )}

      {list.length > 0 && (
        <>
          <div style={{ fontWeight: 650, margin: '18px 0 8px' }}>错题浏览</div>
          <div className="card" style={{ padding: '4px 0' }}>
            {list.map((q) => {
              const isOpen = open === q.id;
              return (
                <div key={q.id} className="wrong-item">
                  <button
                    onClick={() => setOpen(isOpen ? '' : q.id)}
                    style={{ width: '100%', textAlign: 'left', display: 'block' }}
                  >
                    <div className="q-meta" style={{ marginBottom: 6 }}>
                      <span className="chip">{QTYPE_LABEL[q.type]}</span>
                      {q.chapter && <span className="tag-inline">{q.chapter}</span>}
                      <span className="muted mono-num" style={{ marginLeft: 'auto' }}>
                        #{q.seq}
                      </span>
                    </div>
                    <RichText text={q.stem} packId={q.packId} className="q-stem" />
                  </button>
                  {isOpen && (
                    <>
                      <div className="analysis" style={{ marginTop: 10 }}>
                        <div className="label">正确答案</div>
                        <RichText
                          text={
                            q.type === 'fill'
                              ? (q.blanks ?? []).map((b, i) => `第${i + 1}空：${b.join(' / ')}`).join('\n')
                              : q.type === 'essay'
                                ? (q.refAnswer ?? '')
                                : (q.answer ?? []).join('')
                          }
                          packId={q.packId}
                        />
                      </div>
                      {q.analysis && (
                        <div className="analysis">
                          <div className="label">解析</div>
                          <RichText text={q.analysis} packId={q.packId} />
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
