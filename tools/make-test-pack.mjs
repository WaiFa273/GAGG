/**
 * 生成 Test 示例题库（覆盖全部题型与渲染场景）
 *   node tools/make-test-pack.mjs
 * 产出 content/test.gagg，同时拷一份到 public/ 供 App 内置加载
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'content/test';
const today = new Date().toISOString().slice(0, 10);

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="460" height="300" viewBox="0 0 460 300">
  <rect width="460" height="300" fill="#ffffff"/>
  <line x1="20" y1="250" x2="440" y2="250" stroke="#333333" stroke-width="2"/>
  <path d="M40 250 L400 250 L400 70 Z" fill="#eef5f2" stroke="#333333" stroke-width="2"/>
  <path d="M78 250 A38 38 0 0 0 70 226" fill="none" stroke="#c0392b" stroke-width="1.6"/>
  <text x="84" y="242" font-size="16" fill="#c0392b" font-family="sans-serif">\u03b8</text>
  <g transform="translate(250,145) rotate(-26.6)">
    <rect x="-24" y="-30" width="48" height="30" rx="4" fill="#1f6f5c"/>
  </g>
  <text x="236" y="112" font-size="16" fill="#1f6f5c" font-family="sans-serif">m</text>
  <text x="150" y="285" font-size="13" fill="#666666" font-family="sans-serif">\u5149\u6ed1\u659c\u9762</text>
</svg>`;

const questions = [
  {
    id: 'tst-0001',
    type: 'single',
    course: 'misc',
    seq: 1,
    chapter: '热身',
    difficulty: 1,
    stem: '下列四个数中，是质数的是（　）',
    options: [
      { k: 'A', v: '9' },
      { k: 'B', v: '15' },
      { k: 'C', v: '17' },
      { k: 'D', v: '21' },
    ],
    answer: ['C'],
    analysis: '9 = 3×3，15 = 3×5，21 = 3×7，只有 17 的因数仅有 1 和它本身。',
  },
  {
    id: 'tst-0002',
    type: 'single',
    course: 'misc',
    seq: 2,
    chapter: '公式渲染',
    difficulty: 2,
    stem: '定积分 $\\int_{0}^{1} x^{2}\\,dx$ 的值为（　）',
    options: [
      { k: 'A', v: '$\\dfrac{1}{4}$' },
      { k: 'B', v: '$\\dfrac{1}{3}$' },
      { k: 'C', v: '$\\dfrac{1}{2}$' },
      { k: 'D', v: '$1$' },
    ],
    answer: ['B'],
    analysis: '$$\\int_{0}^{1}x^{2}dx=\\left.\\frac{x^{3}}{3}\\right|_{0}^{1}=\\frac{1}{3}$$',
  },
  {
    id: 'tst-0003',
    type: 'multi',
    course: 'misc',
    seq: 3,
    chapter: '多选题',
    difficulty: 2,
    stem: '下列等式中，对任意集合 $A,B$ 都成立的有（　）',
    options: [
      { k: 'A', v: '$A\\cup B=B\\cup A$' },
      { k: 'B', v: '$A\\cap A=A$' },
      { k: 'C', v: '$A\\cup\\varnothing=A$' },
      { k: 'D', v: '$A-A=A$' },
    ],
    answer: ['A', 'B', 'C'],
    analysis: '$A-A=\\varnothing$，故 D 错误。',
  },
  {
    id: 'tst-0004',
    type: 'fill',
    course: 'misc',
    seq: 4,
    chapter: '填空题',
    difficulty: 1,
    stem: 'The proposal was ______ by the committee after a long debate.',
    blanks: [['approved', 'approve', 'accepted']],
    analysis: '此处需要过去分词构成被动语态，approve 的过去分词是 approved（大小写与首尾标点会被自动忽略）。',
  },
  {
    id: 'tst-0005',
    type: 'fill',
    course: 'misc',
    seq: 5,
    chapter: '双空填空',
    difficulty: 2,
    stem: '以 $v_0=10\\,\\mathrm{m/s}$ 竖直上抛一小球，取 $g=10\\,\\mathrm{m/s^2}$，则到达最高点所用时间 $t=$ ______ s，最大高度 $h=$ ______ m。',
    blanks: [
      ['1', '1s', '1.0'],
      ['5', '5m', '5.0'],
    ],
    analysis: '$t=v_0/g=1\\,\\mathrm{s}$，$h=v_0^2/(2g)=5\\,\\mathrm{m}$。',
  },
  {
    id: 'tst-0006',
    type: 'judge',
    course: 'misc',
    seq: 6,
    chapter: '判断题',
    difficulty: 1,
    stem: '任意两个有理数的和仍然是有理数。',
    answer: ['T'],
    analysis: '有理数集合对加法封闭。',
  },
  {
    id: 'tst-0007',
    type: 'judge',
    course: 'misc',
    seq: 7,
    chapter: '判断题',
    difficulty: 2,
    stem: '若方阵 $A$ 可逆，则其行列式 $|A|$ 一定大于零。',
    answer: ['F'],
    analysis: '可逆只需 $|A|\\neq 0$，例如 $|A|=-2$ 同样可逆。',
  },
  {
    id: 'tst-0008',
    type: 'essay',
    course: 'misc',
    seq: 8,
    chapter: '大题 / 证明',
    difficulty: 3,
    stem: '设 $A,B$ 为任意集合。证明：$A-(A-B)=A\\cap B$。',
    refAnswer:
      '证明集合相等需证双向包含。\n① 任取 $x\\in A-(A-B)$，则 $x\\in A$ 且 $x\\notin A-B$。\n$x\\notin A-B$ 意味着「$x\\notin A$ 或 $x\\in B$」；又已知 $x\\in A$，故必有 $x\\in B$，于是 $x\\in A\\cap B$，即 $A-(A-B)\\subseteq A\\cap B$。\n② 任取 $x\\in A\\cap B$，则 $x\\in A$ 且 $x\\in B$。\n由 $x\\in B$ 得 $x\\notin A-B$，从而 $x\\in A-(A-B)$，即 $A\\cap B\\subseteq A-(A-B)$。\n由 ① ② 得 $A-(A-B)=A\\cap B$。',
  },
  {
    id: 'tst-0009',
    type: 'single',
    course: 'misc',
    seq: 9,
    chapter: '图片题',
    difficulty: 2,
    stem: '如图所示，质量为 $m$ 的物块静止在倾角为 $\\theta$ 的光滑斜面上，则斜面对物块的支持力大小为（　）\n![](img/test-0009.svg)',
    options: [
      { k: 'A', v: '$mg\\cos\\theta$' },
      { k: 'B', v: '$mg\\sin\\theta$' },
      { k: 'C', v: '$mg$' },
      { k: 'D', v: '$mg\\tan\\theta$' },
    ],
    answer: ['A'],
    analysis: '垂直斜面方向受力平衡，$N=mg\\cos\\theta$。图片可点击放大。',
  },
  {
    id: 'tst-0010',
    type: 'single',
    course: 'misc',
    seq: 10,
    chapter: '长文本',
    difficulty: 2,
    stem: '马克思主义理论从广义上说是（　）。这一界定既强调了理论的创立者，也强调了后继者对它的发展，请阅读全部选项后作答。',
    options: [
      { k: 'A', v: '关于无产阶级斗争的性质、目的和解放条件的学说' },
      {
        k: 'B',
        v: '不仅指马克思恩格斯创立的基本理论、基本观点和学说的体系，也包括继承者对它的发展',
      },
      { k: 'C', v: '马克思和恩格斯创立的基本理论、基本观点和基本方法构成的科学体系' },
      { k: 'D', v: '无产阶级争取自身解放和整个人类解放的学说体系' },
    ],
    answer: ['B'],
    analysis: '注意区分「广义」与「狭义」：狭义仅指创始人的学说体系，广义还包括继承者的发展。',
  },
  {
    id: 'tst-0011',
    type: 'fill',
    course: 'misc',
    seq: 11,
    chapter: '词库填空',
    groupId: 'tst-g1',
    difficulty: 2,
    stem: 'Some ______ wait until they have saved enough money before they marry.',
    blanks: [['couple', 'couples']],
  },
  {
    id: 'tst-0012',
    type: 'fill',
    course: 'misc',
    seq: 12,
    chapter: '高难度',
    difficulty: 3,
    stem: '设 $A,B$ 为随机事件，$P(A)=0.5$，$P(B)=0.4$，$P(A\\cup B)=0.7$，则 $P(A\\bar B)=$ ______。',
    blanks: [['0.3', '3/10']],
    analysis: '$P(AB)=P(A)+P(B)-P(A\\cup B)=0.2$，故 $P(A\\bar B)=P(A)-P(AB)=0.3$。',
  },
];

fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'questions.jsonl'), questions.map((q) => JSON.stringify(q)).join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(OUT, 'img', 'test-0009.svg'), SVG, 'utf8');
fs.writeFileSync(
  path.join(OUT, 'pack.json'),
  JSON.stringify(
    {
      format: 'gagg/1',
      packId: 'test',
      title: 'Test 示例题库 · 全题型',
      course: 'misc',
      version: today,
      groupSize: 6,
    },
    null,
    2,
  ),
  'utf8',
);

console.log(`已生成 ${questions.length} 题 → ${OUT}`);
const r = spawnSync('node', ['tools/build-pack.mjs', 'test'], { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);

fs.mkdirSync('public', { recursive: true });
fs.copyFileSync('content/test.gagg', 'public/test.gagg');
console.log('已拷贝到 public/test.gagg（App 内置可加载）');
