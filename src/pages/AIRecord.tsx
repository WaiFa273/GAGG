import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  dataUrlToBlob,
  fileToDataUrl,
  refineQuestion,
  recognizeStream,
  type AICallResult,
  type AIPart,
  type AIQuestion,
} from '../core/ai';
import { db, getOrCreateDefaultGroup, groupLabel, sortGroups, DEFAULT_GROUP_TITLE } from '../core/db';
import { findDuplicates, type DupResult } from '../core/dedup';
import { DIFF_LABEL, QTYPE_LABEL, type QType, type Question, type Group } from '../core/types';
import { RichText } from '../ui/RichText';
import { PreviewCard } from '../ui/PreviewCard';

type Item = AIQuestion & { on: boolean; extraImages?: string[] };

/** AI 写的分组名可能是已有分组名的缩写/字数差不多，做一次宽松匹配 */
function matchGroupLabel(want: string, labels: string[]): string {
  const w = want.trim();
  if (!w) return want;
  if (labels.includes(w)) return w;
  const hit = labels.find((l) => l.includes(w) || w.includes(l));
  return hit ?? want;
}

/** 按归一化坐标 [x,y,w,h] 从原图裁剪 */
async function cropImage(dataUrl: string, box: number[]): Promise<Blob> {
  const blob = await (await fetch(dataUrl)).blob();
  const img = await createImageBitmap(blob);
  const [x, y, w, h] = box;
  const sx = Math.max(0, Math.min(1, x)) * img.width;
  const sy = Math.max(0, Math.min(1, y)) * img.height;
  const sw = Math.max(0.02, Math.min(1 - sx / img.width, w)) * img.width;
  const sh = Math.max(0.02, Math.min(1 - sy / img.height, h)) * img.height;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw));
  canvas.height = Math.max(1, Math.round(sh));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法裁剪图片');
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  img.close?.();

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('裁剪失败'))), 'image/jpeg', 0.9),
  );
}

async function cropDataUrl(dataUrl: string, box: number[]): Promise<string> {
  const blob = await cropImage(dataUrl, box);
  return new Promise<string>((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(new Error('读取裁剪图失败'));
    fr.readAsDataURL(blob);
  });
}

/** 顺时针旋转 90°（dataURL → dataURL） */
async function rotateDataUrl(dataUrl: string): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const img = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = img.height;
  canvas.height = img.width;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法旋转图片');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  img.close?.();
  return canvas.toDataURL('image/jpeg', 0.85);
}

