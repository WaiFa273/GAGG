import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  DEFAULT_GROUP_TITLE,
  buildGroups,
  courseProgress,
  db,
  deleteGroup,
  effectiveGroupSize,
  getOrCreateDefaultGroup,
  moveQuestionToGroup,
  type GroupInfo,
} from '../core/db';
import { resetGroupProgress } from '../core/session';
import type { Pack } from '../core/types';

type Progress = Awaited<ReturnType<typeof courseProgress>>;

export default function Course() {
  const { packId = '' } = useParams();
  const nav = useNavigate();
  const [pack, setPack] = useState<Pack | null>(null);
  const [groups, setGroups] = useState<GroupInfo[]>([]);
  const [summary, setSummary] = useState<Progress | null>(null);
  const [onlyUnseen, setOnlyUnseen] = useState(false);
  const [size, setSize] = useState(50);
  const [openNo, setOpenNo] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      const p = await db.packs.get(packId);
      if (!alive) return;
      setPack(p ?? null);
      if (!p) return;
      const gs = await effectiveGroupSize(p);
      setSize(gs);
      const g = await buildGroups(packId, gs, { onlyUnseen });
      const s = await courseProgress(packId);
      if (!alive) return;
      setGroups(g);
      setSummary(s);
    })();
    return () => {
      alive = false;
    };
  }, [packId, onlyUnseen, tick]);

  async function handleReset(g: GroupInfo) {
    const ok = window.confirm(
      `重置「${g.label}」的作答进度？\n\n` +
        `· 本组的作答记录、正确率会清空，可以重新从头练\n` +
        `· 错题池、收藏不受影响`,
    );
    if (!ok) return;
    await resetGroupProgress(packId, g.questionIds, g.groupId);
    setTick((v) => v + 1);
  }

  async function handleRemoveGroup(g: GroupInfo) {
    if (g.label === DEFAULT_GROUP_TITLE) return;
    const body = g.questionIds.length
      ? `其中 ${g.questionIds.length} 道题会移入「${DEFAULT_GROUP_TITLE}」，题目不会丢失。`
      : '这是一个空分组。';
    if (!window.confirm(`删除「${g.label}」？\n\n${body}`)) return;
    if (g.questionIds.length) {
      const def = await getOrCreateDefaultGroup(packId);
      for (const qid of [...g.questionIds]) {
        await moveQuestionToGroup(packId, qid, def.id!);
      }
    }
    await deleteGroup(g.groupId);
    setOpenNo(null);
    setTick((v) => v + 1);
  }

  if (!pack) {
    return (
      <div className="empty">
        <p>题库不存在，可能已被移除</p>
        <button className="btn" onClick={() => nav('/')}>
          返回题库
        </button>
      </div>
    );
  }

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav('/')}>
          ‹
        </button>
        <h1 style={{ fontSize: 17 }}>{pack.title}</h1>
        <span className="sub">{pack.count} 题</span>
        <button
          className="icon-btn"
          title="题库设置"
          onClick={() => nav(`/pack/${packId}/settings`)}
        >
          ⋯
        </button>
      </header>

      {summary && (
        <div className="card">
          <div className="stat-row">
            <div>
              <div className="muted">已做 / 总题</div>
              <div className="mono-num" style={{ fontSize: 20, fontWeight: 700 }}>
                {summary.seen} / {summary.total}
              </div>
            </div>
            <div>
              <div className="muted">正确率</div>
              <div className="mono-num" style={{ fontSize: 20, fontWeight: 700, color: 'var(--primary)' }}>
                {summary.accuracy ? `${Math.round(summary.accuracy * 100)}%` : '—'}
              </div>
            </div>
            <div>
              <div className="muted">待复习错题</div>
              <div className="mono-num" style={{ fontSize: 20, fontWeight: 700, color: 'var(--bad)' }}>
                {summary.wrong}
              </div>
            </div>
          </div>
          <div className="bar">
            <i style={{ width: `${summary.total ? (summary.seen / summary.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      <div className="row between" style={{ margin: '18px 0 10px' }}>
        <div style={{ fontWeight: 650 }}>分组练习（每 {size} 题）</div>
        <button
          className="btn ghost"
          style={{ minHeight: 36, padding: '0 12px', fontSize: 13 }}
          onClick={() => setOnlyUnseen((v) => !v)}
        >
          {onlyUnseen ? '显示全部' : '只看未做'}
        </button>
      </div>

      {groups.length === 0 && (
        <div className="empty">
          <p>{onlyUnseen ? '没有未做过的题了' : '这个题库还没有题目'}</p>
        </div>
      )}

      <div className="group-grid">
        {groups.map((g) => {
          const status = g.finished
            ? `已完成 · ${g.done ? Math.round((g.correct / g.done) * 100) : 0}%`
            : g.done > 0
              ? `进行中 ${g.done}/${g.questionIds.length}`
              : `未开始 · ${g.questionIds.length} 题`;
          const started = g.done > 0 || g.finished;
          const open = openNo === g.no;
          return (
            <div key={g.no} className={`group-card ${open ? 'open' : ''}`}>
              <div className={`group-item ${g.finished ? 'done' : ''}`}>
                <div className="group-row">
                  <button className="group-main" onClick={() => nav(`/practice/${packId}/${g.no}`)}>
                    <span className="no">{g.no}</span>
                    <span className="grow">
                      <div className="title">{g.label}</div>
                      <div className="muted">
                        第 {g.no} 组 · {g.startSeq === g.endSeq ? `第 ${g.startSeq} 题` : `第 ${g.startSeq}–${g.endSeq} 题`} · {status}
                      </div>
                    </span>
                  </button>
                  <button
                    className={`group-more ${open ? 'open' : ''}`}
                    aria-label="更多操作"
                    onClick={() => setOpenNo(open ? null : g.no)}
                  >
                    <span className="chev">›</span>
                  </button>
                </div>
              </div>

              {open && (
                <div className="group-drawer">
                  <div className="group-actions">
                    <button onClick={() => nav(`/practice/${packId}/${g.no}`)}>顺</button>
                    <button onClick={() => nav(`/recite/${packId}/${g.no}`)}>背</button>
                    <button onClick={() => nav(`/pack/${packId}/settings`)}>✎</button>
                    <button onClick={() => nav(`/practice/${packId}/${g.no}?sheet=1`)}>答题卡</button>
                    {started && <button onClick={() => handleReset(g)}>↺</button>}
                    {g.label !== DEFAULT_GROUP_TITLE && (
                      <button className="danger" onClick={() => handleRemoveGroup(g)}>
                        删
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
