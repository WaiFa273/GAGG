import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  DEFAULT_GROUP_TITLE,
  db,
  deleteQuestionFromPack,
  getOrCreateDefaultGroup,
  groupLabel,
  groupOfQuestion,
  moveQuestionToGroup,
  sortGroups,
} from '../core/db';
import { fileToDataUrl, refineQuestion } from '../core/ai';
import { findDuplicates } from '../core/dedup';
import { DIFF_LABEL, type Group, type Question } from '../core/types';
import { QuestionFields } from '../ui/QuestionFields';
import { PreviewCard } from '../ui/PreviewCard';
import { ImageBoxEditor } from '../ui/ImageBoxEditor';
import { DupCompare } from '../ui/DupCompare';

type GroupWithLabel = Group & { label: string };

/** 按归一化坐标 [x,y,w,h] 裁剪 dataURL，返回新的 dataURL */
async function cropDataUrl(dataUrl: string, box: number[]): Promise<string> {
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
  const out = canvas.toDataURL('image/jpeg', 0.9);
  return out;
}

export default function QuestionEdit() {
  const { packId = '', qid = '' } = useParams();
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);

  const [q, setQ] = useState<Question | null>(null);
  const [groups, setGroups] = useState<GroupWithLabel[]>([]);
  const [groupId, setGroupId] = useState<number | 'default'>('default');
  const [newGroupName, setNewGroupName] = useState('');
  const [creating, setCreating] = useState(false);
  const [groupSheet, setGroupSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState(false);

  // 疑似重复（和本题库其它题比，排除自己）
  const [others, setOthers] = useState<Question[]>([]);

  // 自定义图片编辑
  const [imgUrls, setImgUrls] = useState<Record<string, string>>({});
  const [imgTab, setImgTab] = useState(0);
  const [cropBox, setCropBox] = useState<number[] | null>(null);
  const [imgBusy, setImgBusy] = useState(false);

  // 反馈给 AI
  const [fbOpen, setFbOpen] = useState(false);
  const [fbText, setFbText] = useState('');
  const [fbImage, setFbImage] = useState<string | undefined>();
  const [fbReason, setFbReason] = useState('');
  const [fbBusy, setFbBusy] = useState(false);
  const [fbErr, setFbErr] = useState('');
  const fbImgRef = useRef<HTMLInputElement>(null);

  const isNew = qid === '__new__';

  useEffect(() => {
    let alive = true;
    (async () => {
      const qs = await db.questions.where('packId').equals(packId).toArray();
      if (alive) setOthers(qs.filter((x) => x.id !== qid));
    })();
    return () => {
      alive = false;
    };
  }, [packId, qid]);

  // 题干里引用的图片名 ![](img/xxx.jpg)
  const imgNames = useMemo(() => {
    const out: string[] = [];
    for (const m of (q?.stem ?? '').matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) out.push(m[1].trim());
    return out;
  }, [q?.stem]);

  // 加载图片 dataURL
  useEffect(() => {
    let alive = true;
    (async () => {
      const add: Record<string, string> = {};
      for (const name of imgNames) {
        if (imgUrls[name]) continue;
        const im = await db.images.get(`${packId}:${name}`);
        if (!im?.blob) continue;
        add[name] = await new Promise<string>((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result));
          fr.onerror = () => rej(new Error('读取图片失败'));
          fr.readAsDataURL(im.blob);
        });
      }
      if (alive && Object.keys(add).length) setImgUrls((prev) => ({ ...prev, ...add }));
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imgNames, packId]);

  const dupMatches = useMemo(() => {
    if (!q || !q.stem.trim() || !others.length) return [];
    const res = findDuplicates([q.stem], others)[0];
    return res ? res.pack : [];
  }, [q?.stem, others]);

  async function applyCrop() {
    if (!q || !cropBox || imgBusy) return;
    const name = imgNames[Math.min(imgTab, Math.max(0, imgNames.length - 1))];
    const url = imgUrls[name];
    if (!name || !url) return;
    setImgBusy(true);
    try {
      const cropped = await cropDataUrl(url, cropBox);
      const blob = await (await fetch(cropped)).blob();
      const newName = `img/${(q.id || qid).replace(/[^a-z0-9]/gi, '') || 'q'}-crop-${Date.now()}.jpg`;
      await db.images.put({ key: `${packId}:${newName}`, packId, blob });
      patch({ stem: q.stem.replace(`](${name})`, `](${newName})`) });
      setImgUrls((prev) => ({ ...prev, [newName]: cropped }));
      setCropBox(null);
      setMsg('已裁剪并替换图片');
      setTimeout(() => setMsg(''), 2000);
    } catch {
      setMsg('裁剪失败');
      setTimeout(() => setMsg(''), 2000);
    } finally {
      setImgBusy(false);
    }
  }

  function removeImage() {
    if (!q) return;
    const name = imgNames[Math.min(imgTab, Math.max(0, imgNames.length - 1))];
    if (!name) return;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('!\\[[^\\]]*\\]\\(\\s*' + esc + '\\s*\\)\\s*', 'g');
    patch({ stem: q.stem.replace(re, '').trimEnd() });
    setCropBox(null);
    setImgTab(0);
  }

  async function removeDuplicate(id: string) {
    if (!window.confirm(`删除重复的题目 ${id}？`)) return;
    try {
      await deleteQuestionFromPack(packId, id);
      setOthers((prev) => prev.filter((x) => x.id !== id));
      setMsg(`已删除重复题 ${id}`);
      setTimeout(() => setMsg(''), 2000);
    } catch {
      setMsg('删除失败');
      setTimeout(() => setMsg(''), 2000);
    }
  }

  async function sendFeedback() {
    if (!q || fbBusy) return;
    setFbBusy(true);
    setFbErr('');
    try {
      await refineQuestion(
        q,
        fbText.trim(),
        fbImage,
        {
          onFill: (field, value) => {
            const ok = ['type', 'stem', 'options', 'answer', 'blanks', 'refAnswer', 'analysis', 'chapter', 'difficulty'];
            if (ok.includes(field)) patch({ [field]: value } as Partial<Question>);
          },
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

  useEffect(() => {
    (async () => {
      if (isNew) {
        // 新建：给一份空白单选模板
        setQ({
          id: '',
          packId,
          type: 'single',
          course: packId,
          seq: 0,
          stem: '',
          options: [
            { k: 'A', v: '' },
            { k: 'B', v: '' },
            { k: 'C', v: '' },
            { k: 'D', v: '' },
          ],
          answer: [],
        });
      } else {
        const one = await db.questions.get(qid);
        setQ(one ?? null);
      }
      let gs = await db.groups.where('packId').equals(packId).toArray();
      const qs = await db.questions.bulkGet(gs.flatMap((g) => g.questionIds));
      const byId = new Map(qs.filter((q): q is Question => !!q).map((q) => [q.id, q]));
      gs = sortGroups(gs);
      setGroups(gs.map((g) => ({ ...g, label: groupLabel(g, byId) })));

      if (isNew) {
        setGroupId('default');
      } else {
        const cur = await groupOfQuestion(packId, qid);
        setGroupId(cur && cur.title !== DEFAULT_GROUP_TITLE ? cur.id! : 'default');
      }
    })();
  }, [packId, qid, isNew]);

  function patch(p: Partial<Question>) {
    setQ((prev) => (prev ? { ...prev, ...p } : prev));
  }

  async function addImage(file: File) {
    if (!q) return;
    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const name = `img/${qid}-${Date.now()}.${ext}`;
    await db.images.put({ key: `${packId}:${name}`, packId, blob: file });
    patch({ stem: `${q.stem.trimEnd()}\n\n![](${name})` });
    setMsg('图片已插入题干末尾');
    setTimeout(() => setMsg(''), 2000);
  }

  async function handleDelete() {
    if (!q || isNew) return;
    if (!window.confirm(`删除题目 ${q.id}？会从题库、分组和答题记录里移除，不可恢复。`)) return;
    await deleteQuestionFromPack(packId, q.id);
    nav(-1);
  }

  async function save() {
    if (!q) return;
    if (!q.stem.trim()) {
      setMsg('题干不能为空');
      return;
    }
    setBusy(true);

    // 答案归一化
    const clean: Question = { ...q, stem: q.stem.trim() };
    if (clean.type === 'fill') {
      clean.blanks = (clean.blanks ?? []).map((b) => b.map((x) => x.trim()).filter(Boolean)).filter((b) => b.length);
      if (!clean.blanks.length) clean.blanks = [['']];
    }
    if (clean.type === 'single' || clean.type === 'multi') {
      clean.options = (clean.options ?? []).map((o) => ({ k: o.k, v: o.v.trim() })).filter((o) => o.v);
      clean.answer = (clean.answer ?? []).filter((a) => clean.options!.some((o) => o.k === a));
    }
    if (!clean.chapter?.trim()) delete clean.chapter;
    if (!clean.analysis?.trim()) delete clean.analysis;
    if (clean.type === 'essay' && !clean.refAnswer?.trim()) delete clean.refAnswer;

    // 新建：按现有题号顺延分配 id / seq
    if (isNew) {
      const qs = await db.questions.where('packId').equals(packId).toArray();
      let seq = qs.reduce((m, x) => Math.max(m, x.seq), 0) + 1;
      const prefix = (qs[0]?.id.split('-')[0] || packId.replace(/[^a-z0-9]/g, '').slice(0, 3) || 'q').toLowerCase();
      let id = `${prefix}-${String(seq).padStart(4, '0')}`;
      while (qs.some((x) => x.id === id)) {
        seq += 1;
        id = `${prefix}-${String(seq).padStart(4, '0')}`;
      }
      clean.id = id;
      clean.seq = seq;
      clean.packId = packId;
      clean.course = packId;
    }

    await db.questions.put(clean);

    if (isNew) {
      const p = await db.packs.get(packId);
      if (p) {
        const total = await db.questions.where('packId').equals(packId).count();
        await db.packs.put({ ...p, count: total });
      }
    }

    // 分组调整
    let targetId: number | null = null;
    if (creating && newGroupName.trim()) {
      const nextNo = groups.reduce((m, g) => Math.max(m, g.groupNo), 0) + 1;
      targetId = (await db.groups.add({
        packId,
        groupNo: nextNo,
        questionIds: [],
        title: newGroupName.trim(),
        createdAt: Date.now(),
      })) as number;
    } else if (groupId === 'default') {
      targetId = (await getOrCreateDefaultGroup(packId)).id!;
    } else {
      targetId = groupId;
    }
    const savedId = clean.id;
    const cur = await groupOfQuestion(packId, savedId);
    if ((cur?.id ?? null) !== targetId) {
      await moveQuestionToGroup(packId, savedId, targetId);
    }

    setBusy(false);
    setMsg('已保存');
    setTimeout(() => nav(-1), 400);
  }

  if (!q) {
    return (
      <div className="empty">
        <p>题目不存在</p>
        <button className="btn" onClick={() => nav(-1)}>
          返回
        </button>
      </div>
    );
  }

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}>
          ‹
        </button>
        <h1 style={{ fontSize: 17 }}>{preview ? '题目详情' : isNew ? '新建题目' : '编辑题目'}</h1>
        <span className="sub mono-num">{isNew ? '未保存' : q.id}</span>
        <button
          className="btn ghost"
          style={{ minHeight: 34, padding: '0 12px', fontSize: 13 }}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? '编辑' : '预览'}
        </button>
        {!preview && (
          <button className="btn primary" style={{ minHeight: 34, padding: '0 14px' }} disabled={busy} onClick={save}>
            {busy ? '保存中' : '保存'}
          </button>
        )}
      </header>

      {preview ? (
        dupMatches.length > 0 ? (
          <DupCompare
            style={{ flex: 'none', height: 'calc(100dvh - 150px)', minHeight: 320 }}
            self={<PreviewCard q={q} packId={packId} />}
            candidates={dupMatches.map((m) => ({
              key: m.item.id,
              label: `题库 ${m.item.id} · ${Math.round(m.score * 100)}%`,
              content: <PreviewCard q={m.item} packId={packId} />,
              onDelete: () => void removeDuplicate(m.item.id),
              deleteLabel: '删除这道重复题',
            }))}
          />
        ) : (
          <>
            {(q.chapter || q.difficulty) && (
              <div className="card">
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {q.chapter ? <span className="chip">{q.chapter}</span> : null}
                  {q.difficulty ? <span className="chip">难度 {DIFF_LABEL[q.difficulty]}</span> : null}
                </div>
              </div>
            )}
            <PreviewCard q={q} packId={packId} />
          </>
        )
      ) : (
      <>
      <QuestionFields
        q={q}
        onPatch={patch}
        stemAction={
          <>
            <button
              className="btn ghost"
              style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
              onClick={() => fileRef.current?.click()}
            >
              插入图片
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void addImage(f);
                e.target.value = '';
              }}
            />
          </>
        }
      />

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>所在分组</div>
        <button className="picker" onClick={() => setGroupSheet(true)}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {creating
              ? '新建分组…'
              : groupId === 'default'
                ? DEFAULT_GROUP_TITLE
                : groups.find((g) => g.id === groupId)?.label ?? DEFAULT_GROUP_TITLE}
          </span>
          <span className="muted">›</span>
        </button>
        <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12.5 }}>
          换组后，本题会从原组移除，按题号插入新组。已有作答记录不受影响。
        </p>
      </div>

      {groupSheet && (
        <>
          <div className="sheet-mask" onClick={() => setGroupSheet(false)} />
          <div className="sheet">
            <h3>选择分组</h3>
            <div className="picker-list">
              <button
                className={groupId === 'default' && !creating ? 'cur' : ''}
                onClick={() => {
                  setGroupId('default');
                  setCreating(false);
                  setGroupSheet(false);
                }}
              >
                <span>{DEFAULT_GROUP_TITLE}</span>
                {groupId === 'default' && !creating && <span className="tick">✓</span>}
              </button>
              {groups
                .filter((g) => g.title !== DEFAULT_GROUP_TITLE)
                .map((g) => (
                <button
                  key={g.id}
                  className={groupId === g.id && !creating ? 'cur' : ''}
                  onClick={() => {
                    setGroupId(g.id!);
                    setCreating(false);
                    setGroupSheet(false);
                  }}
                >
                  <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {g.label}
                    <span className="muted" style={{ marginLeft: 6, fontSize: 12.5 }}>
                      {g.questionIds.length} 题
                    </span>
                  </span>
                  {groupId === g.id && !creating && <span className="tick">✓</span>}
                </button>
              ))}
              <button
                onClick={() => {
                  setCreating(true);
                  setGroupSheet(false);
                }}
              >
                <span>＋ 新建分组…</span>
              </button>
            </div>
          </div>
        </>
      )}

      {creating && (
        <div className="card">
          <div style={{ fontWeight: 600, marginBottom: 8 }}>新分组名称</div>
          <div className="row" style={{ gap: 8 }}>
            <input
              className="blank-input"
              style={{ flex: 1 }}
              value={newGroupName}
              autoFocus
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="如 第一章综合"
            />
            <button className="btn" onClick={() => setCreating(false)}>
              取消
            </button>
          </div>
          <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12.5 }}>
            保存时创建，本题会作为第一道题放进去。
          </p>
        </div>
      )}

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 600 }}>图片（{imgNames.length}）</div>
          <button
            className="btn ghost"
            style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
            onClick={() => fileRef.current?.click()}
          >
            ＋ 添加图片
          </button>
        </div>
        {imgNames.length > 0 && (
          <div className="dup-tabs" style={{ padding: '0 0 8px' }}>
            {imgNames.map((_, i) => (
              <button
                key={i}
                className={`dup-tab ${Math.min(imgTab, imgNames.length - 1) === i ? 'active' : ''}`}
                onClick={() => {
                  setImgTab(i);
                  setCropBox(null);
                }}
              >
                图片 {i + 1}
              </button>
            ))}
          </div>
        )}
        {imgNames.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            这道题还没有图片，点右上角添加（插入到题干末尾）
          </p>
        ) : (
          (() => {
            const idx = Math.min(imgTab, imgNames.length - 1);
            const url = imgUrls[imgNames[idx]];
            return (
              <>
                {!url ? (
                  <p className="muted" style={{ margin: 0 }}>
                    图片加载中…
                  </p>
                ) : cropBox ? (
                  <ImageBoxEditor src={url} box={cropBox} onChange={setCropBox} />
                ) : (
                  <div className="imgbox">
                    <img src={url} alt="" draggable={false} />
                  </div>
                )}
                <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button
                    className={`btn ${cropBox ? 'active' : 'ghost'}`}
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 13 }}
                    onClick={() => setCropBox(cropBox ? null : [0.1, 0.1, 0.8, 0.6])}
                  >
                    {cropBox ? '裁剪：开' : '裁剪：关'}
                  </button>
                  {cropBox && (
                    <button
                      className="btn primary"
                      style={{ minHeight: 34, padding: '0 12px', fontSize: 13 }}
                      disabled={imgBusy}
                      onClick={() => void applyCrop()}
                    >
                      {imgBusy ? '裁剪中…' : '应用裁剪'}
                    </button>
                  )}
                  <button
                    className="btn ghost"
                    style={{ minHeight: 34, padding: '0 12px', fontSize: 13 }}
                    onClick={removeImage}
                  >
                    移出本题
                  </button>
                </div>
              </>
            );
          })()
        )}
      </div>

      <div className="card">
        <button className="btn ghost block" onClick={() => setFbOpen(true)} disabled={fbBusy}>
          {fbBusy ? 'AI 正在改…' : '对这道题反馈给 AI'}
        </button>
      </div>

      {!isNew && (
        <div className="card">
          <button className="btn danger block" onClick={() => void handleDelete()}>
            删除本题
          </button>
        </div>
      )}
      </>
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
              ref={fbImgRef}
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
              <button className="btn ghost" onClick={() => fbImgRef.current?.click()} disabled={fbBusy}>
                {fbImage ? '换一张图' : '＋ 附图片'}
              </button>
              <button className="btn primary grow" onClick={() => void sendFeedback()} disabled={fbBusy}>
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

      {msg && (
        <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
          {msg}
        </p>
      )}
    </div>
  );
}
