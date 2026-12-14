import { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  dataUrlToBlob,
  fileToDataUrl,
  recognizeStream,
  type AICallResult,
  type AIPart,
  type AIQuestion,
} from '../core/ai';
import { db, getOrCreateDefaultGroup } from '../core/db';
import { QTYPE_LABEL, type QType } from '../core/types';

type Item = AIQuestion & { on: boolean };

export default function AIRecord() {
  const { packId = '' } = useParams();
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);

  const [images, setImages] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [usage, setUsage] = useState<AICallResult['usage']>();
  const [cost, setCost] = useState('');
  const [log, setLog] = useState('');

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setErr('');
    for (const f of Array.from(list)) {
      try {
        const url = await fileToDataUrl(f);
        setImages((prev) => [...prev, url]);
      } catch {
        setErr('有一张图片处理失败，已跳过');
      }
    }
  }

  async function run() {
    if (!images.length && !text.trim()) {
      setErr('先拍照/选图，或粘贴题目文本');
      return;
    }
    setBusy(true);
    setErr('');
    setItems([]);
    try {
      const parts: AIPart[] = [];
      for (const url of images) parts.push({ type: 'image', dataUrl: url });
      if (text.trim()) parts.push({ type: 'text', text: text.trim() });

      const r = await recognizeStream(parts, {
        onAdd: (q) => setItems((prev) => [...prev, { ...q, on: true }]),
        onFill: (index, field, value) =>
          setItems((prev) =>
            prev.map((it, i) => {
              if (i !== index) return it;
              const next = { ...it, [field]: value } as Item;
              if (['answer', 'analysis', 'refAnswer'].includes(field)) {
                next.aiFilled = [...new Set([...(it.aiFilled ?? []), field])];
              }
              return next;
            }),
          ),
        onDelete: (index) => setItems((prev) => prev.filter((_, i) => i !== index)),
        onText: (t) => setLog((prev) => (prev + t).slice(-300)),
      });
      setUsage(r.usage);
      if (r.usage) {
        // 谷时粗略估算：输入 1.5 元/百万、缓存 0.05、输出 4.5
        const cents =
          ((r.usage.prompt - r.usage.cached) * 1.5 + r.usage.cached * 0.05 + r.usage.completion * 4.5) / 1e6;
        setCost(cents < 0.01 ? '<0.01' : cents.toFixed(2));
      }
      if (!r.calls) {
        setErr('没有识别到题目。可能图片不是题目，或光线/清晰度不够');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    const chosen = items.filter((i) => i.on);
    if (!chosen.length) return;
    setBusy(true);
    try {
      const qs = await db.questions.where('packId').equals(packId).toArray();
      let seq = qs.reduce((m, x) => Math.max(m, x.seq), 0);
      const prefix = (
        qs[0]?.id.split('-')[0] ||
        packId.replace(/[^a-z0-9]/g, '').slice(0, 3) ||
        'q'
      ).toLowerCase();
      const used = new Set(qs.map((x) => x.id));

      // 依赖图的题：把这一批的第一张图挂上去（MVP，够用）
      let imgRef: string | null = null;
      if (chosen.some((c) => c.hasImage) && images[0]) {
        const name = `img/ai-${Date.now()}.jpg`;
        await db.images.put({ key: `${packId}:${name}`, packId, blob: dataUrlToBlob(images[0]) });
        imgRef = name;
      }

      const def = await getOrCreateDefaultGroup(packId);
      const newIds: string[] = [];

      for (const it of chosen) {
        seq += 1;
        let id = `${prefix}-${String(seq).padStart(4, '0')}`;
        while (used.has(id)) {
          seq += 1;
          id = `${prefix}-${String(seq).padStart(4, '0')}`;
        }
        used.add(id);

        const stem = it.hasImage && imgRef ? `${it.stem.trim()}\n\n![](${imgRef})` : it.stem.trim();
        await db.questions.put({
          id,
          packId,
          type: it.type as QType,
          course: packId,
          seq,
          stem,
          ...(it.options?.length ? { options: it.options } : {}),
          ...(it.answer?.length ? { answer: it.answer } : {}),
          ...(it.blanks?.length ? { blanks: it.blanks } : {}),
          ...(it.refAnswer ? { refAnswer: it.refAnswer } : {}),
          ...(it.analysis ? { analysis: it.analysis } : {}),
          ...(it.chapter ? { chapter: it.chapter } : {}),
        });
        newIds.push(id);
      }

      def.questionIds.push(...newIds);
      def.updatedAt = Date.now();
      await db.groups.put(def);

      const p = await db.packs.get(packId);
      if (p) {
        const total = await db.questions.where('packId').equals(packId).count();
        await db.packs.put({ ...p, count: total });
      }

      setItems([]);
      setImages([]);
      setText('');
      nav(`/course/${packId}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const chosenCount = items.filter((i) => i.on).length;

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}>
          ‹
        </button>
        <h1 style={{ fontSize: 17 }}>AI 录入</h1>
        <span className="sub">{items.length ? `识别到 ${items.length} 题` : '拍照或粘贴'}</span>
      </header>

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span style={{ fontWeight: 600 }}>素材</span>
          <button
            className="btn ghost"
            style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
            onClick={() => fileRef.current?.click()}
          >
            ＋ 添加图片
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {images.length > 0 && (
          <div className="ai-thumbs">
            {images.map((url, i) => (
              <div key={i} className="ai-thumb">
                <img src={url} alt={`第 ${i + 1} 张`} />
                <button
                  onClick={() => setImages((prev) => prev.filter((_, x) => x !== i))}
                  aria-label="移除"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          className="blank-input"
          style={{ minHeight: 90, marginTop: images.length ? 10 : 0, resize: 'vertical', lineHeight: 1.7 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="也可以直接粘贴题目文本（文字题比拍照更准、更便宜）"
        />

        <button className="btn primary block" style={{ marginTop: 10 }} onClick={run} disabled={busy}>
          {busy ? `识别中…${items.length ? ` 已 ${items.length} 题` : ''}` : '开始识别'}
        </button>

        {log && <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12, whiteSpace: 'pre-wrap' }}>{log}</p>}

        {err && (
          <p style={{ color: 'var(--bad)', marginBottom: 0, marginTop: 8, fontSize: 12.5, lineHeight: 1.6 }}>{err}</p>
        )}

        {usage && (
          <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12 }}>
            token {usage.prompt}（缓存 {usage.cached}）／{usage.completion} · 约 ¥{cost}
          </p>
        )}
      </div>

      {items.length > 0 && (
        <>
          <div className="row between" style={{ margin: '16px 0 8px' }}>
            <div style={{ fontWeight: 650 }}>待确认（{chosenCount}/{items.length}）</div>
            <button
              className="btn ghost"
              style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
              onClick={() =>
                setItems((prev) => prev.map((i) => ({ ...i, on: chosenCount !== prev.length })))
              }
            >
              {chosenCount === items.length ? '全不选' : '全选'}
            </button>
          </div>

          {items.map((it, idx) => (
            <div key={idx} className={`card ai-item ${it.on ? '' : 'off'}`}>
              <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={it.on}
                  onChange={() => setItems((prev) => prev.map((x, i) => (i === idx ? { ...x, on: !x.on } : x)))}
                  style={{ marginTop: 3, width: 18, height: 18, accentColor: 'var(--primary)' }}
                />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                    <span className="chip">{QTYPE_LABEL[it.type] ?? it.type}</span>
                    {it.hasImage && <span className="chip warn">带图</span>}
                    {it.chapter && <span className="muted">{it.chapter}</span>}
                  </div>
                  <div className="ai-stem">{it.stem}</div>

                  {it.answer?.length ? (
                    <div className="ai-line">
                      <span className="muted">答案</span>
                      <span>{it.answer.join(' / ')}</span>
                      {it.aiFilled?.includes('answer') && <em className="ai-tag">AI 生成</em>}
                    </div>
                  ) : null}

                  {it.analysis ? (
                    <div className="ai-line">
                      <span className="muted">解析</span>
                      <span className="ai-clamp">{it.analysis}</span>
                      {it.aiFilled?.includes('analysis') && <em className="ai-tag">AI 生成</em>}
                    </div>
                  ) : null}
                </div>
                <button
                  className="icon-btn"
                  style={{ width: 30, height: 30, fontSize: 15 }}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </div>
            </div>
          ))}

          <button className="btn primary block" style={{ marginTop: 12 }} onClick={commit} disabled={busy || !chosenCount}>
            {busy ? '写入中…' : `入库 ${chosenCount} 题`}
          </button>
          <p className="muted" style={{ textAlign: 'center', marginTop: 8, fontSize: 12, marginBottom: 24 }}>
            入库后进入默认分组，之后可以在题目里点 ✎ 修改
          </p>
        </>
      )}
    </div>
  );
}
