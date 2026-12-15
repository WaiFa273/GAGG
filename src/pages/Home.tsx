import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { courseProgress, db, getOrCreateDefaultGroup } from '../core/db';
import { importPackFromFile, type ImportReport } from '../core/pack';
import type { Pack } from '../core/types';

type Progress = Awaited<ReturnType<typeof courseProgress>>;

export default function Home() {
  const nav = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [prog, setProg] = useState<Record<string, Progress>>({});
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newId, setNewId] = useState('');
  const [newErr, setNewErr] = useState('');
  const [newSize, setNewSize] = useState(20);

  async function createPack() {
    const name = newName.trim();
    if (!name) return;
    const custom = newId.trim().toLowerCase();
    if (custom) {
      if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(custom)) {
        setNewErr('ID 只能用小写字母、数字、- 和 _，2~40 个字符，且以字母或数字开头');
        return;
      }
      const exists = await db.packs.get(custom);
      if (exists) {
        setNewErr(`ID「${custom}」已被题库《${exists.title}》占用`);
        return;
      }
    }
    // 留空就用时间戳生成 id，中文名不必强行转拼音
    const id = custom || `p-${Date.now().toString(36)}`;
    const size = Math.max(1, Math.floor(newSize) || 20);
    const pack: Pack = {
      id,
      title: name,
      course: id,
      version: '1',
      groupSize: size,
      count: 0,
      importedAt: Date.now(),
    };
    await db.packs.put(pack);
    // 新科目也要有默认分组
    await getOrCreateDefaultGroup(id);
    setNewOpen(false);
    setNewName('');
    setNewId('');
    setNewErr('');
    setNewSize(20);
    nav(`/course/${id}`);
  }

  const load = useCallback(async () => {
    const ps = await db.packs.toArray();
    ps.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
    setPacks(ps);
    const pairs = await Promise.all(ps.map(async (p) => [p.id, await courseProgress(p.id)] as const));
    setProg(Object.fromEntries(pairs));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    await runImport(() => importPackFromFile(f));
  };

  const runImport = async (fn: () => Promise<ImportReport>) => {
    setBusy(true);
    try {
      const r = await fn();
      setReport(r);
      if (r.ok) await load();
    } catch (err) {
      setReport({ ok: false, imported: 0, issues: [{ level: 'error', message: String(err) }] });
    } finally {
      setBusy(false);
    }
  };

  /** 载入随 App 打包的内置题库（public/marxism.gagg） */
  const loadBuiltin = () =>
    runImport(async () => {
      const res = await fetch('marxism.gagg');
      if (!res.ok) throw new Error('未找到内置题库');
      const buf = await res.arrayBuffer();
      return importPackFromFile(new File([buf], 'marxism.gagg', { type: 'application/zip' }));
    });

  return (
    <div>
      <header className="topbar">
        <h1>GAGG</h1>
        <span className="sub">{packs.length ? `${packs.length} 个题库` : ''}</span>
        <button className="icon-btn" onClick={() => fileRef.current?.click()} disabled={busy} title="导入题库">
          {busy ? '…' : '＋'}
        </button>
      </header>

      <input ref={fileRef} type="file" accept="*/*" hidden onChange={onPick} />

      {packs.length === 0 && (
        <div className="empty">
          <div className="big">▤</div>
          <p>还没有题库</p>
          <p style={{ fontSize: 13 }}>可以直接载入内置的马原题库，或导入自己的 .gagg 包</p>
          <button
            className="btn primary"
            onClick={loadBuiltin}
            disabled={busy}
            style={{ marginTop: 14, width: '100%', maxWidth: 300 }}
          >
            {busy ? '载入中…' : '载入内置题库（马原 398 题）'}
          </button>
          <button
            className="btn ghost"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            style={{ marginTop: 10, width: '100%', maxWidth: 300 }}
          >
            选择文件导入
          </button>
          <button
            className="btn ghost"
            onClick={() => setNewOpen(true)}
            style={{ marginTop: 10, width: '100%', maxWidth: 300 }}
          >
            新建空科目
          </button>
        </div>
      )}

      {packs.map((p) => {
        const s = prog[p.id];
        const pct = s && s.total ? (s.seen / s.total) * 100 : 0;
        return (
          <div key={p.id} className="card" onClick={() => nav(`/course/${p.id}`)} style={{ cursor: 'pointer' }}>
            <div className="row between">
              <div className="grow">
                <div style={{ fontWeight: 650, fontSize: 16.5 }}>{p.title}</div>
                <div className="muted" style={{ marginTop: 3 }}>
                  {p.count} 题
                  {s ? ` · 已做 ${s.seen} · 正确率 ${s.accuracy ? Math.round(s.accuracy * 100) + '%' : '—'} · 待复习 ${s.wrong}` : ''}
                </div>
              </div>
              {s && (
                <div className="mono-num" style={{ fontSize: 19, fontWeight: 700, color: 'var(--primary)' }}>
                  {Math.round(pct)}%
                </div>
              )}
            </div>
            <div className="bar">
              <i style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}

      {packs.length > 0 && (
        <div style={{ marginTop: 16, display: 'grid', gap: 8 }}>
          <button className="btn ghost block" onClick={() => fileRef.current?.click()} disabled={busy}>
            导入 / 更新题库包
          </button>
          <button className="btn ghost block" onClick={() => setNewOpen(true)}>
            ＋ 新建科目
          </button>
        </div>
      )}

      {newOpen && (
        <div className="modal-mask" onClick={() => setNewOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>新建科目</h3>
            <input
              className="blank-input"
              placeholder="科目名称，如 数据结构"
              value={newName}
              autoFocus
              onChange={(e) => setNewName(e.target.value)}
            />
            <div className="muted" style={{ marginTop: 12, marginBottom: 6 }}>
              题库 ID（可选，创建后不可更改）
            </div>
            <input
              className="blank-input mono-num"
              placeholder="留空自动生成，如 data-structures"
              value={newId}
              maxLength={40}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                setNewId(e.target.value.toLowerCase());
                setNewErr('');
              }}
            />
            <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
              只能用小写字母、数字、- 和 _；创建后不可更改
            </p>
            {newErr && (
              <p style={{ color: 'var(--bad)', margin: '6px 0 0', fontSize: 12.5 }}>{newErr}</p>
            )}
            <div className="muted" style={{ marginTop: 12, marginBottom: 6 }}>
              每组题数
            </div>
            <input
              className="blank-input mono-num"
              type="number"
              min={1}
              value={newSize}
              onChange={(e) => setNewSize(Number(e.target.value))}
            />
            <button
              className="btn primary block"
              style={{ marginTop: 14 }}
              onClick={createPack}
              disabled={!newName.trim()}
            >
              创建
            </button>
            <button className="btn ghost block" style={{ marginTop: 8 }} onClick={() => setNewOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}

      {report && (
        <div className="modal-mask" onClick={() => setReport(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{report.ok ? `导入成功：${report.imported} 题` : '导入失败'}</h3>
            {report.pack && (
              <p className="muted" style={{ marginTop: -6 }}>
                {report.pack.title} · v{report.pack.version}
              </p>
            )}
            {report.issues.length > 0 && (
              <div style={{ marginTop: 10, maxHeight: 260, overflow: 'auto' }}>
                {report.issues.slice(0, 40).map((it, i) => (
                  <div key={i} className={`issue ${it.level === 'error' ? 'err' : 'warn'}`}>
                    {it.line ? `第 ${it.line} 行：` : ''}
                    {it.id ? `[${it.id}] ` : ''}
                    {it.message}
                  </div>
                ))}
                {report.issues.length > 40 && (
                  <p className="muted">另有 {report.issues.length - 40} 条未显示…</p>
                )}
              </div>
            )}
            <button className="btn primary block" style={{ marginTop: 16 }} onClick={() => setReport(null)}>
              知道了
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
