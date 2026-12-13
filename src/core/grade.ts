import type { Question } from './types';

export type Given = string | string[] | null;

export interface GradeResult {
  correct: boolean;
  /** 填空逐空结果 */
  blanks?: boolean[];
  /** 大题需自评，暂不判定 */
  pending?: boolean;
}

/** 全角转半角 + 折叠空白 */
export function norm(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else if (code === 0x3000) out += ' ';
    else out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** 填空答案归一化：公式型只剥 $ 与空白，纯文本再降大小写去首尾标点 */
const EDGE_PUNCT =
  /^[\s.,;:!?'"“”‘’()（）\[\]【】。，、；：？！…·～~—]+|[\s.,;:!?'"“”‘’()（）\[\]【】。，、；：？！…·～~—]+$/g;

export function normFill(s: string): string {
  const t = s.trim();
  if (t.includes('$')) {
    return t.replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
  }
  return norm(t).toLowerCase().replace(EDGE_PUNCT, '');
}

/** 多选：集合相等（调用方可传 partial 策略） */
export function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

export function grade(q: Question, given: Given): GradeResult {
  switch (q.type) {
    case 'single':
    case 'judge': {
      const g = typeof given === 'string' ? norm(given).toUpperCase() : '';
      const a = (q.answer?.[0] ?? '').toUpperCase();
      return { correct: g !== '' && g === a };
    }
    case 'multi': {
      const g = Array.isArray(given) ? given.map((x) => x.toUpperCase()) : [];
      const a = (q.answer ?? []).map((x) => x.toUpperCase());
      return { correct: g.length > 0 && sameSet(g, a) };
    }
    case 'fill': {
      const blanks = q.blanks ?? [];
      const g = Array.isArray(given) ? given : [];
      const per = blanks.map((accepts, i) => {
        const v = normFill(g[i] ?? '');
        if (!v) return false;
        return accepts.some((a) => normFill(a) === v);
      });
      return { correct: per.length > 0 && per.every(Boolean), blanks: per };
    }
    case 'essay':
      return { correct: false, pending: true };
  }
}

/** 空作答判断：用于「已答」进度统计 */
export function isAnswered(given: Given): boolean {
  if (given === null || given === undefined) return false;
  if (typeof given === 'string') return given.trim() !== '';
  if (Array.isArray(given)) return given.some((x) => x.trim() !== '');
  return false;
}
