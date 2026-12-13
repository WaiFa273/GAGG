/**
 * 生成「原图 vs KaTeX 渲染」对照页，用来肉眼校验公式识别是否走样
 *   node tools/make-compare.mjs probability .shots/src1.png .shots/src2.png
 */
import fs from 'node:fs';

const [course, ...imgs] = process.argv.slice(2);
if (!course) {
  console.error('用法: node tools/make-compare.mjs <course> <原图1> <原图2> ...');
  process.exit(1);
}

const qs = fs
  .readFileSync(`content/${course}/questions.jsonl`, 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const rows = qs
  .map((q, i) => {
    const img = imgs[i];
    const imgTag = img
      ? `<img src="${encodeURI(img)}" alt="原图 ${i + 1}">`
      : '<div class="noimg">无原图</div>';
    const opts = (q.options ?? [])
      .map((o) => `<div class="opt"><b>${esc(o.k)}</b><span>${esc(o.v)}</span></div>`)
      .join('');
    return `
    <section class="row">
      <div class="side">
        <div class="tag">原始截图 · ${esc(q.src ?? '')}</div>
        ${imgTag}
      </div>
      <div class="side">
        <div class="tag">识别结果 · ${esc(q.id)}</div>
        <div class="paper">
          <div class="stem">${esc(q.stem)}</div>
          <div class="opts">${opts}</div>
          <div class="ans">答案 ${esc((q.answer ?? []).join(''))}</div>
          ${q.analysis ? `<div class="ana"><div class="lab">解析</div>${esc(q.analysis)}</div>` : ''}
        </div>
      </div>
    </section>`;
  })
  .join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>公式识别对照 · ${esc(course)}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js"></script>
<style>
  :root { --bg:#f6f6f4; --card:#fff; --line:#e4e3de; --ink:#1b1b19; --muted:#6d6d67; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink);
         font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  header { padding:20px 24px 0; }
  h1 { font-size:17px; margin:0 0 4px; font-weight:650; }
  header p { margin:0; color:var(--muted); font-size:13px; }
  .row { display:grid; grid-template-columns:1fr 1fr; gap:20px; padding:20px 24px; align-items:start; }
  @media (max-width:900px) { .row { grid-template-columns:1fr; } }
  .tag { font-size:12px; color:var(--muted); margin-bottom:8px; }
  .side img { width:100%; border:1px solid var(--line); border-radius:10px; background:#fff; display:block; }
  .noimg { padding:40px; text-align:center; color:var(--muted); border:1px dashed var(--line); border-radius:10px; }
  .paper { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px 18px; }
  .stem { font-size:15.5px; line-height:1.9; white-space:pre-wrap; }
  .opts { margin-top:12px; display:flex; flex-direction:column; gap:8px; }
  .opt { display:flex; gap:8px; font-size:15px; line-height:1.8; }
  .opt b { flex:0 0 18px; color:var(--muted); font-weight:600; }
  .ans { margin-top:12px; font-size:13px; color:#1f8a5b; font-weight:600; }
  .ana { margin-top:12px; padding:12px; background:#f0efec; border-radius:8px; font-size:14px; line-height:1.85; white-space:pre-wrap; }
  .ana .lab { font-size:11.5px; color:var(--muted); letter-spacing:.4px; margin-bottom:6px; }
  .katex-display { margin:8px 0; overflow-x:auto; overflow-y:hidden; }
</style>
</head>
<body>
<header>
  <h1>公式识别对照 · ${esc(course)}</h1>
  <p>左：学习通原始截图（公式是图片渲染的）　右：识别后由 KaTeX 重新排版的同一道题</p>
</header>
${rows}
<script>
  if (window.renderMathInElement) {
    renderMathInElement(document.body, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: false }
      ],
      throwOnError: false,
      strict: false
    });
  } else {
    window.addEventListener('load', function () {
      renderMathInElement(document.body, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false }
        ],
        throwOnError: false,
        strict: false
      });
    });
  }
</script>
</body>
</html>`;

const out = `.shots/compare-${course}.html`;
fs.mkdirSync('.shots', { recursive: true });
fs.writeFileSync(out, html, 'utf8');
console.log(`已生成 ${out}（${qs.length} 道题）`);
