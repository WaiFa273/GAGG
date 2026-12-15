/**
 * 题目去重：纯算法比对，不调模型、不花钱。
 * 思路：题干归一化（去 LaTeX 命令、空白、标点）后取字符二元组，算 Dice 相似度。
 */

/** 归一化题干：小写、去 LaTeX 命令、去 markdown 图片引用、去空白与常见标点 */
export function normalizeStem(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // 去掉 ![](img/xxx.jpg)，带图题只比题干文字
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 普通链接保留文字
    .toLowerCase()
    .replace(/\\[a-z]+/gi, '') // \frac \cup 之类的命令名
    .replace(/[{}$^_\s，。、；：？！,.;:?!'"“”‘’`()（）\[\]【】<>《》~-]/g, '');
}

function bigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

/** Dice 相似度 0~1（基于字符二元组） */
export function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return (2 * inter) / (a.size + b.size);
}

export interface DupMatch<T> {
  item: T;
  score: number;
}

export interface DupResult<T = unknown> {
  /** 与题库已有题相似 */
  pack: DupMatch<T>[];
  /** 与本批待确认的其他题相似 */
  batch: DupMatch<{ index: number; stem: string }>[];
}

/**
 * 计算待确认列表里每道题的疑似重复。
 * @param items 当前待确认题目（stem）
 * @param packPool 题库已有题（至少要 id + stem）
 * @param threshold 相似度阈值，默认 0.82
 */
export function findDuplicates<T extends { stem: string }>(
  items: string[],
  packPool: T[],
  threshold = 0.82,
): DupResult<T>[] {
  const norm = (s: string) => bigrams(normalizeStem(s));
  const itemSets = items.map(norm);
  const packSets = packPool.map((p) => ({ p, set: norm(p.stem) }));

  return items.map((_, i) => {
    const a = itemSets[i];
    const pack: DupMatch<T>[] = [];
    for (const { p, set } of packSets) {
      const s = diceSimilarity(a, set);
      if (s >= threshold) pack.push({ item: p, score: s });
    }
    pack.sort((x, y) => y.score - x.score);

    const batch: DupMatch<{ index: number; stem: string }>[] = [];
    items.forEach((_, j) => {
      if (j === i) return;
      const s = diceSimilarity(a, itemSets[j]);
      if (s >= threshold) batch.push({ item: { index: j, stem: items[j] }, score: s });
    });
    batch.sort((x, y) => y.score - x.score);

    return { pack, batch };
  });
}
