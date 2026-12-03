/**
 * 配重台的纯几何 / 业务口径（S13 v3）
 *
 * 这个文件是 `PlateRack.tsx` 的大脑：把「今日热量完成度」换成
 * 「一根杠上装了几片、每片多大、空着几片」。
 *
 * 为什么必须在纯函数里：
 *   3D 画面本身测不了（无头环境没有 GPU 也要能跑测试），
 *   但"完成度 60% 该装 4 片还是 3 片""一片都没有时该不该画幽灵片"
 *   是**业务口径**，写错在画面上根本看不出来（3 片和 4 片都不刺眼），
 *   所以必须由单测锁住。
 *
 * 不 import three / React —— 服务端与 `node --test` 都能直接用。
 */

import type { VisualDataSet } from '../types.ts';

/* ================================================================== */
/* 口径常量                                                            */
/* ================================================================== */

/**
 * 每侧最多 6 片（真实健身房杠铃常见 5–6 片/侧）。
 * ⚠️ 与 `plate-summary.ts` 里的同名常量**必须相等**（那边是 S1 哑铃时代的口径）。
 *    这里重新声明而不是复用，是为了让本模块保持零依赖、可独立测试；
 *    单测里有一条断言两者一致（见 test/barbell-plan.test.ts）。
 */
export const MAX_PLATES_PER_SIDE = 6;

/**
 * 片的外径阶梯（世界单位）：从内到外逐渐变小。
 *
 * 这是真实配重片的排列方式吗？—— 不是，真实的片是按重量从大到小往外套，
 * 也就是**内大外小**。这里刻意照抄真实：大配重先装，小配重补差，
 * 所以最里面那片最大、最外面那片最小。看起来才像"真的装过"。
 */
export const PLATE_RADII = [0.62, 0.56, 0.5, 0.44, 0.38, 0.32] as const;

/** 片的厚度阶梯：越小的片越薄（真实配重片也是如此） */
export const PLATE_THICKNESS = [0.085, 0.078, 0.07, 0.062, 0.054, 0.046] as const;

/** 片边缘倒角环的相对半径（0~1） */
export const PLATE_TRIM = 0.9;

/** 相邻两片的间隙：留一点点缝，读作"一摞片"而不是"一根柱子" */
export const PLATE_GAP = 0.012;

/* ================================================================== */
/* 类型                                                                */
/* ================================================================== */

export interface PlateSlot {
  /** 从内到外的序号 0..5 */
  index: number;
  /** 是否已装载（= 完成度覆盖到了这一片） */
  loaded: boolean;
  /** x 轴位置（距杆中心，世界单位）；负值在左半侧 */
  x: number;
  /** y 轴位置（片是竖着套在杆上的，所以 y 恒为 0 附近；这里保留字段给装配动画） */
  y: number;
  /** 外径 */
  radius: number;
  /** 厚度 */
  thickness: number;
}

export interface BarbellPlan {
  /** 6 个片位（两侧对称，但只描述正侧；负侧由渲染层镜像） */
  slots: PlateSlot[];
  /** 已装载片数（0~6） */
  loadedCount: number;
  /** 完成度 0~1（夹紧后） */
  fill: number;
  /** 杆的半长 */
  barHalfLength: number;
  /** 杆半径 */
  barRadius: number;
  /** 卡箍半径 */
  sleeveRadius: number;
  /** 整体朝向（弧度）：给一个略侧的角度，一上来就看得到"厚度" */
  yaw: number;
  /** 地面柔影的 y 位置 */
  groundY: number;
  /** 地面柔影尺寸 */
  shadowSize: number;
  /** 无障碍摘要（2D 版共用同一句） */
  summary: string;
}

/* ================================================================== */
/* 安全取值                                                            */
/* ================================================================== */

