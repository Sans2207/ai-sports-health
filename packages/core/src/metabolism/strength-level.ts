/**
 * 力量水平评估
 *
 * ## 为什么代谢引擎需要它
 *
 * 用户没填体脂率，BMR 只能用 Mifflin（只看体重、身高、年龄、性别）。
 * 但同样 70 kg 的两个人，一个体脂 12% 一个体脂 30%，实际 BMR 能差 100+ kcal
 * ——瘦体重才是代谢的发动机。
 *
 * 相对力量（1RM ÷ 体重）与瘦体重占比高度相关：能在同样体重下举起更重的人，
 * 瘦体重占比通常更高。所以用相对力量给瘦体重占比一个**趋势修正**，
 * 让 BMR 的估计在"没体脂率"的情况下也不至于太瞎。
 *
 * ⚠️ 这是趋势修正，不是测量。一旦用户填了体脂率，本模块的结果就只作参考，
 * 直接走 Katch-McArdle。
 */

import type { Gender } from '../domain/constants.ts';
import { round, clamp } from '../units/units.ts';
import {
  LEAN_MASS_RATIO_BY_STRENGTH,
  STRENGTH_LEVEL_LABELS,
  STRENGTH_STANDARDS,
  type StrengthLevel,
} from './constants.ts';

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

export interface StrengthLiftInput {
  /** 动作名（中英文均可，按关键词识别） */
  exerciseName?: string | null;
  /** 该动作的 1RM（kg） */
  oneRmKg: number;
  /** 显式指定标准项 key，优先于名称识别 */
  standardKey?: string | null;
}

