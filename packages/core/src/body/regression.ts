/**
 * 热量缺口 ↔ 体重变化回归分析（规格 B5，差异化功能）
 *
 * - 最小二乘线性回归
 * - 理论换算：7700 kcal ≈ 1 kg 脂肪
 * - 输出「日均缺口 / 实际周均变化 / 与理论偏差」和一句人话结论
 */

import { KCAL_PER_KG_BODY_FAT } from '../domain/constants.ts';
import { round, safeDivide } from '../units/units.ts';

export interface RegressionPoint {
  x: number;
  y: number;
}

export interface LinearRegressionResult {
  /** 斜率（y 每单位 x 的变化量） */
  slope: number;
  intercept: number;
  /** 决定系数 R²，0~1，越高拟合越好 */
  r2: number;
  /** 样本数 */
  n: number;
}

/**
 * 最小二乘线性回归 y = slope·x + intercept。
 * 样本 <2 时 slope = 0、r2 = 0（调用方应据此提示「数据不足」）。
 */
export function linearRegression(points: RegressionPoint[]): LinearRegressionResult {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: n === 1 ? points[0]!.y : 0, r2: 0, n };

  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }

  if (sxx === 0) return { slope: 0, intercept: meanY, r2: 0, n };

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);

  return { slope: round(slope, 5), intercept: round(intercept, 3), r2: round(r2, 4), n };
}

export interface DeficitWeightDay {
  /** YYYY-MM-DD */
  date: string;
  /** 当日热量缺口（kcal，正数=缺口 / 摄入 < 消耗） */
  deficitKcal: number;
  /** 当日体重（kg），缺失则该天不参与拟合 */
  weightKg?: number | null;
}

export interface DeficitWeightAnalysis {
  /** 参与分析的天数 */
  sampleDays: number;
  /** 日均缺口（kcal） */
  avgDeficitKcal: number;
  /** 回归得到的实际周均体重变化（kg，负数=掉秤） */
  actualWeeklyChangeKg: number;
  /** 按 7700 kcal/kg 推出的理论周均变化（kg，负数=掉秤） */
  theoreticalWeeklyChangeKg: number;
  /** 实际与理论的偏差百分比（绝对值） */
  deviationPct: number | null;
  /** 拟合优度 */
  r2: number;
  /** 是否数据量足够（<7 天视为不足） */
  enoughData: boolean;
  /** 结论文案（可直接展示在卡片上） */
  summary: string;
  /** 回归线两端点，便于前端直接画拟合线 */
  fitLine: [RegressionPoint, RegressionPoint] | null;
}

/**
 * 分析热量缺口与体重变化的关系。
 *
 * @param days 按日期升序排列的每日数据
 */
export function analyzeDeficitVsWeight(days: DeficitWeightDay[]): DeficitWeightAnalysis {
  // 只保留有体重且日期合法的样本
  const usable = days
    .map((d, i) => ({ ...d, x: i }))
    .filter(
      (d): d is DeficitWeightDay & { x: number; weightKg: number } =>
        typeof d.weightKg === 'number' && Number.isFinite(d.weightKg) && d.weightKg > 0,
    );

  const sampleDays = usable.length;
  const avgDeficitKcal =
    usable.length > 0 ? usable.reduce((s, d) => s + d.deficitKcal, 0) / usable.length : 0;
  const theoreticalWeeklyChangeKg = (-avgDeficitKcal * 7) / KCAL_PER_KG_BODY_FAT;

  const reg = linearRegression(usable.map((d) => ({ x: d.x, y: d.weightKg })));
  // 斜率是「每天变化 kg」，回归的 x 是数组下标（天），故 ×7 得周变化
  const actualWeeklyChangeKg = reg.slope * 7;

  const deviationPct =
    theoreticalWeeklyChangeKg !== 0
      ? Math.abs(safeDivide(actualWeeklyChangeKg - theoreticalWeeklyChangeKg, theoreticalWeeklyChangeKg)! * 100)
      : null;

  const enoughData = sampleDays >= 7;

  const fitLine: [RegressionPoint, RegressionPoint] | null =
    sampleDays >= 2
      ? [
          { x: usable[0]!.x, y: round(reg.intercept + reg.slope * usable[0]!.x, 2) },
          {
            x: usable[sampleDays - 1]!.x,
            y: round(reg.intercept + reg.slope * usable[sampleDays - 1]!.x, 2),
          },
        ]
      : null;

  const summary = enoughData
    ? `按你最近 ${sampleDays} 天数据，日均缺口 ${Math.round(avgDeficitKcal)} kcal，` +
      `实际周均${actualWeeklyChangeKg <= 0 ? '掉秤' : '增重'} ${Math.abs(round(actualWeeklyChangeKg, 2))} kg，` +
      (deviationPct == null ? '理论值偏差暂无法计算' : `与理论值偏差 ${Math.round(deviationPct)}%`)
    : `数据不足（当前 ${sampleDays} 天），至少累积 7 天「有体重记录 + 有饮食记录」的数据才能给出结论`;

  return {
    sampleDays,
    avgDeficitKcal: round(avgDeficitKcal, 0),
    actualWeeklyChangeKg: round(actualWeeklyChangeKg, 2),
    theoreticalWeeklyChangeKg: round(theoreticalWeeklyChangeKg, 2),
    deviationPct: deviationPct == null ? null : round(deviationPct, 0),
    r2: reg.r2,
    enoughData,
    summary,
    fitLine,
  };
}

/** 由体重序列计算移动平均（规格 B3：曲线支持移动平均） */
export function movingAverage(values: number[], window: number): Array<number | null> {
  if (window <= 0) return values.map(() => null);
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i]!;
    if (i >= window) sum -= values[i - window]!;
    out.push(i >= window - 1 ? round(sum / window, 2) : null);
  }
  return out;
}