/** NaN / 负 / 非有限 → 0；>1 → 1（Infinity 也封顶到 1） */
export function safe01(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return n > 0 ? 1 : 0;
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

/** 允许超过 1 的原始值（完成度可以 >100%，语义由上层处理） */
export function safePositive(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n;
}

/* ================================================================== */
/* 完成度 → 片数                                                        */
/* ================================================================== */

/**
 * 完成度 → 已装载片数。
 *
 * ⚠️ 这里用 **Math.round** 而不是 floor，是刻意的：
 *   0.5（一半）应该显示 3 片而不是 2 片 —— 因为 6 片的一半就是 3 片，
 *   用 floor 会让"正好一半"看起来像"不到一半"。
 *   边界：完成度 0 → 0 片；完成度 ≥1 → 满 6 片。
 */
export function plateCountFor(completion: number): number {
  const fill = safe01(completion);
  return Math.round(fill * MAX_PLATES_PER_SIDE);
}

/** 反查：这一片对应多少百分比（用于点片的提示文案） */
export function percentForPlate(index: number): number {
  return Math.round(((index + 1) / MAX_PLATES_PER_SIDE) * 100);
}

/* ================================================================== */
/* 主入口                                                              */
/* ================================================================== */

export function buildBarbellPlan(data: VisualDataSet): BarbellPlan {
  const completion = safePositive(data?.calorie?.completion);
  const fill = safe01(completion);
  const loadedCount = plateCountFor(completion);

  const barRadius = 0.032;
  const sleeveRadius = 0.052;

  /*
   * ⚠️ 片位起点必须**在卡箍之外**，否则会有两个观感 bug：
   *    ① 片和卡箍重叠 → 看起来像"片穿模了"；
   *    ② 片的堆叠把杆吃掉了 → 整根杠读成"一坨"，看不出是杠铃。
   * 这里把起点推到 1.28（卡箍中心 1.06 + 卡箍半宽 0.22 + 一点余量），
   * 保证杆有足够的"裸露段"露出来，这是"杠铃"能被认出来的关键。
   */
  const startX = 1.28;
  let cursor = startX;

  const slots: PlateSlot[] = PLATE_RADII.map((radius, index) => {
    const thickness = PLATE_THICKNESS[index] ?? 0.05;
    const x = cursor + thickness / 2;
    cursor += thickness + PLATE_GAP;
    return {
      index,
      loaded: index < loadedCount,
      x,
      // 片竖着套在杆上：中心与杆同高（y=0）
      y: 0,
      radius,
      thickness,
    };
  });

  const barHalfLength = cursor + 0.2;

  return {
    slots,
    loadedCount,
    fill,
    barHalfLength,
    barRadius,
    sleeveRadius,
    /**
     * 杠的整体朝向（绕 Y 轴）。
     *
     * 0 表示杠沿 X 轴**横平**摆在画面里 —— 这是最容易被认出来的姿态
     * （横着的杠铃一眼就是杠铃）。早先给了 -0.42 想做成"斜向更有动感"，
     * 结果是近端被裁、远端太小，反而更难读。
     * 这里给一个很小的 -0.08：几乎横平，但保留一点点透视，
     * 让两侧的片厚度略有差别（读作"有纵深"而不是"平贴"）。
     */
    yaw: -0.08,
    groundY: -0.9,
    shadowSize: barHalfLength * 2.2,
    summary: barbellSummary(data, completion, loadedCount),
  };
}

/**
 * 无障碍摘要：2D / 3D **共用这一句**（降级不换结论）。
 * 只陈述事实，不做鼓励性评价。
 */
export function barbellSummary(
  data: VisualDataSet,
  completion = safePositive(data?.calorie?.completion),
  loadedCount = plateCountFor(completion),
): string {
  const percent = Math.round(safe01(completion) * 100);
  const remaining = Math.round(data?.calorie?.remainingKcal ?? 0);

  const parts = [`今日热量完成度 ${percent}%，已装载 ${loadedCount} / ${MAX_PLATES_PER_SIDE} 片`];
  if (remaining > 0) parts.push(`还可摄入 ${remaining} 千卡`);
  else if (remaining < 0) parts.push(`已超出 ${Math.abs(remaining)} 千卡`);

  const target = Math.round(data?.calorie?.targetKcal ?? 0);
  if (target > 0) parts.push(`今日预算 ${target} 千卡`);

  return parts.join('，');
}

/**
 * 批量校验：给页面/测试用，回答"这套几何合不合理"。
 * 主要挡三类：片位置重叠、半径不减、片数越界。
 */
export function validatePlan(plan: BarbellPlan): string[] {
  const issues: string[] = [];

  if (plan.loadedCount < 0 || plan.loadedCount > MAX_PLATES_PER_SIDE) {
    issues.push(`片数越界：${plan.loadedCount}`);
  }

  for (let i = 1; i < plan.slots.length; i += 1) {
    const prev = plan.slots[i - 1];
    const cur = plan.slots[i];
    if (prev && cur) {
      // 后一片必须比前一片更靠外
      if (cur.x <= prev.x) issues.push(`第 ${i} 片没有比第 ${i - 1} 片更靠外`);
      // 半径必须递减（真实配重片：大配重在内、小配重在外）
      if (cur.radius >= prev.radius) issues.push(`第 ${i} 片的半径没有递减`);
    }
  }

  return issues;
}
