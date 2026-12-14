/**
 * GAGG 核心类型定义
 * 与 docs/schema.md 严格对应。任何字段改动都要同步更新 docs 与 zod 校验。
 */

export type QType = 'single' | 'multi' | 'fill' | 'judge' | 'essay';

export interface Option {
  k: string; // 'A'..'F'
  v: string;
}

/** 题库中的一道题（静态属性，导入后不再变） */
export interface Question {
  id: string;
  packId: string;
  type: QType;
  course: string;
  seq: number;
  stem: string;
  chapter?: string;
  options?: Option[];
  answer?: string[];
  blanks?: string[][];
  refAnswer?: string;
  analysis?: string;
  difficulty?: number;
  tags?: string[];
  groupId?: string;
  src?: string;
}

/**
 * 用户对某题的答题状态（动态属性）
 * 注意：错题不是标签，而是这里的 wrongCount / mastered。
 */
export interface QStat {
  qid: string;
  packId: string;
  attempts: number;
  correct: number;
  wrongCount: number;
  streak: number; // 连续答对次数，>= MASTER_STREAK 视为掌握
  mastered: 0 | 1; // Dexie 索引不方便用 boolean
  lastSeen?: number;
  lastWrong?: number;
  starred: 0 | 1; // 用户收藏
  userTags?: string[]; // 用户自定义标签（"考前必看"之类）
  note?: string;
}

/** 一次练习中的单题作答 */
export interface SessionAnswer {
  qid: string;
  given: string | string[] | null;
  correct: boolean;
  selfScore?: 0 | 0.5 | 1; // essay 自评
  ms?: number;
  at: number;
}

export type SessionKind = 'group' | 'wrong' | 'random' | 'tag';

/** 一次练习会话。questionIds 是快照，题库更新也不影响历史 */
export interface Session {
  id?: number;
  packId: string;
  kind: SessionKind;
  title: string;
  filter: Record<string, unknown>;
  questionIds: string[];
  cursor: number; // 断点：做到第几题
  answers: SessionAnswer[];
  startedAt: number;
  finishedAt?: number;
  groupIndex?: number; // 分组视图中的组序号，仅用于显示
  groupId?: number; // 关联的分组（groups 表主键），分组内容变动时用来对齐
  /** 选项乱序：qid -> 原本的选项 key 顺序（显示时按位置重排字母，判分仍用原 key） */
  optOrder?: Record<string, string[]>;
}

/**
 * 分组：持久化的题目分组，可手动编辑。
 * 旧版本是「按 seq 切片」算出来的虚拟分组，v2 起改为实体表，
 * 因此每个组可以有任意题目、任意数量。
 */
export interface Group {
  id?: number;
  packId: string;
  groupNo: number; // 1 基，显示与路由用
  questionIds: string[];
  title?: string; // 可选自定义名
  createdAt: number;
  updatedAt?: number;
}

/** 已导入的题库包 */
export interface Pack {
  id: string;
  title: string;
  course: string;
  version: string;
  groupSize: number;
  count: number;
  importedAt: number;
}

export interface PackImage {
  key: string; // `${packId}:img/x.png`
  packId: string;
  blob: Blob;
}

export interface Setting {
  key: string;
  value: unknown;
}

/** 掌握判定阈值：连续答对几次移出错题池 */
export const MASTER_STREAK = 2;
export const DEFAULT_GROUP_SIZE = 50;

export const QTYPE_LABEL: Record<QType, string> = {
  single: '单选',
  multi: '多选',
  fill: '填空',
  judge: '判断',
  essay: '大题',
};

export const DIFF_LABEL: Record<number, string> = { 1: '易', 2: '中', 3: '难' };
