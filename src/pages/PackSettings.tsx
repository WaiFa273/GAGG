import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { db, deleteGroup, effectiveGroupSize, regroup, renameGroup } from '../core/db';
import { removePack } from '../core/pack';
import type { Group, Pack } from '../core/types';

export default function PackSettings() {
  const { packId = '' } = useParams();
  const nav = useNavigate();
  const [pack, setPack] = useState<Pack | null>(null);
  const [title, setTitle] = useState('');
  const [size, setSize] = useState(10);
  const [groups, setGroups] = useState<Group[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [nameDraft, setNameDraft] = useState('');

  const load = useCallback(async () => {
    const p = await db.packs.get(packId);
    if (!p) return;
    setPack(p);
    setTitle(p.title);
    setSize(await effectiveGroupSize(p));
    const gs = await db.groups.where('packId').equals(packId).toArray();
    gs.sort((a, b) => a.groupNo - b.groupNo);
    setGroups(gs);
  }, [packId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveTitle() {
    const v = title.trim();
    if (!v || !pack) return;
    await db.packs.put({ ...pack, title: v });
    setMsg('名称已保存');
    setTimeout(() => setMsg(''), 1500);
    await load();
  }

  async function applyRegroup() {
    if (!pack) return;
    const n = Math.max(1, Math.floor(size) || 1);
    const ok = window.confirm(
      `按每 ${n} 题重新分组？\n\n` +
        `· 现有 ${groups.length} 个分组会被重建，题目顺序不变\n` +
        `· 已作答的记录会保留在题目上，但各组进度会归零重新开始`,
    );
    if (!ok) return;
    setBusy(true);
    const count = await regroup(packId, n);
    await db.packs.put({ ...pack, groupSize: n });
    setBusy(false);
    setMsg(`已重新分为 ${count} 组`);
    await load();
  }

  async function addEmptyGroup() {
    const nextNo = groups.reduce((m, g) => Math.max(m, g.groupNo), 0) + 1;
    await db.groups.add({
      packId,
      groupNo: nextNo,
      questionIds: [],
      title: `自定义组 ${nextNo}`,
      createdAt: Date.now(),
    });
    await load();
  }

  async function removeGroup(g: Group) {
    if (!g.id) return;
    if (g.questionIds.length > 0) {
      setMsg(`「${g.title || `第 ${g.groupNo} 组`}」还有 ${g.questionIds.length} 道题，先移走再删`);
      setTimeout(() => setMsg(''), 2500);
      return;
    }
    if (!window.confirm(`删除「${g.title || `第 ${g.groupNo} 组`}」？`)) return;
    await deleteGroup(g.id);
    await load();
  }

  async function commitRename(g: Group) {
    if (!g.id) return;
    await renameGroup(g.id, nameDraft);
    setRenaming(null);
    setNameDraft('');
    await load();
  }

  async function doRemove() {
    if (!pack) return;
    if (!window.confirm(`删除《${pack.title}》及其全部作答记录？不可恢复。`)) return;
    if (!window.confirm('确认再删一次？')) return;
    await removePack(packId);
    nav('/');
  }

  if (!pack) {
    return (
      <div className="empty">
        <p>题库不存在</p>
        <button className="btn" onClick={() => nav('/')}>
          返回
        </button>
      </div>
    );
  }

  const perGroup = groups.length ? Math.round(pack.count / groups.length) : 0;

  return (
    <div>
      <header className="topbar">
        <button className="icon-btn" onClick={() => nav(`/course/${packId}`)}>
          ‹
        </button>
        <h1 style={{ fontSize: 17 }}>题库设置</h1>
        <span className="sub" />
      </header>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 10 }}>名称</div>
        <div className="row" style={{ gap: 8 }}>
          <input
            className="blank-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={{ flex: 1 }}
          />
          <button className="btn" onClick={saveTitle} disabled={title.trim() === pack.title}>
            保存
          </button>
        </div>
      </div>

      <div className="card">
        <div className="row between" style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600 }}>分组</div>
          <span className="muted">
            {groups.length} 组 · 平均每组 {perGroup} 题
          </span>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <div className="grow">
            <div className="muted" style={{ marginBottom: 6 }}>
              每组题数
            </div>
            <input
              className="blank-input mono-num"
              type="number"
              min={1}
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            />
          </div>
          <button className="btn primary" onClick={applyRegroup} disabled={busy} style={{ alignSelf: 'flex-end' }}>
            {busy ? '处理中…' : '重新分组'}
          </button>
        </div>

        <p className="muted" style={{ marginTop: 10, marginBottom: 14, lineHeight: 1.7, fontSize: 12.5 }}>
          重新分组会按题目顺序重新切分，题目本身不变。想精细调整，去题目的编辑页改「所在分组」。
        </p>

        <div className="row between" style={{ marginBottom: 4 }}>
          <span className="muted">现有分组</span>
          <button
            className="btn ghost"
            style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
            onClick={addEmptyGroup}
          >
            ＋ 新建空组
          </button>
        </div>

        {groups.map((g) => (
          <div
            key={g.id}
            className="row between"
            style={{ padding: '9px 0', borderBottom: '1px solid var(--border)', gap: 8 }}
          >
            {renaming === g.id ? (
              <>
                <input
                  className="blank-input"
                  style={{ flex: 1 }}
                  value={nameDraft}
                  autoFocus
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitRename(g);
                  }}
                />
                <button
                  className="btn"
                  style={{ minHeight: 34, padding: '0 12px', fontSize: 13 }}
                  onClick={() => commitRename(g)}
                >
                  保存
                </button>
              </>
            ) : (
              <>
                <div className="grow">
                  <div>{g.title?.trim() || `第 ${g.groupNo} 组`}</div>
                  <div className="muted">
                    {g.questionIds.length} 题{g.title ? ` · 组号 ${g.groupNo}` : ''}
                  </div>
                </div>
                <button
                  className="icon-btn"
                  style={{ width: 34, height: 34, fontSize: 15 }}
                  title="重命名"
                  onClick={() => {
                    setRenaming(g.id!);
                    setNameDraft(g.title ?? '');
                  }}
                >
                  ✎
                </button>
                <button
                  className="icon-btn"
                  style={{ width: 34, height: 34, fontSize: 16 }}
                  title="删除分组"
                  onClick={() => removeGroup(g)}
                >
                  ×
                </button>
              </>
            )}
          </div>
        ))}
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 8 }}>信息</div>
        <div className="muted" style={{ lineHeight: 1.9 }}>
          题库 ID：<span className="mono-num">{pack.id}</span>
          <br />
          题目数：{pack.count} 题
          <br />
          课程：{pack.course}
          <br />
          版本：{pack.version}
          <br />
          导入时间：{new Date(pack.importedAt).toLocaleString('zh-CN')}
        </div>
      </div>

      <div className="card">
        <button className="btn ghost block" style={{ color: 'var(--bad)' }} onClick={doRemove}>
          删除这个题库
        </button>
      </div>

      {msg && (
        <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
          {msg}
        </p>
      )}
    </div>
  );
}
