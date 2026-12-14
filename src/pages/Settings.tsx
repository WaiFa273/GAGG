import { useCallback, useEffect, useState } from 'react';
import { db, getSetting, setSetting, wipeAll } from '../core/db';
import { importPackFromFile, removePack } from '../core/pack';
import type { Pack } from '../core/types';

export default function Settings() {
  const [packs, setPacks] = useState<Pack[]>([]);
  const [groupSize, setGroupSize] = useState(0); // 0 = 跟随题库自带值
  const [autoNext, setAutoNext] = useState(true);
  const [shuffleQ, setShuffleQ] = useState(false);
  const [shuffleOpt, setShuffleOpt] = useState(false);
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState('');
  const [loadingTest, setLoadingTest] = useState(false);

  const load = useCallback(async () => {
    setPacks(await db.packs.toArray());
    setGroupSize(await getSetting<number>('groupSize', 0));
    setAutoNext(await getSetting<boolean>('autoNext', true));
    setShuffleQ(await getSetting<boolean>('shuffleQuestions', false));
    setShuffleOpt(await getSetting<boolean>('shuffleOptions', false));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveSize(n: number) {
    const v = Math.min(200, Math.max(5, Math.floor(n) || 50));
    setGroupSize(v);
    await setSetting('groupSize', v);
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  }

  async function toggleAuto() {
    const v = !autoNext;
    setAutoNext(v);
    await setSetting('autoNext', v);
  }

  async function toggleShuffleQ() {
    const v = !shuffleQ;
    setShuffleQ(v);
    await setSetting('shuffleQuestions', v);
  }

  async function toggleShuffleOpt() {
    const v = !shuffleOpt;
    setShuffleOpt(v);
    await setSetting('shuffleOptions', v);
  }

  async function loadTestPack() {
    setLoadingTest(true);
    setMsg('');
    try {
      const res = await fetch('test.gagg');
      if (!res.ok) throw new Error('未找到内置 test.gagg');
      const buf = await res.arrayBuffer();
      const r = await importPackFromFile(new File([buf], 'test.gagg', { type: 'application/zip' }));
      if (r.ok) {
        await load();
        setMsg(`已载入 ${r.imported} 题（全题型示例）`);
      } else {
        setMsg(`导入失败：${r.issues[0]?.message ?? '未知错误'}`);
      }
    } catch (e) {
      setMsg(String(e));
    } finally {
      setLoadingTest(false);
    }
  }

  return (
    <div>
      <header className="topbar">
        <h1>设置</h1>
      </header>

      <div className="card">
        <div className="row between">
          <div>
            <div style={{ fontWeight: 600 }}>每组题量</div>
            <div className="muted">留空则跟随题库自带值</div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="icon-btn" onClick={() => saveSize((groupSize || 50) - 10)}>
              −
            </button>
            <div className="mono-num" style={{ width: 56, textAlign: 'center', fontWeight: 700, fontSize: 17 }}>
              {groupSize || '跟随'}
            </div>
            <button className="icon-btn" onClick={() => saveSize((groupSize || 50) + 10)}>
              ＋
            </button>
          </div>
        </div>
        {saved && <div className="muted" style={{ marginTop: 8 }}>已保存</div>}
      </div>

      <div className="card">
        <div className="row between">
          <div className="grow">
            <div style={{ fontWeight: 600 }}>答对自动下一题</div>
            <div className="muted">答对后约 0.5 秒自动跳到下一题，答错则停留看解析</div>
          </div>
          <button
            className="btn"
            style={{
              minHeight: 36,
              padding: '0 14px',
              fontSize: 13,
              ...(autoNext ? { background: 'var(--primary)', color: '#fff' } : { background: 'var(--surface-2)' }),
            }}
            onClick={toggleAuto}
          >
            {autoNext ? '开启' : '关闭'}
          </button>
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 10 }}>乱序</div>
        {[
          {
            on: shuffleQ,
            toggle: toggleShuffleQ,
            title: '题目乱序',
            desc: '每组开始练习时打乱题目顺序（已在进行的练习不受影响）',
          },
          {
            on: shuffleOpt,
            toggle: toggleShuffleOpt,
            title: '选项乱序',
            desc: '打乱选项顺序并重排字母，答案仍按原选项判分',
          },
        ].map((row) => (
          <div key={row.title} className="row between" style={{ padding: '8px 0' }}>
            <div className="grow">
              <div style={{ fontWeight: 550 }}>{row.title}</div>
              <div className="muted" style={{ fontSize: 12.5 }}>
                {row.desc}
              </div>
            </div>
            <button
              className="btn"
              style={{
                minHeight: 34,
                padding: '0 14px',
                fontSize: 13,
                ...(row.on ? { background: 'var(--primary)', color: '#fff' } : { background: 'var(--surface-2)' }),
              }}
              onClick={row.toggle}
            >
              {row.on ? '开启' : '关闭'}
            </button>
          </div>
        ))}
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 4 }}>判定规则</div>
        <div className="muted" style={{ lineHeight: 1.8 }}>
          · 单选题 / 判断题：选中即判定
          <br />· 多选题：全选对才得分，多选漏选均不得分
          <br />· 填空题：每空命中其一即可，全部正确才算对
          <br />· 大题：自评，答对不计入错题
          <br />· 错题连续答对 2 次后自动移出错题池
        </div>
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 10 }}>题库管理</div>
        {packs.length === 0 && <p className="muted">暂无题库</p>}
        {packs.map((p) => (
          <div key={p.id} className="row between" style={{ padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
            <div className="grow">
              <div>{p.title}</div>
              <div className="muted">
                {p.count} 题 · v{p.version}
              </div>
            </div>
            <button
              className="btn ghost"
              style={{ minHeight: 34, padding: '0 12px', fontSize: 13, color: 'var(--bad)' }}
              onClick={async () => {
                if (!window.confirm(`删除「${p.title}」及其所有答题记录？`)) return;
                await removePack(p.id);
                await load();
              }}
            >
              删除
            </button>
          </div>
        ))}

        <button
          className="btn ghost block"
          style={{ marginTop: 12 }}
          onClick={loadTestPack}
          disabled={loadingTest}
        >
          {loadingTest ? '载入中…' : '载入 Test 示例题库（全题型）'}
        </button>
        {msg && (
          <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>
            {msg}
          </div>
        )}
      </div>

      <div className="card">
        <div style={{ fontWeight: 600, marginBottom: 4 }}>数据</div>
        <p className="muted" style={{ marginTop: 0 }}>
          所有题库与答题记录都保存在本机（IndexedDB），不联网。
        </p>
        <button
          className="btn ghost block"
          style={{ color: 'var(--bad)', marginTop: 6 }}
          onClick={async () => {
            if (!window.confirm('清除全部题库与答题记录？此操作不可恢复。')) return;
            if (!window.confirm('确认再清一次？')) return;
            await wipeAll();
            await load();
          }}
        >
          清除全部数据
        </button>
      </div>

      <p className="muted" style={{ textAlign: 'center', marginTop: 22, fontSize: 12 }}>
        GAGG v0.1.0 · 本地题库刷题
      </p>
    </div>
  );
}
