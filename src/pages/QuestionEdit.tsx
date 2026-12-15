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
import { DIFF_LABEL, QTYPE_LABEL, type Group, type QType, type Question } from '../core/types';

const TYPES: QType[] = ['single', 'multi', 'judge', 'fill', 'essay'];
const DIFFS = [1, 2, 3];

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

  function changeType(t: QType) {
    if (!q) return;
    const next: Partial<Question> = { type: t };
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
    patch(next);
  }

  function setOption(i: number, v: string) {
    if (!q?.options) return;
    const next = [...q.options];
    next[i] = { ...next[i], v };
    patch({ options: next });
  }

  function addOption() {
    if (!q?.options || q.options.length >= 6) return;
    const k = String.fromCharCode(65 + q.options.length);
    patch({ options: [...q.options, { k, v: '' }] });
  }

  function removeOption(i: number) {
    if (!q?.options || q.options.length <= 2) return;
    const next = q.options.filter((_, x) => x !== i).map((o, x) => ({ ...o, k: String.fromCharCode(65 + x) }));
    patch({ options: next, answer: (q.answer ?? []).filter((a) => next.some((o) => o.k === a)) });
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

  const letters = (q.options ?? []).map((o) => o.k);
  const answerStr = (q.answer ?? []).join('');

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}>
          ‹
        </button>
        <h1 style={{ fontSize: 17 }}>{isNew ? '新建题目' : '编辑题目'}</h1>
        <span className="sub mono-num">{isNew ? '未保存' : q.id}</span>
        <button className="btn primary" style={{ minHeight: 34, padding: '0 14px' }} disabled={busy} onClick={save}>
          {busy ? '保存中' : '保存'}
        </button>
      </header>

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
              onClick={() => changeType(t)}
            >
              {QTYPE_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <span style={{ fontWeight: 600 }}>题干</span>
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
        </div>
        <textarea
          className="blank-input"
          style={{ minHeight: 130, resize: 'vertical', lineHeight: 1.7 }}
          value={q.stem}
          onChange={(e) => patch({ stem: e.target.value })}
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
                      if (q.type === 'single') patch({ answer: [k] });
                      else {
                        const cur = q.answer ?? [];
                        patch({ answer: picked ? cur.filter((x) => x !== k) : [...cur, k].sort() });
                      }
                    }}
                  >
                    {k}
                  </button>
                );
              })}
              <button
                className="btn ghost"
                style={{}}
                onClick={() => patch({ answer: [] })}
              >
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
                onClick={() => patch({ answer: [k] })}
              >
                {label}
              </button>
            ))}
            <button className="btn ghost" style={{ flex: 1 }} onClick={() => patch({ answer: [] })}>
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
              patch({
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
            onChange={(e) => patch({ refAnswer: e.target.value })}
          />
        </div>
      )}

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>解析</div>
        <textarea
          className="blank-input"
          style={{ minHeight: 90, resize: 'vertical', lineHeight: 1.8 }}
          value={q.analysis ?? ''}
          onChange={(e) => patch({ analysis: e.target.value })}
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
            onChange={(e) => patch({ chapter: e.target.value })}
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
              onClick={() => patch({ difficulty: q.difficulty === d ? undefined : d })}
            >
              {DIFF_LABEL[d]}
            </button>
          ))}
        </div>
      </div>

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

      {msg && (
        <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
          {msg}
        </p>
      )}
    </div>
  );
}