export default function AIRecord() {
  const { packId = '' } = useParams();
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);

  const [stage, setStage] = useState<'edit' | 'run'>('edit');
  const [images, setImages] = useState<string[]>([]);
  const [text, setText] = useState('');

  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [usage, setUsage] = useState<AICallResult['usage']>();
  const [cost, setCost] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);

  const [full, setFull] = useState(false);
  const [multi, setMulti] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detailIdx, setDetailIdx] = useState<number | null>(null);
  const [committing, setCommitting] = useState(false);
  const [packQs, setPackQs] = useState<Question[]>([]);
  const [groupLabels, setGroupLabels] = useState<string[]>([]);

  // 题库已有题（去重对比用）与分组名（AI 建议分组用），只在进入页面时读一次
  useEffect(() => {
    let alive = true;
    void (async () => {
      const qs = await db.questions.where('packId').equals(packId).toArray();
      const gs = await db.groups.where('packId').equals(packId).toArray();
      if (!alive) return;
      setPackQs(qs);
      const byId = new Map(qs.map((q) => [q.id, q]));
      setGroupLabels(sortGroups(gs).map((g) => groupLabel(g, byId)));
    })();
    return () => {
      alive = false;
    };
  }, [packId]);

  // 疑似重复检测（纯算法）
  const dups = useMemo(
    () => findDuplicates(items.map((it) => it.stem), packQs),
    [items, packQs],
  );

  /* ---------- 素材 ---------- */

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

  /* ---------- 阶段一：发给 AI ---------- */

  async function run() {
    if (!images.length && !text.trim()) {
      setErr('先拍照/选图，或粘贴题目文本');
      return;
    }
    setStage('run');
    setBusy(true);
    setErr('');
    setItems([]);
    setLog([]);
    setReason('');
    setFull(false);
    setDone(false);

    const parts: AIPart[] = [];
    for (const url of images) parts.push({ type: 'image', dataUrl: url });
    if (text.trim()) parts.push({ type: 'text', text: text.trim() });

    try {
      const t0 = Date.now();
      setLog(['开始识别…']);
      const r = await recognizeStream(parts, {
        onAdd: (q) => {
          const g = q.group ? matchGroupLabel(q.group, groupLabels) : q.group;
          setItems((prev) => [...prev, { ...q, group: g, on: true }]);
          setLog((prev) => [
            ...prev.slice(-30),
            `+${((Date.now() - t0) / 1000).toFixed(1)}s 添加：${q.stem.slice(0, 24)}…`,
          ]);
        },
        onFill: (index, field, value) => {
          updateFieldByIndex(index, field, value);
          setLog((prev) => [...prev.slice(-30), `修改 #${index} 的 ${field}`]);
        },
        onDelete: (index) => {
          setItems((prev) => prev.filter((_, i) => i !== index));
          setLog((prev) => [...prev.slice(-30), `删除 #${index}`]);
        },
        onText: (t) => {
          if (t.trim()) setLog((prev) => [...prev.slice(-30), t.trim().slice(0, 80)]);
        },
        onReason: (t) => {
          setReason((prev) => (prev + t).slice(-3000));
        },
      }, undefined, groupLabels);
      setUsage(r.usage);
      if (r.usage) {
        const cents =
          ((r.usage.prompt - r.usage.cached) * 1.5 + r.usage.cached * 0.05 + r.usage.completion * 4.5) / 1e6;
        setCost(cents < 0.01 ? '<0.01' : cents.toFixed(2));
      }
      setLog((prev) => [...prev, `完成 · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${r.calls} 次调用`]);
      if (!r.calls) setErr('没有识别到题目');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function updateFieldByIndex(index: number, field: string, value: unknown) {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== index) return it;
        const next = { ...it, [field]: value } as Item;
        if (['answer', 'analysis', 'refAnswer'].includes(field)) {
          next.aiFilled = [...new Set([...(it.aiFilled ?? []), field])];
        }
        return next;
      }),
    );
  }

  function updateFieldsByIndex(index: number, p: Partial<Item>) {
    setItems((prev) => prev.map((it, i) => (i === index ? ({ ...it, ...p } as Item) : it)));
  }

  /* ---------- 重复题便捷删除 ---------- */

  function deleteBatchItem(index: number) {
    setItems((prev) => prev.filter((_, i) => i !== index));
    setSelected((prev) => {
      const next = new Set<number>();
      prev.forEach((i) => {
        if (i === index) return;
        next.add(i > index ? i - 1 : i);
      });
      return next;
    });
    setDetailIdx((prev) => {
      if (prev === null) return prev;
      if (prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
  }

  async function deletePackQuestion(id: string) {
    try {
      await db.questions.delete(id);
      const gs = await db.groups.where('packId').equals(packId).toArray();
      for (const g of gs) {
        if (g.questionIds.includes(id)) {
          g.questionIds = g.questionIds.filter((x) => x !== id);
          g.updatedAt = Date.now();
          await db.groups.put(g);
        }
      }
      await db.stats.delete(id);
      setPackQs((prev) => prev.filter((q) => q.id !== id));
      const p = await db.packs.get(packId);
      if (p) {
        const total = await db.questions.where('packId').equals(packId).count();
        await db.packs.put({ ...p, count: total });
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  /* ---------- 面板拖拽 ---------- */

  const drag = useRef<{ y: number } | null>(null);
  function handleDown(e: React.TouchEvent) {
    drag.current = { y: e.touches[0].clientY };
  }
  function handleUp(e: React.TouchEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const dy = e.changedTouches[0].clientY - d.y;
    if (dy < -40) setFull(true);
    else if (dy > 40) setFull(false);
  }

  /* ---------- 列表下拉收起（滚到顶后继续下拉） ---------- */
  const listTouch = useRef<{ y: number } | null>(null);
  function onListDown(e: React.TouchEvent) {
    listTouch.current = { y: e.touches[0].clientY };
  }
  function onListMove(e: React.TouchEvent) {
    const t = listTouch.current;
    if (!t || !full) return;
    const el = e.currentTarget as HTMLElement;
    if (el.scrollTop > 0) {
      listTouch.current = null;
      return;
    }
    if (e.touches[0].clientY - t.y > 70) {
      setFull(false);
      listTouch.current = null;
    }
  }

  /* ---------- 多选 ---------- */

  function toggleSel(i: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  function exitMulti() {
    setMulti(false);
    setSelected(new Set());
  }

  /* ---------- 入库 ---------- */

  async function commit() {
    const indexes = multi ? [...selected].sort((a, b) => a - b) : items.map((_, i) => i);
    const chosen = indexes.map((i) => items[i]).filter(Boolean);
    if (!chosen.length || committing) return;
    setCommitting(true);
    setErr('');
    try {
      const qs = await db.questions.where('packId').equals(packId).toArray();
      let seq = qs.reduce((m, x) => Math.max(m, x.seq), 0);
      const prefix = (
        qs[0]?.id.split('-')[0] || packId.replace(/[^a-z0-9]/g, '').slice(0, 3) || 'q'
      ).toLowerCase();
      const used = new Set(qs.map((x) => x.id));

      const def = await getOrCreateDefaultGroup(packId);
      const gs0 = await db.groups.where('packId').equals(packId).toArray();
      const byId0 = new Map(qs.map((q) => [q.id, q]));
      const labelMap = new Map<string, Group>();
      for (const g of gs0) labelMap.set(groupLabel(g, byId0), g);
      let maxGroupNo = gs0.reduce((m, g) => Math.max(m, g.groupNo), 0);
      const touched = new Set<Group>();
      const imgCache = new Map<string, string>();
      let manSeq = 0;

      for (const it of chosen) {
        seq += 1;
        let id = `${prefix}-${String(seq).padStart(4, '0')}`;
        while (used.has(id)) {
          seq += 1;
          id = `${prefix}-${String(seq).padStart(4, '0')}`;
        }
        used.add(id);

        let stem = it.stem.trim();

        // 带图题：按框从所属那张图裁剪（imageIndex 缺省为第 0 张）
        const srcIdx = Number.isInteger(it.imageIndex) && (it.imageIndex as number) >= 0 ? (it.imageIndex as number) : 0;
        const srcUrl = images[srcIdx] ?? images[0];
        if (it.hasImage && srcUrl) {
          const box = it.imageBox && it.imageBox.length === 4 ? it.imageBox : [0, 0, 1, 1];
          const key = `${srcIdx}|${JSON.stringify(box)}`;
          let imgName = imgCache.get(key);
          if (!imgName) {
            imgName = `img/ai-${Date.now()}-${imgCache.size}.jpg`;
            const blob = it.imageBox?.length === 4 ? await cropImage(srcUrl, box) : dataUrlToBlob(srcUrl);
            await db.images.put({ key: `${packId}:${imgName}`, packId, blob });
            imgCache.set(key, imgName);
          }
          stem = `${stem}\n\n![](${imgName})`;
        }

        // 手动添加的图片：原样入库，多张都挂到题干
        if (it.extraImages?.length) {
          for (const url of it.extraImages) {
            manSeq += 1;
            const manName = `img/man-${Date.now()}-${manSeq}.jpg`;
            await db.images.put({ key: `${packId}:${manName}`, packId, blob: dataUrlToBlob(url) });
            stem = `${stem}\n\n![](${manName})`;
          }
        }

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
          ...(it.difficulty ? { difficulty: it.difficulty } : {}),
        });

        // 归组：AI 建议/用户选的分组；没有就进默认分组；不认识的名字 = 新建分组
        let target: Group = def;
        const want = (it.group ?? '').trim();
        if (want && want !== DEFAULT_GROUP_TITLE) {
          let g = labelMap.get(want);
          if (!g) {
            const hitLabel = [...labelMap.keys()].find((l) => l.includes(want) || want.includes(l));
            if (hitLabel) g = labelMap.get(hitLabel);
          }
          if (!g) {
            maxGroupNo += 1;
            const ng: Group = { packId, groupNo: maxGroupNo, questionIds: [], title: want, createdAt: Date.now() };
            ng.id = await db.groups.add(ng);
            labelMap.set(want, ng);
            g = ng;
          }
          target = g;
        }
        target.questionIds.push(id);
        target.updatedAt = Date.now();
        touched.add(target);
      }

      for (const g of touched) {
        await db.groups.put(g);
      }

      const p = await db.packs.get(packId);
      if (p) {
        const total = await db.questions.where('packId').equals(packId).count();
        await db.packs.put({ ...p, count: total });
      }

      setItems((prev) => prev.filter((_, i) => !indexes.includes(i)));
      setSelected(new Set());
      if (multi) setMulti(false);

      if (items.length - indexes.length === 0 && !busy) setDone(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setCommitting(false);
    }
  }

  // AI 结束且列表清空 = 本次录入结束（包括用户手动删空的情况）
  useEffect(() => {
    if (stage === 'run' && !busy && !done && items.length === 0 && log.length > 0) {
      setDone(true);
    }
  }, [stage, busy, done, items.length, log.length]);

  function exitAndReset() {
    setStage('edit');
    setImages([]);
    setText('');
    setItems([]);
    setLog([]);
    setReason('');
    setUsage(undefined);
    setCost('');
    setErr('');
    setDone(false);
    setFull(false);
    setMulti(false);
    setSelected(new Set());
    setDetailIdx(null);
  }

  /* ================= 渲染 ================= */

  if (stage === 'edit') {
    return (
      <div>
        <header className="topbar">
          <button className="icon-btn" onClick={() => nav(-1)}>
            ‹
          </button>
          <h1 style={{ fontSize: 17 }}>AI 录入</h1>
          <span className="sub">1 / 3 素材</span>
        </header>

        <div className="card">
          <div className="row between" style={{ marginBottom: 8 }}>
            <span style={{ fontWeight: 600 }}>图片</span>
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
          {images.length ? (
            <div className="ai-thumbs">
              {images.map((url, i) => (
                <div key={i} className="ai-thumb">
                  <img src={url} alt={`第 ${i + 1} 张`} />
                  <button className="rot" onClick={async () => {
                    try {
                      const next = await rotateDataUrl(url);
                      setImages((prev) => prev.map((u, x) => (x === i ? next : u)));
                    } catch {
                      setErr('旋转失败');
                    }
                  }} aria-label="顺时针旋转 90 度">↻</button>
                  <button onClick={() => setImages((prev) => prev.filter((_, x) => x !== i))}>×</button>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              可拍多张，也可以下面直接粘贴文本；两者可以混合
            </p>
          )}

          <textarea
            className="blank-input"
            style={{ minHeight: 100, marginTop: 12, resize: 'vertical', lineHeight: 1.7 }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="粘贴题目文本（文字比拍照更准、更便宜）"
          />

          {err && (
            <p style={{ color: 'var(--bad)', marginBottom: 0, marginTop: 8, fontSize: 12.5 }}>{err}</p>
          )}

          <button className="btn primary block" style={{ marginTop: 14 }} onClick={run}>
            发给 AI
          </button>
        </div>
      </div>
    );
  }

  /* ---------- 阶段二 / 三 ---------- */

  const restCount = items.length;
  const selCount = selected.size;
  const canCommit = multi ? selCount > 0 : restCount > 0;

  return (
    <div className="ai-stage">
      <header className="topbar">
        <button
          className="icon-btn"
          onClick={() => {
            if (busy) return;
            setStage('edit');
          }}
        >
          ‹
        </button>
        <h1 style={{ fontSize: 16 }}>AI 识别</h1>
        <span className="sub">{busy ? '处理中…' : '已完成'}</span>
      </header>

      {reason && (
        <div className="ai-reason">
          <div className="ai-reason-title">思考过程</div>
          <div className="ai-reason-text">{reason}</div>
        </div>
      )}

      <div className="ai-log">
        {log.map((l, i) => (
          <div key={i} className={l.startsWith('+') ? 'line add' : 'line'}>
            {l}
          </div>
        ))}
        {busy && (
          <div className="line pulse">
            <span className="dot" />
            <span className="dot" />
            <span className="dot" />
          </div>
        )}
        {err && <div className="line err">{err}</div>}
        {usage && (
          <div className="line muted">
            token {usage.prompt}（缓存 {usage.cached}）／{usage.completion} · 约 ¥{cost}
          </div>
        )}
      </div>

      <div className={`ai-sheet ${full ? 'full' : ''}`}>
        <div
          className="ai-handle"
          onTouchStart={handleDown}
          onTouchEnd={handleUp}
          onClick={() => setFull((v) => !v)}
        >
          <span />
        </div>

        <div className="ai-sheet-head">
          <div className="row between">
            <div style={{ fontWeight: 650 }}>
              {done ? '本次录入完成' : busy ? '待确认（AI 还在跑）' : `待确认（${restCount}）`}
            </div>
            {!done && restCount > 0 && multi && (
              <button
                className="btn ghost"
                style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
                onClick={() => {
                  if (selCount === restCount) setSelected(new Set());
                  else setSelected(new Set(items.map((_, i) => i)));
                }}
              >
                {selCount === restCount ? '全不选' : '全选'}
              </button>
            )}
          </div>
        </div>

        <div
          className="ai-sheet-list"
          onTouchStart={onListDown}
          onTouchMove={onListMove}
          onTouchEnd={() => (listTouch.current = null)}
        >
          {done ? (
            <div className="empty">
              <p>全部处理完毕</p>
              <p className="muted" style={{ fontSize: 13 }}>
                本次录入结束
              </p>
            </div>
          ) : restCount === 0 ? (
            <div className="empty">
              <p className="muted">{busy ? 'AI 还在识别，请稍候…' : '没有识别到题目'}</p>
            </div>
          ) : (
            items.map((it, i) => (
              <div key={i} className={`ai-row ${multi && selected.has(i) ? 'sel' : ''}`}>
                {multi && (
                  <button className="ai-check" onClick={() => toggleSel(i)} aria-label="选择">
                    {selected.has(i) ? '✓' : ''}
                  </button>
                )}
                <button
                  className="ai-row-main"
                  onClick={() => {
                    if (!full) {
                      setFull(true);
                      return;
                    }
                    setDetailIdx(i);
                  }}
                >
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                    <span className="chip">{QTYPE_LABEL[it.type] ?? it.type}</span>
                    {it.hasImage && <span className="chip warn">带图</span>}
                    {dups[i] && (dups[i].pack.length > 0 || dups[i].batch.length > 0) && (
                      <span className="chip danger">疑似重复</span>
                    )}
                    {it.chapter && <span className="muted">{it.chapter}</span>}
                    {it.difficulty ? <span className="muted">{DIFF_LABEL[it.difficulty]}</span> : null}
                    {it.group && <span className="muted">{it.group}</span>}
                  </div>
                  <div className="ai-stem clamp2">{it.stem}</div>
                </button>
                <button
                  className="icon-btn"
                  style={{ width: 32, height: 32, fontSize: 15 }}
                  onClick={() => setItems((prev) => prev.filter((_, x) => x !== i))}
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>

        <div className="ai-sheet-bar">
          {done ? (
            <button className="btn primary grow" onClick={exitAndReset}>
              退出本次录入
            </button>
          ) : (
            <>
              <button
                className={`btn ${multi ? 'active' : 'ghost'}`}
                onClick={() => (multi ? exitMulti() : setMulti(true))}
              >
                {multi ? '多选 ✓' : '多选'}
              </button>
              <button className="btn primary grow" onClick={commit} disabled={!canCommit || committing}>
                {committing
                  ? '入库中…'
                  : multi
                    ? `批量入库（${selCount}/${restCount}）`
                    : restCount
                      ? `批量入库（${restCount}）`
                      : '批量入库'}
              </button>
            </>
          )}
        </div>
      </div>

      {detailIdx !== null && items[detailIdx] && (
        <DetailPanel
          item={items[detailIdx]}
          images={images}
          items={items}
          packId={packId}
          groupLabels={groupLabels}
          dup={dups[detailIdx]}
          onClose={() => setDetailIdx(null)}
          onPatch={(p) => updateFieldsByIndex(detailIdx, p)}
          onDeleteSelf={() => deleteBatchItem(detailIdx)}
          onDeleteBatch={deleteBatchItem}
          onDeletePack={deletePackQuestion}
        />
      )}
    </div>
  );
}

/* ================= 详情 ================= */

function DetailPanel({
  item,
  images,
  items,
  packId,
  groupLabels,
  dup,
  onClose,
  onPatch,
  onDeleteSelf,
  onDeleteBatch,
  onDeletePack,
}: {
  item: Item;
  images: string[];
  items: Item[];
  packId: string;
  groupLabels: string[];
  dup?: DupResult<Question>;
  onClose: () => void;
  onPatch: (p: Partial<Item>) => void;
  onDeleteSelf: () => void;
  onDeleteBatch: (index: number) => void;
  onDeletePack: (id: string) => void;
}) {
  const sourceImage = images[item.imageIndex ?? 0] ?? images[0];
  // 默认预览：进来先看对不对，要改再点「编辑」
  const [preview, setPreview] = useState(true);
  const [cropUrl, setCropUrl] = useState('');
  const dupTotal = dup ? dup.pack.length + dup.batch.length : 0;
  const showCompare = preview && dupTotal > 0;
  const [dupTab, setDupTab] = useState(0);
  const dupScroller = useRef<HTMLDivElement>(null);
  const extraRef = useRef<HTMLInputElement>(null);
  const [fbOpen, setFbOpen] = useState(false);
  const [fbText, setFbText] = useState('');
  const [fbImage, setFbImage] = useState<string | undefined>();
  const [fbReason, setFbReason] = useState('');
  const [fbBusy, setFbBusy] = useState(false);
  const [fbErr, setFbErr] = useState('');
  const imgRef = useRef<HTMLInputElement>(null);
  const imgCardRef = useRef<HTMLDivElement>(null);
  const [scrollToImg, setScrollToImg] = useState(false);

  useEffect(() => {
    if (scrollToImg && !preview) {
      imgCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setScrollToImg(false);
    }
  }, [scrollToImg, preview]);

  // 预览里的图：按 imageBox 裁一份（没有框就用原图）
  useEffect(() => {
    let alive = true;
    if (item.hasImage && sourceImage && item.imageBox?.length === 4) {
      void cropDataUrl(sourceImage, item.imageBox)
        .then((u) => {
          if (alive) setCropUrl(u);
        })
        .catch(() => {});
    } else if (item.hasImage && sourceImage) {
      setCropUrl(sourceImage);
    } else {
      setCropUrl('');
    }
    return () => {
      alive = false;
    };
  }, [item.hasImage, item.imageBox, sourceImage]);

  // 重复候选变了（删除后）：回到第一页
  useEffect(() => {
    setDupTab(0);
    dupScroller.current?.scrollTo({ left: 0 });
  }, [dupTotal]);

  function selectDup(i: number) {
    setDupTab(i);
    const el = dupScroller.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }
  function onDupScroll() {
    const el = dupScroller.current;
    if (!el || !el.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== dupTab) setDupTab(i);
  }

  function changeType(t: QType) {
    const p: Partial<Item> = { type: t };
    if ((t === 'single' || t === 'multi') && !item.options?.length) {
      p.options = [
        { k: 'A', v: '' },
        { k: 'B', v: '' },
        { k: 'C', v: '' },
        { k: 'D', v: '' },
      ];
    }
    if (t === 'fill' && !item.blanks?.length) p.blanks = [['']];
    if (t === 'essay' && item.refAnswer === undefined) p.refAnswer = '';
    onPatch(p);
  }

  async function sendFeedback() {
    if (fbBusy) return;
    setFbBusy(true);
    setFbErr('');
    try {
      // 附图一律只发裁剪后的那块：新附的图用新框，否则用本题的框
      let sendImg: string | undefined;
      const box = item.imageBox && item.imageBox.length === 4 ? item.imageBox : null;
      if (fbImage) {
        sendImg = box ? await cropDataUrl(fbImage, box) : fbImage;
      } else if (item.hasImage && sourceImage) {
        sendImg = box ? await cropDataUrl(sourceImage, box) : sourceImage;
      }
      await refineQuestion(
        item,
        fbText.trim(),
        sendImg,
        {
          onFill: (field, value) => onPatch({ [field]: value } as Partial<Item>),
          onReason: (t) => setFbReason((prev) => (prev + t).slice(-2000)),
        },
        `fb-${Date.now()}`,
      );
      setFbText('');
      setFbImage(undefined);
      setFbReason('');
      setFbOpen(false);
    } catch (e) {
      setFbErr(e instanceof Error ? e.message : String(e));
    } finally {
      setFbBusy(false);
    }
  }

  return (
    <div className="ai-detail">
      <header className="topbar">
        <button className="icon-btn" onClick={onClose}>
          ‹
        </button>
        <h1 style={{ fontSize: 16 }}>题目详情</h1>
        <button
          className="btn ghost"
          style={{ minHeight: 32, padding: '0 12px', fontSize: 13 }}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? '编辑' : '预览'}
        </button>
      </header>

      {showCompare ? (
        <div className="dup-compare">
          <div className="dup-banner">疑似重复 · {dupTotal} 道相似题，左右滑动对比</div>
          <div className="dup-tabs">
            <button className={`dup-tab ${dupTab === 0 ? 'active' : ''}`} onClick={() => selectDup(0)}>
              本题
            </button>
            {dup!.pack.map((m, i) => (
              <button
                key={m.item.id}
                className={`dup-tab ${dupTab === i + 1 ? 'active' : ''}`}
                onClick={() => selectDup(i + 1)}
              >
                题库 {m.item.id} · {Math.round(m.score * 100)}%
              </button>
            ))}
            {dup!.batch.map((m, i) => (
              <button
                key={`b${m.item.index}`}
                className={`dup-tab ${dupTab === 1 + dup!.pack.length + i ? 'active' : ''}`}
                onClick={() => selectDup(1 + dup!.pack.length + i)}
              >
                本批 #{m.item.index + 1} · {Math.round(m.score * 100)}%
              </button>
            ))}
          </div>
          <div className="dup-pages" ref={dupScroller} onScroll={onDupScroll}>
            <div className="dup-page">
              <PreviewCard q={item} packId={packId} imgUrls={[cropUrl, ...(item.extraImages ?? [])]} />
              <button className="btn danger block" onClick={onDeleteSelf}>
                删除本题
              </button>
            </div>
            {dup!.pack.map((m) => (
              <div className="dup-page" key={m.item.id}>
                <PreviewCard q={m.item} packId={packId} />
                <button className="btn danger block" onClick={() => onDeletePack(m.item.id)}>
                  删除这道重复题（题库）
                </button>
              </div>
            ))}
            {dup!.batch.map((m) => (
              <div className="dup-page" key={`b${m.item.index}`}>
                <PreviewCard q={items[m.item.index]} packId={packId} />
                <button className="btn danger block" onClick={() => onDeleteBatch(m.item.index)}>
                  删除这道重复题（本批）
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="ai-detail-body">
        {preview ? (
          <div className="card">
            {(item.group || item.difficulty) && (
              <div className="row" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
                {item.difficulty ? <span className="chip">难度 {DIFF_LABEL[item.difficulty]}</span> : null}
                {item.group ? <span className="chip">建议分组：{item.group}</span> : null}
              </div>
            )}
            <RichText text={item.stem} packId="" className="q-stem" />
            {cropUrl && (
              <div className="ai-preview-img">
                <img src={cropUrl} alt="题图" />
                {item.hasImage && sourceImage && (
                  <button
                    className="img-edit-btn"
                    onClick={() => {
                      setPreview(false);
                      setScrollToImg(true);
                    }}
                  >
                    修图
                  </button>
                )}
              </div>
            )}
            {(item.extraImages ?? []).map((url, i) => (
              <div className="ai-preview-img" key={`x-${i}`}>
                <img src={url} alt={`图片 ${i + 1}`} />
              </div>
            ))}
            {item.options?.length ? (
              <div className="options" style={{ marginTop: 10 }}>
                {item.options.map((o) => (
                  <div key={o.k} className="ai-opt">
                    <b>{o.k}</b>
                    <RichText text={o.v} packId="" />
                  </div>
                ))}
              </div>
            ) : null}
            <div className="ai-answer">
              <span className="ai-answer-label">答案</span>
              <span className="ai-answer-body">
                {item.answer?.length ? (
                  <RichText text={item.answer.join(' / ')} packId="" />
                ) : item.blanks?.length ? (
                  <span>
                    {item.blanks.map((b, i) => (
                      <span key={i}>
                        {i > 0 ? ' / ' : ''}
                        <RichText text={b.join(' 或 ')} packId="" />
                      </span>
                    ))}
                  </span>
                ) : item.refAnswer ? (
                  <RichText text={item.refAnswer.slice(0, 200) + (item.refAnswer.length > 200 ? '…' : '')} packId="" />
                ) : (
                  <span className="muted">（待设置）</span>
                )}
              </span>
            </div>
            {item.refAnswer ? (
              <div className="ai-line">
                <span className="muted">解答</span>
                <RichText text={item.refAnswer} packId="" />
              </div>
            ) : null}
            {item.analysis ? (
              <div className="ai-line">
                <span className="muted">解析</span>
                <RichText text={item.analysis} packId="" />
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="card">
              <div className="muted" style={{ marginBottom: 6 }}>
                题型
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {(['single', 'multi', 'judge', 'fill', 'essay'] as QType[]).map((t) => (
                  <button
                    key={t}
                    className="btn"
                    style={{
                      minHeight: 34,
                      padding: '0 12px',
                      fontSize: 13,
                      ...(item.type === t ? { background: 'var(--primary)', color: '#fff' } : {}),
                    }}
                    onClick={() => changeType(t)}
                  >
                    {QTYPE_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <div style={{ fontWeight: 600, marginBottom: 8 }}>题干</div>
              <textarea
                className="blank-input"
                style={{ minHeight: 120, resize: 'vertical', lineHeight: 1.7 }}
                value={item.stem}
                onChange={(e) => onPatch({ stem: e.target.value })}
              />
            </div>

            {(item.type === 'single' || item.type === 'multi') && (
              <div className="card">
                <div style={{ fontWeight: 600, marginBottom: 8 }}>选项</div>
                {(item.options ?? []).map((o, i) => (
                  <div key={o.k} className="row" style={{ gap: 8, marginBottom: 8 }}>
                    <span className="mono-num" style={{ width: 20, color: 'var(--muted)' }}>
                      {o.k}
                    </span>
                    <input
                      className="blank-input"
                      style={{ flex: 1 }}
                      value={o.v}
                      onChange={(e) => {
                        const next = [...(item.options ?? [])];
                        next[i] = { ...next[i], v: e.target.value };
                        onPatch({ options: next });
                      }}
                    />
                  </div>
                ))}
              </div>
            )}

            {(item.type === 'single' || item.type === 'multi' || item.type === 'judge') && (
              <div className="card">
                <div className="row between" style={{ marginBottom: 8 }}>
                  <div style={{ fontWeight: 600 }}>答案</div>
                  <button
                    className="btn ghost"
                    style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
                    onClick={() => onPatch({ answer: [] })}
                  >
                    待设置
                  </button>
                </div>
                <input
                  className="blank-input"
                  value={(item.answer ?? []).join(' / ')}
                  onChange={(e) =>
                    onPatch({
                      answer: e.target.value
                        .split('/')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder={item.type === 'judge' ? 'T 或 F' : '多选可用 / 分隔'}
                />
              </div>
            )}

            {item.type === 'fill' && (
              <div className="card">
                <div style={{ fontWeight: 600, marginBottom: 8 }}>答案（一行一空，同一空多写法用 / 分隔）</div>
                <textarea
                  className="blank-input"
                  style={{ minHeight: 80, resize: 'vertical', lineHeight: 1.8 }}
                  value={(item.blanks ?? []).map((b) => b.join(' / ')).join('\n')}
                  onChange={(e) =>
                    onPatch({
                      blanks: e.target.value
                        .split('\n')
                        .map((line) => line.split('/').map((x) => x.trim()).filter(Boolean))
                        .filter((b) => b.length),
                    })
                  }
                />
              </div>
            )}

            {item.type === 'essay' && (
              <div className="card">
                <div style={{ fontWeight: 600, marginBottom: 8 }}>解答</div>
                <textarea
                  className="blank-input"
                  style={{ minHeight: 110, resize: 'vertical', lineHeight: 1.7 }}
                  value={item.refAnswer ?? ''}
                  onChange={(e) => onPatch({ refAnswer: e.target.value })}
                />
              </div>
            )}

            <div className="card">
              <div style={{ fontWeight: 600, marginBottom: 8 }}>解析</div>
              <textarea
                className="blank-input"
                style={{ minHeight: 100, resize: 'vertical', lineHeight: 1.7 }}
                value={item.analysis ?? ''}
                onChange={(e) => onPatch({ analysis: e.target.value })}
              />
            </div>

            <div className="card">
              <div style={{ fontWeight: 600, marginBottom: 8 }}>章节</div>
              <input
                className="blank-input"
                value={item.chapter ?? ''}
                onChange={(e) => onPatch({ chapter: e.target.value })}
              />
            </div>

            <div className="card">
              <div className="row between" style={{ marginBottom: 8 }}>
                <div style={{ fontWeight: 600 }}>分组</div>
                {item.group && !groupLabels.includes(item.group) && (
                  <span className="muted">AI 建议新建</span>
                )}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {Array.from(new Set([...groupLabels, ...(item.group ? [item.group] : [])])).map((label) => {
                  const on = (item.group ?? '') === label;
                  const isNew = !groupLabels.includes(label);
                  return (
                    <button
                      key={label}
                      className="btn"
                      style={{
                        minHeight: 34,
                        padding: '0 12px',
                        fontSize: 13,
                        ...(on ? { background: 'var(--primary)', color: '#fff' } : {}),
                      }}
                      onClick={() => onPatch({ group: on ? undefined : label })}
                    >
                      {label}
                      {isNew ? '（新）' : ''}
                    </button>
                  );
                })}
              </div>
              <p className="muted" style={{ margin: '8px 0 0', fontSize: 12 }}>
                不选就进默认分组；AI 给的分组不合适可以改
              </p>
            </div>

            <div className="card">
              <div style={{ fontWeight: 600, marginBottom: 8 }}>难度</div>
              <div className="row" style={{ gap: 8 }}>
                {[1, 2, 3].map((d) => (
                  <button
                    key={d}
                    className="btn"
                    style={{
                      flex: 1,
                      ...(item.difficulty === d ? { background: 'var(--primary)', color: '#fff' } : {}),
                    }}
                    onClick={() => onPatch({ difficulty: item.difficulty === d ? undefined : d })}
                  >
                    {DIFF_LABEL[d]}
                  </button>
                ))}
              </div>
            </div>

            {images.length > 1 && (
              <div className="card">
                <div style={{ fontWeight: 600, marginBottom: 8 }}>选择图片（本题来自第几张）</div>
                <div className="ai-thumbs">
                  {images.map((url, i) => (
                    <button
                      key={i}
                      className={`ai-pick ${(item.imageIndex ?? 0) === i ? 'active' : ''}`}
                      onClick={() => onPatch({ imageIndex: i, hasImage: true })}
                    >
                      <img src={url} alt={`第 ${i + 1} 张`} />
                    </button>
                  ))}
                </div>
                <p className="muted" style={{ margin: '8px 0 0', fontSize: 12 }}>
                  点一下就把这道题挂到那张图上，下方图片框也按那张图计算
                </p>
              </div>
            )}

            <div className="card">
              <div style={{ fontWeight: 600, marginBottom: 8 }}>自加图片（可多张）</div>
              {(item.extraImages?.length ?? 0) > 0 && (
                <div className="ai-thumbs" style={{ marginBottom: 8 }}>
                  {item.extraImages!.map((url, i) => (
                    <div key={i} className="ai-thumb">
                      <img src={url} alt={`图片 ${i + 1}`} />
                      <button
                        onClick={() =>
                          onPatch({ extraImages: item.extraImages!.filter((_, x) => x !== i) })
                        }
                        aria-label="移除"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <input
                ref={extraRef}
                type="file"
                accept="image/*"
                multiple
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  const urls: string[] = [];
                  for (const f of files) {
                    try {
                      urls.push(await fileToDataUrl(f));
                    } catch {
                      /* 跳过失败的 */
                    }
                  }
                  if (urls.length) {
                    onPatch({ extraImages: [...(item.extraImages ?? []), ...urls] });
                  }
                }}
              />
              <button className="btn ghost block" onClick={() => extraRef.current?.click()}>
                ＋ 上传图片
              </button>
              <p className="muted" style={{ margin: '8px 0 0', fontSize: 12 }}>
                模型没识别出带图时，可以自己补；可多次上传
              </p>
            </div>

            {item.hasImage && sourceImage && (
              <div className="card" ref={imgCardRef}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>图片框（入库时按框裁剪）</div>
                <ImageBoxEditor
                  src={sourceImage}
                  box={item.imageBox ?? [0.1, 0.1, 0.8, 0.6]}
                  onChange={(b) => onPatch({ imageBox: b })}
                />
              </div>
            )}

            <div className="card">
              <button className="btn ghost block" onClick={() => setFbOpen(true)} disabled={fbBusy}>
                {fbBusy ? 'AI 正在改…' : '对这道题反馈给 AI'}
              </button>
            </div>
          </>
        )}
        </div>
      )}
      {fbOpen && (
        <>
          <div className="sheet-mask" onClick={() => !fbBusy && setFbOpen(false)} />
          <div className="sheet">
            <h3>反馈给 AI</h3>
            <textarea
              className="blank-input"
              style={{ minHeight: 80, lineHeight: 1.7 }}
              value={fbText}
              onChange={(e) => setFbText(e.target.value)}
              placeholder="如：答案错了，应该是 B；或：这题题干第二行应为 3x+1"
              disabled={fbBusy}
            />
            <input
              ref={imgRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setFbImage(await fileToDataUrl(f));
              }}
            />
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button className="btn ghost" onClick={() => imgRef.current?.click()} disabled={fbBusy}>
                {fbImage ? '换一张图' : '＋ 附图片'}
              </button>
              <button className="btn primary grow" onClick={sendFeedback} disabled={fbBusy}>
                {fbBusy ? '修改中…' : '反馈'}
              </button>
            </div>
            {fbReason && (
              <div className="ai-reason" style={{ marginTop: 10 }}>
                <div className="ai-reason-title">思考过程</div>
                <div className="ai-reason-text">{fbReason}</div>
              </div>
            )}
            {fbErr && <p style={{ color: 'var(--bad)', margin: '8px 0 0', fontSize: 12.5 }}>{fbErr}</p>}
            {fbImage && (
              <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
                已附图片
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/* ================= 图片框编辑 ================= */

function ImageBoxEditor({
  src,
  box,
  onChange,
}: {
  src: string;
  box: number[];
  onChange: (b: number[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ mode: 'move' | 'resize'; x: number; y: number; box: number[] } | null>(null);

  function down(e: React.PointerEvent, mode: 'move' | 'resize') {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { mode, x: e.clientX, y: e.clientY, box: [...box] };
  }

  function move(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const r = ref.current!.getBoundingClientRect();
    const dx = (e.clientX - d.x) / r.width;
    const dy = (e.clientY - d.y) / r.height;
    let [x, y, w, h] = d.box;
    if (d.mode === 'move') {
      x = Math.max(0, Math.min(1 - w, x + dx));
      y = Math.max(0, Math.min(1 - h, y + dy));
    } else {
      w = Math.max(0.05, Math.min(1 - x, w + dx));
      h = Math.max(0.05, Math.min(1 - y, h + dy));
    }
    onChange([+x.toFixed(3), +y.toFixed(3), +w.toFixed(3), +h.toFixed(3)]);
  }

  function up() {
    dragRef.current = null;
  }

  return (
    <div className="imgbox" ref={ref} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img src={src} alt="原图" draggable={false} />
      <div
        className="imgbox-frame"
        style={{
          left: `${box[0] * 100}%`,
          top: `${box[1] * 100}%`,
          width: `${box[2] * 100}%`,
          height: `${box[3] * 100}%`,
        }}
        onPointerDown={(e) => down(e, 'move')}
      >
        <span className="imgbox-handle" onPointerDown={(e) => down(e, 'resize')} />
      </div>
    </div>
  );
}