export interface StrengthLevelInput {
  lifts: StrengthLiftInput[];
  weightKg: number;
  gender: Gender;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

export interface StrengthLiftResult {
  key: string;
  label: string;
  oneRmKg: number;
  /** 1RM ÷ 体重 */
  ratio: number;
  level: StrengthLevel;
  /** 距离下一档还差多少 kg（已是精英则为 null） */
  toNextLevelKg: number | null;
}

export interface StrengthLevelResult {
  /** 综合水平 */
  level: StrengthLevel;
  levelLabel: string;
  /** 各项明细 */
  lifts: StrengthLiftResult[];
  /** 综合分位 0~1（0=新手，1=精英及以上） */
  score: number;
  /** 估计的瘦体重占比 0~1 */
  leanMassRatio: number;
  /** 是否有足够数据出结论 */
  enoughData: boolean;
  summary: string;
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* 动作名 → 标准项识别                                                 */
/* ------------------------------------------------------------------ */

const KEYWORD_MAP: Array<{ key: string; patterns: RegExp }> = [
  { key: 'squat', patterns: /深蹲|蹲|squat/i },
  { key: 'bench_press', patterns: /卧推|平板推|bench\s*press/i },
  { key: 'deadlift', patterns: /硬拉|deadlift/i },
  { key: 'overhead_press', patterns: /推举|肩推|站姿推|过头推|overhead\s*press|military\s*press/i },
  { key: 'pull_up', patterns: /引体|pull[-\s]?up|chin[-\s]?up/i },
];

export const STANDARD_LIFT_LABELS: Record<string, string> = {
  squat: '深蹲',
  bench_press: '卧推',
  deadlift: '硬拉',
  overhead_press: '推举',
  pull_up: '引体向上',
};

/** 按名称识别标准项；识别不出返回 null */
export function matchStandardLift(name: string | null | undefined): string | null {
  if (!name) return null;
  for (const entry of KEYWORD_MAP) {
    if (entry.patterns.test(name)) return entry.key;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 主函数                                                              */
/* ------------------------------------------------------------------ */

export function assessStrengthLevel(input: StrengthLevelInput): StrengthLevelResult {
  const notes: string[] = [];
  const lifts: StrengthLiftResult[] = [];

  if (input.weightKg <= 0) {
    return emptyResult('缺少体重，无法按相对力量分档');
  }

  /*
    按标准项去重：同一个动作在历史里有多条记录时（例如卧推在两个月里各测过一次 1RM），
    只保留 **1RM 最大的那一条**。

    为什么必须去重（2026-11-02 实测缺陷）：
      · 不去重时 `/api/metabolism` 的 `strength.lifts` 会出现 `bench_press` ×3、
        `deadlift` ×2，同一个「卧推」同时显示 102kg 和 114kg；
      · `facts` 句子会变成病句（同一动作报两个数）；
      · 更严重的是下面「综合水平取中位数」会被重复项拉偏 ——
        一个动作重复三次就等于给它投了三票，中位数不再是「各动作的中位数」。

    为什么取最大值而不是最新值：1RM 是**能力上限**，历史最高那次代表已经达到过的水平。
    取最新会让久未训练的人掉档，而本模块的语义是「你的力量水平」而非「你上周练得怎样」。
    这也与 `toNextLevelKg`（距离下一档还差多少）的口径一致 —— 差值是相对能力上限算的。
  */
  const bestByKey = new Map<string, StrengthLiftInput>();
  for (const lift of input.lifts) {
    const key = lift.standardKey ?? matchStandardLift(lift.exerciseName);
    if (!key) continue;
    if (!Number.isFinite(lift.oneRmKg) || lift.oneRmKg <= 0) continue;
    const previous = bestByKey.get(key);
    if (!previous || lift.oneRmKg > previous.oneRmKg) {
      bestByKey.set(key, { ...lift, standardKey: key });
    }
  }

  for (const lift of bestByKey.values()) {
    const key = lift.standardKey!;
    const standard = STRENGTH_STANDARDS[key];
    if (!standard) continue;

    const thresholds = input.gender === 'female' ? standard.female : standard.male;
    const ratio = lift.oneRmKg / input.weightKg;
    const level = classify(ratio, thresholds);

    // 档位与阈值下标的对应关系：levelIndex = k 表示「已跨过 thresholds[k−1]」，
    // 因此再往上一档的门槛是 thresholds[k]；k 已达 length 说明是最高档。
    const nextThresholdIdx = levelIndex(level);
    const toNext =
      nextThresholdIdx < thresholds.length
        ? round(thresholds[nextThresholdIdx]! * input.weightKg - lift.oneRmKg, 1)
        : null;

    lifts.push({
      key,
      label: STANDARD_LIFT_LABELS[key] ?? key,
      oneRmKg: round(lift.oneRmKg, 1),
      ratio: round(ratio, 3),
      level,
      toNextLevelKg: toNext,
    });
  }

  if (lifts.length === 0) {
    return emptyResult(
      '没有可用于分档的力量记录（需要深蹲/卧推/硬拉/推举/引体其中至少一项的 1RM）',
    );
  }

  /* ---- 综合水平：取各项的中位数档位，避免被单一强项拉高 ---- */
  const indices = lifts.map((l) => levelIndex(l.level)).sort((a, b) => a - b);
  const medianIdx = indices[Math.floor(indices.length / 2)]!;
  const level = LEVEL_ORDER[medianIdx]!;

  /* ---- 综合分位：各项分位的中位数 ---- */
  const scores = lifts.map((l) => liftScore(l, input.gender));
  scores.sort((a, b) => a - b);
  const score = scores[Math.floor(scores.length / 2)]!;

  const leanMassRatio = LEAN_MASS_RATIO_BY_STRENGTH[level];

  if (lifts.length < 3) {
    notes.push(
      `只用了 ${lifts.length} 项做评估，样本偏少；补齐深蹲/卧推/硬拉三项会让判断更准`,
    );
  }
  if (input.gender === 'female') {
    notes.push('分档标准已按女性阈值计算');
  }

  const liftText = lifts
    .map((l) => `${l.label} ${l.oneRmKg}kg（${l.ratio}×体重，${STRENGTH_LEVEL_LABELS[l.level]}）`)
    .join('、');

  const summary =
    `按相对力量评估，你的综合力量水平为**${STRENGTH_LEVEL_LABELS[level]}**。` +
    `明细：${liftText}。` +
    `据此推断瘦体重占比约 ${Math.round(leanMassRatio * 100)}%` +
    `（仅用于无体脂率时的趋势修正，填入实测体脂率后会改用更准的口径）。`;

  return {
    level,
    levelLabel: STRENGTH_LEVEL_LABELS[level],
    lifts,
    score: round(score, 3),
    leanMassRatio,
    enoughData: true,
    summary,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* 内部                                                                */
/* ------------------------------------------------------------------ */

const LEVEL_ORDER: StrengthLevel[] = ['novice', 'beginner', 'intermediate', 'advanced', 'elite'];

function levelIndex(level: StrengthLevel): number {
  return LEVEL_ORDER.indexOf(level);
}

/** ratio 落在哪一档：低于第一档阈值 = 新手，依次往上 */
function classify(ratio: number, thresholds: number[]): StrengthLevel {
  let idx = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (ratio >= thresholds[i]!) idx = i + 1;
  }
  return LEVEL_ORDER[clamp(idx, 0, LEVEL_ORDER.length - 1)]!;
}

/**
 * 单项分位 0~1。
 * 用阈值把 ratio 映射到「第几档 + 档内插值」的连续刻度：
 * 达到第 k 档阈值即得 (k+1)/5 分，档内按到下一档的距离线性补分。
 */
function liftScore(lift: StrengthLiftResult, gender: Gender): number {
  const standard = STRENGTH_STANDARDS[lift.key];
  if (!standard) return 0;
  const thresholds = gender === 'female' ? standard.female : standard.male;

  const idx = levelIndex(lift.level);
  const base = idx / LEVEL_ORDER.length;
  const step = 1 / LEVEL_ORDER.length;

  if (idx === 0) {
    // 新手档：相对第一档阈值线性给分
    const first = thresholds[0]!;
    return clamp((lift.ratio / first) * base, 0, base);
  }

  const lower = thresholds[idx - 1]!;
  const upper = idx < thresholds.length ? thresholds[idx]! : lower * 1.25;
  const t = upper > lower ? clamp((lift.ratio - lower) / (upper - lower), 0, 1) : 1;
  return clamp(base + step * t, 0, 1);
}

function emptyResult(reason: string): StrengthLevelResult {
  return {
    level: 'novice',
    levelLabel: STRENGTH_LEVEL_LABELS.novice,
    lifts: [],
    score: 0,
    leanMassRatio: LEAN_MASS_RATIO_BY_STRENGTH.novice,
    enoughData: false,
    summary: reason,
    notes: [reason],
  };
}
