import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  DEFAULT_GROUP_TITLE,
  db,
  getOrCreateDefaultGroup,
  groupLabel,
  groupOfQuestion,
  moveQuestionToGroup,
  sortGroups,
} from '../core/db';
import { DIFF_LABEL, type Group, type Question } from '../core/types';
import { QuestionFields } from '../ui/QuestionFields';
import { PreviewCard } from '../ui/PreviewCard';

type GroupWithLabel = Group & { label: string };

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

  const isNew = qid === '__new__';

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
