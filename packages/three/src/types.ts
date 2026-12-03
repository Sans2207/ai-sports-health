/**
 * 3D 的标准化数据接口（规格 §5.4 ⑤「数据与渲染分离」）
 *
 * 强制约定：3D 组件**只消费本文件定义的结构**，不读数据库、不调 API、
 * 不认识 Prisma / Recipe / Workout 这些业务模型。
 * 好处：
 *  ① 换渲染实现（R3F → 别的）不用动数据侧；
 *  ② 3D 可以完全离线用假数据开发；
 *  ③ 2D 降级组件复用同一份数据，保证两种呈现说的是同一件事。
 */

/** 16 个肌群（与 wger muscles.json 的粒度对齐，规格 §4.10.2） */
export const MUSCLE_IDS = [
  'chest',
  'back',
  'lats',
  'traps',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'abs',
  'obliques',
  'glutes',
  'quads',
  'hamstrings',
  'calves',
  'neck',
  'lower_back',
] as const;

export type MuscleId = (typeof MUSCLE_IDS)[number];

export const MUSCLE_LABELS: Record<MuscleId, string> = {
  chest: '胸',
  back: '背',
  lats: '背阔肌',
  traps: '斜方肌',
  shoulders: '肩',
  biceps: '肱二头',
  triceps: '肱三头',
  forearms: '前臂',
  abs: '腹直肌',
  obliques: '腹斜肌',
  glutes: '臀',
  quads: '股四头',
  hamstrings: '腘绳肌',
  calves: '小腿',
  neck: '颈',
  lower_back: '下背',
};

/** 该肌群在人体图上属于正面还是背面（wger 的 is_front 字段，规格 §4.10.2） */
export const MUSCLE_SIDE: Record<MuscleId, 'front' | 'back'> = {
  chest: 'front',
  back: 'back',
  lats: 'back',
  traps: 'back',
  shoulders: 'front',
  biceps: 'front',
  triceps: 'back',
  forearms: 'front',
  abs: 'front',
  obliques: 'front',
  glutes: 'back',
  quads: 'front',
  hamstrings: 'back',
  calves: 'back',
  neck: 'back',
  lower_back: 'back',
};

/**
 * 单块肌群的训练明细（"这块肌肉是被哪些动作练到的"）。
 *
 * 为什么需要它：用户点开一块肌肉时，只看到"胸 18%"是不够的 ——
 * 他想知道的是"我这周的胸是怎么练的"，也就是具体哪几个动作、各贡献多少。
 */
export interface MuscleExerciseStat {
  /** 动作名（如"杠铃卧推"） */
  name: string;
  /** 该动作对这个肌群贡献的容量（已按主/次肌肉折算） */
  volumeKg: number;
  /** 该动作做了几组（非热身） */
  sets: number;
  /** true = 这个动作以此肌群为主练；false = 仅协同参与（容量按 50% 折算） */
  primary: boolean;
}

/** 单块肌群的负荷（0~1，1 = 本周练到位） */
export interface MuscleLoad {
  muscle: MuscleId;
  /** 归一化后的训练量 0~1 */
  load: number;
  /** 原始容量（kg），用于 tooltip */
  volumeKg: number;
  /**
   * 贡献最大的前几个动作（按容量降序）。
   * 可选：只有数据库数据源会带，demo 数据没有明细。
   */
  exercises?: MuscleExerciseStat[];
  /** 该肌群一共被多少个不同动作练到（可能大于 exercises.length） */
  exerciseCount?: number;
}

/** 3D/2D 渲染统一消费的数据集 */
export interface VisualDataSet {
  /** 热量：主卡与哑铃配重片数都用它 */
  calorie: {
    targetKcal: number;
    intakeKcal: number;
    burnedKcal: number;
    /** 完成度 0~1+（可超过 1，超出部分界面用危险色） */
    completion: number;
    remainingKcal: number;
  };
  /** 三大营养素供能占比（三项合计 ≈ 1） */
  macros: {
    protein: number;
    fat: number;
    carbs: number;
  };
  /** 身体形态参数（驱动体型参数化，规格 §16.2 S4） */
  body: {
    weightKg: number | null;
    targetWeightKg: number | null;
    bmi: number | null;
    bodyFatPct: number | null;
  };
  /** 训练概况 */
  training: {
    weeklySessions: number;
    weeklyVolumeKg: number;
    /** ACWR 比值，null = 数据不足 */
    acwrRatio: number | null;
  };
  /** 各肌群负荷（驱动 S4 肌肉热力图） */
  muscleLoad: MuscleLoad[];
  /** 食材缺口（驱动 S2 食材拆解：缺什么吃什么） */
  foodGaps?: Array<{
    label: string;
    /** 已达成比例 0~1；<1 的用线框幽灵表示"还差" */
    achieved: number;
  }>;
  /**
   * 近 N 天训练负荷（驱动 S5 负荷曲面，规格 §16.2 S5「近 30 天 × 时间曲面」）
   *
   * 为什么是可选：这是**唯一一个需要历史数据**的字段。
   * 新装用户前几周没有历史，没数据时 S5 会画一个"休息面"并明确提示，
   * 而不是画一张空的曲面（空曲面比没有信息更糟）。
   * 约定：数组按日期**升序**，尾部是最近一天；`load` 的单位由后端决定
   * （本包只按窗口内峰值归一化，不关心是 TRIMP、volume 还是 RPE）。
   */
  loadSurface?: Array<{
    /** ISO 日期 `YYYY-MM-DD`（只用于图例/文案，不参与排序） */
    date: string;
    /** 当日训练负荷原始值（≥0） */
    load: number;
  }>;
}

/** 兜底数据集：数据还没算出来时用它，保证 3D 不因为 null 崩掉 */
export function emptyVisualDataSet(): VisualDataSet {
  return {
    calorie: { targetKcal: 0, intakeKcal: 0, burnedKcal: 0, completion: 0, remainingKcal: 0 },
    macros: { protein: 0, fat: 0, carbs: 0 },
    body: { weightKg: null, targetWeightKg: null, bmi: null, bodyFatPct: null },
    training: { weeklySessions: 0, weeklyVolumeKg: 0, acwrRatio: null },
    muscleLoad: [],
    // 显式给空数组而不是省略：让"字段存在但没数据"和"字段不存在"能被区分开，
    // S5 借此决定画休息面还是提示缺数据。
    loadSurface: [],
  };
}

/**
 * 由肌群容量表生成负荷：以"本周最高容量"为 1 做归一化。
 * 这样不同人（不同绝对重量）看到的图都是可比的。
 *
 * ⚠️ 入参用 `& Partial<Pick<MuscleLoad, 'exercises' | 'exerciseCount'>>`
 * 而不是只收 `{muscle, volumeKg}`：调用方（数据库数据源）会一并传来
 * "这块肌肉被哪些动作练到"的明细，`...row` 展开时必须原样保留，
 * 否则前端 hover 面板就拿不到动作列表了。
 */
export function normalizeMuscleLoad(
  rows: Array<
    { muscle: MuscleId; volumeKg: number } & Partial<Pick<MuscleLoad, 'exercises' | 'exerciseCount'>>
  >,
): MuscleLoad[] {
  const max = rows.reduce((m, row) => Math.max(m, row.volumeKg), 0);
  if (max <= 0) return rows.map((row) => ({ ...row, load: 0 }));

  return rows
    .map((row) => ({ ...row, load: Math.round((row.volumeKg / max) * 1000) / 1000 }))
    .sort((a, b) => b.volumeKg - a.volumeKg);
}
