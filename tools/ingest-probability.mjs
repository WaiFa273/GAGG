/**
 * 录入概率论两道题（素材：学习通截图 6.2 / 7.1）
 * 演示 AI 调工具的流程：AI 只提供语义内容，编号/校验/落盘由 gagg-tool 负责
 */
import { addQuestion, finalize } from './gagg-tool.mjs';

const course = 'probability';

const q1 = {
  type: 'single',
  chapter: '第 6 章 样本及抽样分布',
  difficulty: 3,
  answerSource: 'ai',
  sourceRef: 'LumaShot/6.2.jpg',
  stem:
    '（教材第 134 页 总习题 6 第 6 题）设 $X_1,X_2,\\cdots,X_n$ 是来自正态总体 $X\\sim N(\\mu,\\sigma^2)$ 的一个样本，$\\bar X$ 为样本均值，记\n\n' +
    '$$S_1^2=\\frac{1}{n-1}\\sum_{i=1}^{n}(X_i-\\bar X)^2,\\qquad S_2^2=\\frac{1}{n}\\sum_{i=1}^{n}(X_i-\\bar X)^2,$$\n\n' +
    '$$S_3^2=\\frac{1}{n-1}\\sum_{i=1}^{n}(X_i-\\mu)^2,\\qquad S_4^2=\\frac{1}{n}\\sum_{i=1}^{n}(X_i-\\mu)^2,$$\n\n' +
    '则服从自由度为 $n-1$ 的 $t$ 分布的随机变量为（　）。',
  options: [
    { k: 'A', v: '$\\dfrac{\\bar X-\\mu}{S_1/\\sqrt{n-1}}$' },
    { k: 'B', v: '$\\dfrac{\\bar X-\\mu}{S_2/\\sqrt{n-1}}$' },
    { k: 'C', v: '$\\dfrac{\\bar X-\\mu}{S_3/\\sqrt{n}}$' },
    { k: 'D', v: '$\\dfrac{\\bar X-\\mu}{S_4/\\sqrt{n}}$' },
  ],
  answer: 'B',
  analysis:
    '由定义 $S_2^2=\\dfrac{n-1}{n}S_1^2$，故 $S_2=\\sqrt{\\dfrac{n-1}{n}}\\,S_1$，于是\n\n' +
    '$$\\frac{\\bar X-\\mu}{S_2/\\sqrt{n-1}}' +
    '=\\frac{\\bar X-\\mu}{\\sqrt{\\frac{n-1}{n}}\\,S_1/\\sqrt{n-1}}' +
    '=\\frac{\\bar X-\\mu}{S_1/\\sqrt{n}}\\sim t(n-1)$$\n\n' +
    '而 $S_3^2,S_4^2$ 中含有总体均值 $\\mu$，且与 $\\bar X$ 不独立，不构成 $t$ 统计量。',
};

const q2 = {
  type: 'single',
  chapter: '第 7 章 参数估计',
  difficulty: 2,
  answerSource: 'ai',
  sourceRef: 'LumaShot/7.1.jpg',
  stem:
    '（教材第 146 页 习题 7.2 第 2 题）设 $X_1,X_2,X_3$ 是来自总体 $X$ 的一个样本，则下列四个统计量中，作为总体数学期望的无偏估计量最有效的是（　）。',
  options: [
    { k: 'A', v: '$\\dfrac{1}{3}X_1+\\dfrac{1}{3}X_2+\\dfrac{1}{3}X_3$' },
    { k: 'B', v: '$\\dfrac{1}{2}X_1+\\dfrac{1}{6}X_2+\\dfrac{1}{3}X_3$' },
    { k: 'C', v: '$\\dfrac{1}{2}X_1+\\dfrac{1}{4}X_2+\\dfrac{1}{4}X_3$' },
    { k: 'D', v: '$2X_1+X_2-2X_3$' },
  ],
  answer: 'A',
  analysis:
    '四项系数和均为 $1$，故都是无偏估计；有效性比较方差 $\\operatorname{Var}(\\hat\\mu)=\\sigma^2\\sum c_i^2$。\n\n' +
    '$$\\text{A}:\\ 3\\times\\frac{1}{9}=\\frac{1}{3}\\approx0.333,\\quad ' +
    '\\text{B}:\\ \\frac{1}{4}+\\frac{1}{36}+\\frac{1}{9}=\\frac{14}{36}\\approx0.389$$\n\n' +
    '$$\\text{C}:\\ \\frac{1}{4}+\\frac{1}{16}+\\frac{1}{16}=\\frac{3}{8}=0.375,\\quad ' +
    '\\text{D}:\\ 4+1+4=9$$\n\n' +
    'A 的方差最小，因而最有效。',
};

for (const [i, q] of [q1, q2].entries()) {
  const r = addQuestion(course, q);
  console.log(`第 ${i + 1} 题 →`, JSON.stringify(r));
}

console.log('\n--- finalize ---');
console.log(JSON.stringify(finalize(course), null, 2));
