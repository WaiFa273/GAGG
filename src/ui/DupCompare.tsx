import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface DupCandidate {
  key: string;
  label: string;
  content: ReactNode;
  onDelete?: () => void;
  deleteLabel?: string;
}

/**
 * 疑似重复的「作业帮式」左右滑对比：
 * 顶部红条 + 横向序号条，下方每页一题，带便捷删除键。
 * 审查详情（AIRecord.DetailPanel）和题目编辑页（QuestionEdit）共用。
 */
export function DupCompare({
  self,
  candidates,
  onDeleteSelf,
  selfDeleteLabel = '删除本题',
  style,
}: {
  self: ReactNode;
  candidates: DupCandidate[];
  onDeleteSelf?: () => void;
  selfDeleteLabel?: string;
  style?: CSSProperties;
}) {
  const [tab, setTab] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const total = candidates.length;

  useEffect(() => {
    setTab(0);
    scroller.current?.scrollTo({ left: 0 });
  }, [total]);

  function select(i: number) {
    setTab(i);
    const el = scroller.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }
  function onScroll() {
    const el = scroller.current;
    if (!el || !el.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== tab) setTab(i);
  }

  return (
    <div className="dup-compare" style={style}>
      <div className="dup-banner">疑似重复 · {total} 道相似题，左右滑动对比</div>
      <div className="dup-tabs">
        <button className={`dup-tab ${tab === 0 ? 'active' : ''}`} onClick={() => select(0)}>
          本题
        </button>
        {candidates.map((c, i) => (
          <button
            key={c.key}
            className={`dup-tab ${tab === i + 1 ? 'active' : ''}`}
            onClick={() => select(i + 1)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="dup-pages" ref={scroller} onScroll={onScroll}>
        <div className="dup-page">
          {self}
          {onDeleteSelf && (
            <button className="btn danger block" onClick={onDeleteSelf}>
              {selfDeleteLabel}
            </button>
          )}
        </div>
        {candidates.map((c) => (
          <div className="dup-page" key={c.key}>
            {c.content}
            {c.onDelete && (
              <button className="btn danger block" onClick={c.onDelete}>
                {c.deleteLabel ?? '删除这道重复题'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
