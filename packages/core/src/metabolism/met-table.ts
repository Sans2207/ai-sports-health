/**
 * MET 代谢当量表（运动类型 → 代谢当量）
 *
 * 数值取自《Compendium of Physical Activities》(Ainsworth et al., 2011)
 * 的对应条目，取「中等强度、业余锻炼者」档位，再按本项目运动类型编码归并。
 *
 * 用法：`净消耗 kcal = (MET − 1) × BMR/1440 × 分钟数`
 *   —— 减去 1 MET 是因为 BMR 那部分无论如何都会消耗，算进运动里就是重复计数。
 *
 * ⚠️ MET 法完全不看个体当下的实际强度，只是人群均值。它在本引擎里
 * 只承担两个角色：① 没有心率数据时的兜底；② 与其他模型融合时的先验。
 * 有心率数据时，心率法权重更高。
 */

import type { SportGroup } from '../domain/sports.ts';

/**
 * 各运动类型的 MET 值。
 * key 与 `SPORT_TYPE_MAP` 的 code 一致（domain/sports.ts）。
 */
export const SPORT_MET: Record<string, number> = {
  // ---------- 力量 ----------
  strength_training: 3.5, // 抗阻训练，一般强度（组间有休息）
  calisthenics: 3.8, // 自重训练
  crossfit: 8.0, // 交叉训练，高强度

  // ---------- 有氧 ----------
  hiit: 8.0, // 高强度间歇
  mixed_aerobics: 6.5, // 混合有氧（含踏板操等）
  rope_skipping: 11.0, // 跳绳，中速
  climbing_machine: 9.0, // 爬楼机
  treadmill_running: 9.0, // 跑步机（约 8 km/h）
  indoor_cycling: 7.0, // 动感单车，中等阻力
  elliptical: 5.0, // 椭圆机
  rowing_machine: 6.5, // 划船机，中等强度

  // ---------- 户外 ----------
  outdoor_running: 9.8, // 户外跑（约 9 km/h）
  trail_running: 10.0, // 越野跑（含起伏）
  walking: 3.5, // 健走（约 5 km/h）
  hiking: 6.0, // 徒步（有爬升）
  cycling: 7.5, // 骑行（16~19 km/h）
  e_bike: 4.0, // 电助力骑行
  mountaineering: 7.0, // 登山
  skiing_alpine: 5.3, // 高山滑雪
  skiing_nordic: 9.0, // 越野滑雪
  skating: 7.0, // 滑冰轮滑
  horse_riding: 5.5, // 骑马
  paragliding: 2.5, // 滑翔伞（多为等待）

  // ---------- 水上 ----------
  swimming: 7.0, // 自由泳，中等强度
  rowing: 7.0, // 划船
  kayaking: 5.0, // 皮划艇
  sailing: 3.0, // 帆船帆板

  // ---------- 球类 ----------
  tennis: 7.3, // 网球，单打
  ball_sports: 7.0, // 球类运动（篮球/羽毛球等）

  // ---------- 柔韧 ----------
  yoga: 2.5, // 瑜伽，哈他
  pilates: 3.0, // 普拉提
  stretching: 2.3, // 拉伸
};

/**
 * 未知运动类型的兜底 MET。
 * 取 5.0（约等于快走/轻度健身），并会在结果里把置信度标为低。
 */
export const DEFAULT_MET = 5.0;

/** 按运动分组给一个兜底 MET，比全局默认更贴近实际 */
export const MET_BY_GROUP: Record<SportGroup, number> = {
  strength: 3.5,
  cardio: 7.0,
  outdoor: 7.0,
  water: 7.0,
  ball: 7.0,
  flexibility: 2.8,
  other: DEFAULT_MET,
};

/** 查 MET：优先精确匹配 code，再退回分组兜底 */
export function lookupMet(sportCode: string, group?: SportGroup): { met: number; known: boolean } {
  const exact = SPORT_MET[sportCode];
  if (exact != null) return { met: exact, known: true };
  if (group && MET_BY_GROUP[group] != null) return { met: MET_BY_GROUP[group], known: false };
  return { met: DEFAULT_MET, known: false };
}

/**
 * 速度 → MET 的动态修正（有氧类，有距离/时长时比固定 MET 更准）。
 *
 * 跑步：ACSM 跑步能耗方程 `VO2 = 0.2 × 速度(m/min) + 0.9 × 速度 + 3.5`，
 *       换算成 MET 即 `VO2 / 3.5`。
 * 走路：ACSM 步行方程 `VO2 = 0.1 × 速度(m/min) + 1.8 × 速度 × 坡度 + 3.5`（平地取坡度 0）。
 * 骑行：`VO2 = 1.8 × 功率(W)/体重 + 7`，无功率时按速度线性近似。
 *
 * @returns MET；无有效输入时返回 null，由调用方退回静态表
 */
export function dynamicMet(
  sportCode: string,
  speedKmh: number | null | undefined,
): number | null {
  if (speedKmh == null || !Number.isFinite(speedKmh) || speedKmh <= 0) return null;
  const mPerMin = (speedKmh * 1000) / 60;

  const isRun =
    sportCode === 'outdoor_running' ||
    sportCode === 'trail_running' ||
    sportCode === 'treadmill_running';
  const isWalk = sportCode === 'walking' || sportCode === 'hiking';

  if (isRun) {
    // ACSM 跑步方程；速度过低（<6 km/h）时它不再适用，交回静态表
    if (speedKmh < 6) return null;
    const vo2 = 0.2 * mPerMin + 0.9 * speedKmh + 3.5;
    return vo2 / 3.5;
  }

  if (isWalk) {
    // 健走时速一般 3~7 km/h；超出范围交回静态表
    if (speedKmh < 2.5 || speedKmh > 7.5) return null;
    const vo2 = 0.1 * mPerMin + 3.5;
    return vo2 / 3.5;
  }

  if (sportCode === 'cycling' || sportCode === 'indoor_cycling') {
    // 骑行按速度线性近似：16 km/h ≈ 7.5 MET，每增减 1 km/h 约 ±0.35 MET
    if (speedKmh < 5) return null;
    return Math.max(3.0, 7.5 + (speedKmh - 16) * 0.35);
  }

  return null;
}
