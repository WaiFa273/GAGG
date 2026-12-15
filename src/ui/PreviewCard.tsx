import { RichText } from './RichText';

export interface PreviewQ {
  stem: string;
  options?: { k: string; v: string }[];
  answer?: string[];
  blanks?: string[][];
  refAnswer?: string;
  analysis?: string;
}

/** 题目只读预览卡（LaTeX + 图片 + 答案高亮），对比视图 / 编辑预览通用 */
export function PreviewCard({
  q,
  packId = '',
  imgUrls,
}: {
  q: PreviewQ;
  packId?: string;
  /** 题图：待入库题的裁剪图 / 手动上传图（pack 题的图在 stem 里用 ![]() 引用） */
  imgUrls?: string[];
}) {
  const imgs = (imgUrls ?? []).filter(Boolean);
  return (
    <div className="card">
      <RichText text={q.stem} packId={packId} className="q-stem" />
      {imgs.map((u, i) => (
        <div className="ai-preview-img" key={`pv-${i}`}>
          <img src={u} alt="" />
        </div>
      ))}
      {q.options?.length ? (
        <div className="options" style={{ marginTop: 10 }}>
          {q.options.map((o) => (
            <div key={o.k} className="ai-opt">
              <b>{o.k}</b>
              <RichText text={o.v} packId={packId} />
            </div>
          ))}
        </div>
      ) : null}
      <div className="ai-answer">
        <span className="ai-answer-label">答案</span>
        <span className="ai-answer-body">
          {q.answer?.length ? (
            <RichText text={q.answer.join(' / ')} packId={packId} />
          ) : q.blanks?.length ? (
            <span>
              {q.blanks.map((b, i) => (
                <span key={i}>
                  {i > 0 ? ' / ' : ''}
                  <RichText text={b.join(' 或 ')} packId={packId} />
                </span>
              ))}
            </span>
          ) : q.refAnswer ? (
            <RichText text={q.refAnswer.slice(0, 200) + (q.refAnswer.length > 200 ? '…' : '')} packId={packId} />
          ) : (
            <span className="muted">（待设置）</span>
          )}
        </span>
      </div>
      {q.refAnswer ? (
        <div className="ai-line">
          <span className="muted">解答</span>
          <RichText text={q.refAnswer} packId={packId} />
        </div>
      ) : null}
      {q.analysis ? (
        <div className="ai-line">
          <span className="muted">解析</span>
          <RichText text={q.analysis} packId={packId} />
        </div>
      ) : null}
    </div>
  );
}
