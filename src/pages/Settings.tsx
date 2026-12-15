import { useCallback, useEffect, useState } from 'react';
import { db, getSetting, setSetting, wipeAll } from '../core/db';
import { getAIConfig, saveAIConfig } from '../core/ai';
import { importPackFromFile, removePack } from '../core/pack';
import type { Pack } from '../core/types';

export default function Settings() {
  const [packs, setPacks] = useState<Pack[]>([]);
  const [groupSize, setGroupSize] = useState(0); // 0 = 跟随题库自带值
  const [autoNext, setAutoNext] = useState(true);
  const [shuffleQ, setShuffleQ] = useState(false);
  const [shuffleOpt, setShuffleOpt] = useState(false);
  const [aiBase, setAiBase] = useState('https://api.deepseek.com');
  const [aiKey, setAiKey] = useState('');
  const [aiModel, setAiModel] = useState('deepseek-flash');
  const [aiThinking, setAiThinking] = useState(true);
  const [aiGenAnswer, setAiGenAnswer] = useState(false);
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState('');
  const [loadingTest, setLoadingTest] = useState(false);

  const load = useCallback(async () => {
    setPacks(await db.packs.toArray());
    setGroupSize(await getSetting<number>('groupSize', 0));
    setAutoNext(await getSetting<boolean>('autoNext', true));
    setShuffleQ(await getSetting<boolean>('shuffleQuestions', false));
    setShuffleOpt(await getSetting<boolean>('shuffleOptions', false));
    const ai = await getAIConfig();
    if (ai) {
      setAiBase(ai.baseUrl);
      setAiKey(ai.apiKey);
      setAiModel(ai.model);
      setAiThinking(ai.thinking !== false);
      setAiGenAnswer(!!ai.genAnswer);
    }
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
        <div className="row between" style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 600 }}>AI 录入</div>
          <span className="muted" style={{ fontSize: 12 }}>
            {aiKey ? '已配置' : '未配置'}
          </span>
        </div>

        <div className="muted" style={{ marginBottom: 6 }}>
          接口地址
        </div>
        <input
          className="blank-input"
          value={aiBase}
          onChange={(e) => setAiBase(e.target.value)}
          placeholder="https://api.deepseek.com"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />

        <div className="muted" style={{ margin: '10px 0 6px' }}>
          API Key
        </div>
        <input
          className="blank-input"
          type="password"
          value={aiKey}
          onChange={(e) => setAiKey(e.target.value)}
          placeholder="sk-..."
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />

        <div className="muted" style={{ margin: '10px 0 6px' }}>
          模型（需支持图片输入）
        </div>
        <input
          className="blank-input"
          value={aiModel}
          onChange={(e) => setAiModel(e.target.value)}
          placeholder="deepseek-flash"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />

        <label
          className="row between"
          style={{ marginTop: 12, padding: '10px 0', borderTop: '1px solid var(--border)', cursor: 'pointer' }}
        >
          <span>
            <span style={{ fontWeight: 600 }}>录入时生成答案解析（默认关）</span>
            <span className="muted" style={{ display: 'block', marginTop: 3, fontSize: 12.5, lineHeight: 1.6 }}>
              关闭时只抄原文、不做题，快很多；开启后 AI 会补答案和解析（消耗更多 token 和时间）
            </span>
          </span>
          <input
            type="checkbox"
            checked={aiGenAnswer}
            onChange={(e) => setAiGenAnswer(e.target.checked)}
            style={{ width: 20, height: 20, accentColor: 'var(--primary)', flex: '0 0 auto' }}
          />
        </label>

        <label
          className="row between"
          style={{ marginTop: 12, padding: '10px 0', borderTop: '1px solid var(--border)', cursor: 'pointer' }}
        >
          <span>
            <span style={{ fontWeight: 600 }}>思考模式（默认开）</span>
            <span className="muted" style={{ display: 'block', marginTop: 3, fontSize: 12.5, lineHeight: 1.6 }}>
              开启后 AI 先思考再出题，识图和算式质量更好；关闭则直出，更快但准确率下降
            </span>
          </span>
          <input
            type="checkbox"
            checked={aiThinking}
            onChange={(e) => setAiThinking(e.target.checked)}
            style={{ width: 20, height: 20, accentColor: 'var(--primary)', flex: '0 0 auto' }}
          />
        </label>

        <button
          className="btn primary block"
          style={{ marginTop: 12 }}
          onClick={async () => {
            await saveAIConfig({ baseUrl: aiBase, apiKey: aiKey, model: aiModel, thinking: aiThinking, genAnswer: aiGenAnswer });
            setMsg('AI 配置已保存');
            setTimeout(() => setMsg(''), 1800);
          }}
        >
          保存
        </button>

        <p className="muted" style={{ marginBottom: 0, marginTop: 8, fontSize: 12.5, lineHeight: 1.7 }}>
          Key 只存在本机，除了你自己填的这个接口地址，不会发往任何地方。
        </p>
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
