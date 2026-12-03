/**
 * 自适应代谢引擎测试
 * 运行：node --test packages/core/test/
 *
 * 本文件的核心测试是「**反推能还原真值**」：
 * 先造一份「已知真实 BMR / 活动系数 / 摄入」的合成数据，
 * 再让引擎去反推，看能不能把真值找回来。
 * 这比"跑通不报错"有意义得多——公式抄错、符号写反都会在这里暴露。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { calcBmr } from '../src/body/bmr.ts';
import { predictMetabolicTrend, predictTomorrow } from '../src/metabolism/adaptive-bmr.ts';
import { calibrateEnergyBalance, type EnergyBalanceDay } from '../src/metabolism/energy-balance.ts';
import {
  estimateExerciseEnergy,
  keytel,
  learnPersonalFactor,
  resolveVo2max,
} from '../src/metabolism/exercise-energy.ts';
import {
  accumulateHr,
  createLiveEnergySession,
  liveEnergySnapshot,
  liveRatePerMinute,
} from '../src/metabolism/live.ts';
import { dynamicMet, lookupMet } from '../src/metabolism/met-table.ts';
import { buildMetabolicSnapshot } from '../src/metabolism/snapshot.ts';
import { assessStrengthLevel, matchStandardLift } from '../src/metabolism/strength-level.ts';

/* ================================================================== */
/* 工具：造合成数据                                                    */
/* ================================================================== */

/**
 * 造一段「真实代谢已知」的数据。
 *
 * 能量守恒决定了：`摄入 − 总消耗 = 体重变化 × 7700`。
 * 反过来给定摄入与目标体重趋势，就能推出每天该称出多少体重。
 */
function synthDays(opts: {
  days: number;
  startWeightKg: number;
  /** 真实每日总消耗（BMR × 活动系数 + 运动） */
  trueExpenditureKcal: number;
  avgIntakeKcal: number;
  steps?: number | null;
  /** 体重噪声（kg），默认 0（完美数据） */
  noise?: (i: number) => number;
}): EnergyBalanceDay[] {
  const { days, startWeightKg, trueExpenditureKcal, avgIntakeKcal } = opts;
  // 每日体重变化 = (摄入 − 消耗) / 7700
  const dailyDelta = (avgIntakeKcal - trueExpenditureKcal) / 7700;
  const out: EnergyBalanceDay[] = [];
  for (let i = 0; i < days; i++) {
    const iso = isoDate(i);
    out.push({
      date: iso,
      intakeKcal: avgIntakeKcal,
      weightKg: startWeightKg + dailyDelta * i + (opts.noise?.(i) ?? 0),
      exerciseNetKcal: 0,
      steps: opts.steps === undefined ? 10000 : opts.steps,
    });
  }
  return out;
}

/** 从 2026-01-01 起第 i 天 */
function isoDate(i: number): string {
  const d = new Date(2026, 0, 1 + i);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ================================================================== */
/* 1. 能量平衡反推：能还原真值吗                                       */
/* ================================================================== */

test('标定 · 完美数据下能精确还原实测总消耗与个性化 BMR', () => {
  // 真值：BMR 1700，活动系数 1.5 → 非运动消耗 2550；无运动
  const TRUE_BMR = 1700;
  const TRUE_AF = 1.5;
  const TRUE_EXPENDITURE = TRUE_BMR * TRUE_AF; // 2550
  const INTAKE = 2200;

  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: TRUE_EXPENDITURE,
    avgIntakeKcal: INTAKE,
    // 10000 步 → 1.2 + 0.03×10 = 1.5，与真值活动系数一致
    steps: 10000,
  });

  const r = calibrateEnergyBalance({
    days,
    formulaBmr: TRUE_BMR,
    declaredActivityFactor: 1.2,
  });

  assert.equal(r.ok, true, `标定应当成功：${r.reason}`);
  assert.equal(r.measuredExpenditureKcal, TRUE_EXPENDITURE, '实测总消耗应等于真值 2550');
  assert.equal(r.adaptedBmrKcal, TRUE_BMR, '个性化 BMR 应还原为 1700');
  assert.equal(r.adaptationFactor, 1, '代谢适应系数应为 1（公式恰好命中）');
  assert.equal(r.activityFactor, TRUE_AF, '活动系数应由步数推出 1.5');
  assert.equal(r.activityFactorSource, 'steps');
  assert.equal(r.weightNoiseKg, 0, '完美数据残差应为 0');

  // 体重趋势 = (2200 − 2550)/7700 × 7 = −0.3182 kg/周
  assert.ok(
    Math.abs(r.trendKgPerWeek - (-350 / 7700) * 7) < 0.01,
    `体重趋势应约 −0.32 kg/周，实得 ${r.trendKgPerWeek}`,
  );
});

test('标定 · 公式高估代谢时，适应系数如实反映低于 1', () => {
  // 真值 BMR 只有 1600，但公式给 1700（公式高估 6.25%）
  const TRUE_BMR = 1600;
  const TRUE_AF = 1.5;
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: TRUE_BMR * TRUE_AF, // 2400
    avgIntakeKcal: 2400,
    steps: 10000,
  });

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.2 });

  assert.equal(r.ok, true);
  assert.equal(r.measuredExpenditureKcal, 2400);
  assert.equal(r.adaptedBmrKcal, 1600, '应反推出真实 BMR 1600，而不是照抄公式的 1700');
  assert.equal(r.adaptationFactor, 0.941, '适应系数应为 1600/1700 ≈ 0.941');
});

test('标定 · 单次异常称重被稳健拟合剔除，不影响结论', () => {
  const TRUE_BMR = 1700;
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: TRUE_BMR * 1.5,
    avgIntakeKcal: 2200,
    steps: 10000,
    // 第 10 天穿着外套称了一次，多出 2 kg
    noise: (i) => (i === 10 ? 2 : 0),
  });

  const r = calibrateEnergyBalance({ days, formulaBmr: TRUE_BMR, declaredActivityFactor: 1.2 });

  assert.equal(r.ok, true);
  assert.equal(r.measuredExpenditureKcal, 2550, '离群点应被剔除，结论不受影响');
  assert.equal(r.adaptedBmrKcal, 1700);
});

test('标定 · 体重记录不足时拒绝出结论，不编数字', () => {
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  }).map((d, i) => ({ ...d, weightKg: i < 5 ? d.weightKg : null }));

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.2 });

  assert.equal(r.ok, false);
  assert.equal(r.adaptedBmrKcal, 0, '数据不足时不得给出 BMR 数值');
  assert.equal(r.measuredExpenditureKcal, 0, '数据不足时不得给出消耗数值');
  assert.match(r.reason ?? '', /体重记录只有 5 天/);
});

test('标定 · 饮食覆盖率过低时拒绝出结论', () => {
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  }).map((d, i) => ({ ...d, intakeKcal: i < 8 ? d.intakeKcal : null }));

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.2 });

  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /饮食记录覆盖 29%/);
});

test('标定 · 体重趋势荒谬（记录集中在少数几天）时拒绝出结论', () => {
  // 前 10 天每天称，但体重掉了 8 kg（0.89 kg/天，折合 6.2 kg/周）——明显是数据问题
  const days: EnergyBalanceDay[] = Array.from({ length: 28 }, (_, i) => ({
    date: isoDate(i),
    intakeKcal: 2200,
    weightKg: i < 10 ? 80 - i * 0.889 : null,
    steps: 10000,
  }));

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.2 });

  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /超出可信范围/);
});

test('标定 · 缺步数时退回自填档位并给出警告', () => {
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: 1700 * 1.5,
    avgIntakeKcal: 2200,
    steps: null,
  });

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.5 });

  assert.equal(r.ok, true);
  assert.equal(r.activityFactorSource, 'declared');
  assert.equal(r.activityFactor, 1.5);
  assert.ok(r.warnings.some((w) => w.includes('缺少步数数据')));
});

/* ================================================================== */
/* 2. 代谢适应系数与活动系数的自洽性                                   */
/* ================================================================== */

test('标定 · 分解结果自洽：个性化BMR × 活动系数 + 运动消耗 = 实测总消耗', () => {
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  });

  const r = calibrateEnergyBalance({ days, formulaBmr: 1700, declaredActivityFactor: 1.2 });

  // 允许四舍五入带来的 1 kcal 误差
  const rebuilt = r.adaptedBmrKcal * r.activityFactor + r.avgExerciseNetKcal;
  assert.ok(
    Math.abs(rebuilt - r.measuredExpenditureKcal) <= 2,
    `分解应自洽：${rebuilt} vs ${r.measuredExpenditureKcal}`,
  );
});

/* ================================================================== */
/* 3. 运动热量模型                                                     */
/* ================================================================== */

test('运动 · Keytel 男式手算复核（HR150 / 70kg / 30岁 / 无摄氧量）', () => {
  // (−55.0969 + 0.6309×150 + 0.1988×70 + 0.2017×30) / 4.184
  // = (−55.0969 + 94.635 + 13.916 + 6.051) / 4.184 = 59.5051 / 4.184
  const v = keytel('male', 150, 70, 30, null);
  assert.ok(Math.abs(v - 14.2221) < 0.001, `应为 14.2221 kcal/min，实得 ${v}`);
});

test('运动 · Keytel 女式手算复核（HR150 / 60kg / 28岁 / 无摄氧量）', () => {
  // (−20.4022 + 0.4472×150 − 0.1263×60 + 0.074×28) / 4.184
  // = (−20.4022 + 67.08 − 7.578 + 2.072) / 4.184 = 41.1718 / 4.184
  const v = keytel('female', 150, 60, 28, null);
  assert.ok(Math.abs(v - 9.8403) < 0.001, `应为 9.8403 kcal/min，实得 ${v}`);
});

test('运动 · 无任何强度数据时退到 MET 法，权重独占 100%', () => {
  // BMR 取 1440 → BMR/1440 = 1 kcal/min，便于手算
  // 瑜伽 MET 2.5，60 分钟：净 = (2.5−1)×1×60 = 90
  const r = estimateExerciseEnergy({
    sportCode: 'yoga',
    durationS: 3600,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1440,
  });

  const metModel = r.models.find((m) => m.model === 'met');
  assert.ok(metModel?.available);
  assert.equal(metModel?.weight, 1, '只有 MET 可用时权重应归一化到 1');
  assert.equal(metModel?.netKcal, 90);
  assert.equal(metModel?.grossKcal, 150);
  assert.equal(r.primaryModel, 'met');
  assert.equal(r.equivalentMet, 2.5);
  assert.equal(r.confidenceLevel, 'low', '仅 MET 兜底时置信度应偏低');
});

test('运动 · 力量训练用容量法，且不被心率法拖低', () => {
  // 70kg 做 45 分钟、总容量 3000kg
  // density = 3000/(70×45) = 0.95238 → bonus = 1.42857 → MET = 4.92857
  const r = estimateExerciseEnergy({
    sportCode: 'strength_training',
    durationS: 45 * 60,
    volumeLoadKg: 3000,
    workingSets: 15,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1440,
  });

  const sv = r.models.find((m) => m.model === 'strength_volume');
  assert.ok(sv?.available, '力量训练应启用容量法');
  // 净 = (4.92857 − 1) × 1 × 45 = 176.79
  assert.ok(Math.abs((sv?.netKcal ?? 0) - 176.79) < 0.5, `容量法净消耗应约 176.8，实得 ${sv?.netKcal}`);
  assert.ok(sv!.weight > r.models.find((m) => m.model === 'met')!.weight, '容量法权重应高于 MET');
  assert.equal(r.primaryModel, 'strength_volume');
});

test('运动 · 有氧运动的心率法权重高于 MET 法', () => {
  const r = estimateExerciseEnergy({
    sportCode: 'outdoor_running',
    durationS: 30 * 60,
    avgHr: 155,
    distanceKm: 5,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1700,
    restingHr: 58,
    maxHrRef: 190,
  });

  const keytelM = r.models.find((m) => m.model === 'keytel')!;
  const metM = r.models.find((m) => m.model === 'met')!;
  assert.ok(keytelM.available);
  assert.ok(keytelM.weight > metM.weight, '有心率时心率法权重应高于 MET');
  assert.ok(r.confidence > 0.4, `有心率+静息心率，置信度应明显高于仅 MET，实得 ${r.confidence}`);
});

test('运动 · 净消耗必须小于总消耗（BMR 部分被扣掉）', () => {
  const r = estimateExerciseEnergy({
    sportCode: 'cycling',
    durationS: 60 * 60,
    avgHr: 140,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1700,
    restingHr: 58,
  });

  // 同时段 BMR = 1700/1440 × 60 = 70.83 kcal
  const bmrForHour = (1700 / 1440) * 60;
  assert.ok(r.netKcal < r.grossKcal, '净消耗应小于总消耗');
  assert.ok(
    Math.abs(r.grossKcal - (r.netKcal + bmrForHour)) < 2,
    `总消耗应约等于净消耗 + 同时段 BMR(${bmrForHour.toFixed(1)})，实得 ${r.grossKcal} vs ${r.netKcal}`,
  );
});

test('运动 · 极低心率下 Keytel 不会算出低于基础代谢的值', () => {
  const r = estimateExerciseEnergy({
    sportCode: 'walking',
    durationS: 30 * 60,
    avgHr: 62,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1700,
  });

  // 同时段 BMR = 1700/1440 × 30 = 35.42 kcal，总消耗不应低于它
  const bmrForHalfHour = (1700 / 1440) * 30;
  assert.ok(
    r.grossKcal >= bmrForHalfHour - 1,
    `总消耗不应低于同时段 BMR(${bmrForHalfHour.toFixed(1)})，实得 ${r.grossKcal}`,
  );
  assert.ok(r.netKcal >= 0, '净消耗不应为负');
});

test('运动 · 个人校正系数会作用到最终结果', () => {
  const base = {
    sportCode: 'outdoor_running',
    durationS: 30 * 60,
    avgHr: 155,
    weightKg: 70,
    ageYears: 30,
    gender: 'male' as const,
    bmrKcal: 1700,
    restingHr: 58,
  };
  const noFactor = estimateExerciseEnergy(base);
  const withFactor = estimateExerciseEnergy({ ...base, personalFactor: 1.2 });

  assert.ok(
    Math.abs(withFactor.netKcal - noFactor.netKcal * 1.2) <= 1,
    `个人系数 1.2 应把净消耗提高 20%：${noFactor.netKcal} → ${withFactor.netKcal}`,
  );
  assert.equal(withFactor.personalFactor, 1.2);
});

test('运动 · 时长为 0 时给出明确说明而不是 NaN', () => {
  const r = estimateExerciseEnergy({
    sportCode: 'yoga',
    durationS: 0,
    weightKg: 70,
    ageYears: 30,
    gender: 'male',
    bmrKcal: 1700,
  });
  assert.equal(r.netKcal, 0);
  assert.ok(Number.isFinite(r.netKcal));
  assert.match(r.summary, /时长为 0/);
});

/* ================================================================== */
/* 4. MET 表与 ACSM 动态方程                                           */
/* ================================================================== */

test('MET · 静态表命中已知运动类型', () => {
  assert.equal(lookupMet('strength_training').met, 3.5);
  assert.equal(lookupMet('rope_skipping').met, 11.0);
  assert.equal(lookupMet('yoga').met, 2.5);
  assert.equal(lookupMet('strength_training').known, true);
});

test('MET · 未知类型退回分组兜底并标记 known=false', () => {
  const r = lookupMet('some_new_sport', 'cardio');
  assert.equal(r.known, false);
  assert.equal(r.met, 7.0);
});

test('MET · ACSM 跑步方程：10 km/h → 约 13.1 MET', () => {
  // VO2 = 0.2×166.67 + 0.9×10 + 3.5 = 45.833 → MET = 13.095
  const met = dynamicMet('outdoor_running', 10);
  assert.ok(met != null && Math.abs(met - 13.095) < 0.01, `应为 13.1，实得 ${met}`);
});

test('MET · ACSM 步行方程：5 km/h → 约 3.38 MET', () => {
  // VO2 = 0.1×83.33 + 3.5 = 11.833 → MET = 3.381
  const met = dynamicMet('walking', 5);
  assert.ok(met != null && Math.abs(met - 3.381) < 0.01, `应为 3.381，实得 ${met}`);
});

test('MET · 速度超出方程适用范围时交回静态表', () => {
  assert.equal(dynamicMet('outdoor_running', 3), null, '跑步 3 km/h 低于方程下限');
  assert.equal(dynamicMet('walking', 15), null, '走路 15 km/h 超出方程上限');
  assert.equal(dynamicMet('yoga', 5), null, '瑜伽没有速度方程');
  assert.equal(dynamicMet('outdoor_running', null), null);
});

/* ================================================================== */
/* 5. 摄氧量推算                                                       */
/* ================================================================== */

test('VO2max · Uth 心率比公式：15.3 × HRmax/HRrest', () => {
  // 15.3 × 190/60 = 48.45
  const r = resolveVo2max(null, 190, 60, 30, 'male', []);
  assert.equal(r?.source, 'estimated_from_hr');
  assert.equal(r?.value, 48.5, '48.45 保留一位小数应为 48.5');
});

test('VO2max · 心率比过高时拒绝推算并给出警告', () => {
  const warnings: string[] = [];
  const r = resolveVo2max(null, 190, 30, 30, 'male', warnings);
  assert.equal(r, null, '190/30 = 6.33 超过 5.0，应拒绝');
  assert.ok(warnings.some((w) => w.includes('偏高')));
});

test('VO2max · 给定值优先于推算', () => {
  const r = resolveVo2max(52, 190, 60, 30, 'male', []);
  assert.equal(r?.source, 'given');
  assert.equal(r?.value, 52);
});

/* ================================================================== */
/* 6. 个人校正系数学习                                                 */
/* ================================================================== */

test('个人系数 · 用中位数抵抗设备离群值', () => {
  const samples = [
    ...Array.from({ length: 9 }, () => ({ estimatedNetKcal: 100, reportedNetKcal: 120 })),
    // 设备抽风，报了一个 5 倍的值
    { estimatedNetKcal: 100, reportedNetKcal: 500 },
  ];
  const r = learnPersonalFactor(samples);

  assert.equal(r.factor, 1.2, '中位数应忽略 5.0 的离群值');
  assert.equal(r.samples, 10);
  assert.equal(r.dispersion, 0);
});

test('个人系数 · 样本不足时返回 null 而不是硬猜', () => {
  const r = learnPersonalFactor([
    { estimatedNetKcal: 100, reportedNetKcal: 130 },
    { estimatedNetKcal: 100, reportedNetKcal: 128 },
  ]);
  assert.equal(r.factor, null);
  assert.match(r.note, /累积到 5 条/);
});

test('个人系数 · 样本互相矛盾（离散度过大）时拒绝采纳', () => {
  const samples = Array.from({ length: 10 }, (_, i) => ({
    estimatedNetKcal: 100,
    // 比值在 0.7 与 1.5 之间剧烈摆动
    reportedNetKcal: i % 2 === 0 ? 70 : 150,
  }));
  const r = learnPersonalFactor(samples);
  assert.equal(r.factor, null);
  assert.match(r.note, /差异过大/);
});

test('个人系数 · 估算值过小的样本被丢弃（比值噪声大）', () => {
  const samples = [
    { estimatedNetKcal: 5, reportedNetKcal: 50 }, // 应丢弃
    ...Array.from({ length: 5 }, () => ({ estimatedNetKcal: 100, reportedNetKcal: 110 })),
  ];
  const r = learnPersonalFactor(samples);
  assert.equal(r.samples, 5, '估算值 < 20 kcal 的样本应被剔除');
  assert.equal(r.factor, 1.1);
});

/* ================================================================== */
/* 7. 力量水平                                                         */
/* ================================================================== */

test('力量 · 动作名识别（中英文、别名）', () => {
  assert.equal(matchStandardLift('杠铃深蹲'), 'squat');
  assert.equal(matchStandardLift('Barbell Squat'), 'squat');
  assert.equal(matchStandardLift('平板卧推'), 'bench_press');
  assert.equal(matchStandardLift('罗马尼亚硬拉'), 'deadlift');
  assert.equal(matchStandardLift('站姿推举'), 'overhead_press');
  assert.equal(matchStandardLift('引体向上'), 'pull_up');
  assert.equal(matchStandardLift('二头弯举'), null);
  assert.equal(matchStandardLift(null), null);
});

test('力量 · 男 80kg 深蹲160/卧推100/硬拉200 → 高级', () => {
  // 深蹲 2.0×体重 → 高级（阈值 [0.75,1.25,1.75,2.25]）
  // 卧推 1.25×体重 → 高级（阈值 [0.5,0.85,1.25,1.6]）
  // 硬拉 2.5×体重 → 精英（阈值 [1.0,1.5,2.0,2.5]）
  // 中位档位 = 高级
  const r = assessStrengthLevel({
    lifts: [
      { exerciseName: '深蹲', oneRmKg: 160 },
      { exerciseName: '卧推', oneRmKg: 100 },
      { exerciseName: '硬拉', oneRmKg: 200 },
    ],
    weightKg: 80,
    gender: 'male',
  });

  assert.equal(r.enoughData, true);
  assert.equal(r.level, 'advanced');
  assert.equal(r.levelLabel, '高级');
  assert.equal(r.lifts.length, 3);
  // 硬拉已是最高档，没有下一档
  assert.equal(r.lifts.find((l) => l.key === 'deadlift')?.toNextLevelKg, null);
  // 深蹲距精英还差 2.25×80 − 160 = 20 kg
  assert.equal(r.lifts.find((l) => l.key === 'squat')?.toNextLevelKg, 20);
});

test('力量 · 女性用女性阈值，同重量档位更高', () => {
  // 60kg 深蹲 85kg → 1.417×体重
  // 男阈值 [0.75,1.25,1.75,2.25]：跨过 1.25 → 中级
  // 女阈值 [0.55,0.95,1.35,1.75]：跨过 1.35 → 高级
  const male = assessStrengthLevel({
    lifts: [{ exerciseName: '深蹲', oneRmKg: 85 }],
    weightKg: 60,
    gender: 'male',
  });
  const female = assessStrengthLevel({
    lifts: [{ exerciseName: '深蹲', oneRmKg: 85 }],
    weightKg: 60,
    gender: 'female',
  });

  assert.equal(male.level, 'intermediate', '男 1.417×体重 → 中级');
  assert.equal(female.level, 'advanced', '女 1.417×体重 → 高级（女性阈值更低）');
});

test('力量 · 没有可识别动作时明确说明缺什么', () => {
  const r = assessStrengthLevel({
    lifts: [{ exerciseName: '二头弯举', oneRmKg: 40 }],
    weightKg: 80,
    gender: 'male',
  });
  assert.equal(r.enoughData, false);
  assert.match(r.summary, /没有可用于分档的力量记录/);
});

/* ================================================================== */
/* 8. 明日预测                                                         */
/* ================================================================== */

test('预测 · 掉秤趋势下明日 BMR 应随体重下调', () => {
  // 175cm / 30岁 / 男 / 80kg 的公式 BMR = 10×80 + 6.25×175 − 150 + 5 = 1748.75 → 1749
  const todayFormula = calcBmr({
    weightKg: 80,
    heightCm: 175,
    ageYears: 30,
    gender: 'male',
  }).value;
  assert.equal(todayFormula, 1749);

  const p = predictTomorrow({
    baseline: {
      adaptedBmrKcal: 1700,
      formulaBmrKcal: todayFormula,
      currentWeightKg: 80,
      trendKgPerWeek: -0.35,
      adaptationFactor: 1,
      activityFactor: 1.5,
      avgExerciseNetKcal: 200,
      calibrationConfidence: 0.8,
    },
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: false,
  });

  assert.equal(p.predictedWeightKg, 79.95, '日趋势 −0.05 kg → 79.95');
  // 明日公式 BMR = 10×79.95 + 1093.75 − 150 + 5 = 1748.25 → 1748
  assert.equal(p.predictedFormulaBmrKcal, 1748);
  assert.ok(p.predictedBmrKcal < 1700, '掉秤时明日 BMR 应低于今日');
  assert.ok(p.bmrDeltaKcal < 0, 'BMR 变化应为负');
  assert.equal(p.predictedTdeeKcal, Math.round(p.predictedBmrKcal * 1.5));
  assert.equal(p.predictedTdeeWithExerciseKcal, p.predictedTdeeKcal + 200);
});

test('预测 · 缺口期会应用极小的适应漂移（不超过 0.2%/天）', () => {
  const base = {
    adaptedBmrKcal: 1600,
    formulaBmrKcal: 1700,
    currentWeightKg: 80,
    trendKgPerWeek: 0, // 排除体重变化的干扰，只看漂移
    adaptationFactor: 0.941,
    activityFactor: 1.5,
    avgExerciseNetKcal: 0,
    calibrationConfidence: 0.8,
  };
  const noDrift = predictTomorrow({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: false,
  });
  const withDrift = predictTomorrow({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: true,
  });

  const driftKcal = noDrift.predictedBmrKcal - withDrift.predictedBmrKcal;
  assert.ok(driftKcal >= 0, '缺口期应进一步下调（预测值更低）');
  assert.ok(driftKcal <= 1600 * 0.002 + 1, `漂移不应超过 0.2%（约 3.2 kcal），实得 ${driftKcal}`);
});

test('预测 · 多日趋势首日与单日预测同口径', () => {
  const base = {
    adaptedBmrKcal: 1700,
    formulaBmrKcal: 1749,
    currentWeightKg: 80,
    trendKgPerWeek: -0.35,
    adaptationFactor: 1,
    activityFactor: 1.5,
    avgExerciseNetKcal: 200,
    calibrationConfidence: 0.8,
  };
  const single = predictTomorrow({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: true,
  });

  const trend = predictMetabolicTrend({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: true,
    horizonDays: 7,
    fromDate: new Date(2026, 0, 1),
  });

  assert.equal(trend.length, 7);
  assert.equal(trend[0]!.offsetDays, 1);
  // 首日必须与单日预测完全一致，否则两条口径会打架
  assert.equal(trend[0]!.predictedBmrKcal, single.predictedBmrKcal);
  assert.equal(trend[0]!.predictedWeightKg, single.predictedWeightKg);

  // 掉秤趋势下 BMR 应逐日单调下降
  for (let i = 1; i < trend.length; i++) {
    assert.ok(
      trend[i]!.predictedBmrKcal <= trend[i - 1]!.predictedBmrKcal,
      `第 ${i + 1} 天的 BMR 不应高于前一天`,
    );
  }
  assert.equal(trend[6]!.date, '2026-01-08', '第 7 天应为 2026-01-08');
});

test('预测 · horizon 超出合理范围时被夹紧', () => {
  const trend = predictMetabolicTrend({
    baseline: {
      adaptedBmrKcal: 1700,
      formulaBmrKcal: 1749,
      currentWeightKg: 80,
      trendKgPerWeek: 0,
      adaptationFactor: 1,
      activityFactor: 1.5,
      avgExerciseNetKcal: 0,
      calibrationConfidence: 0.8,
    },
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    horizonDays: 999,
  });
  assert.equal(trend.length, 30, '上限应夹到 30 天');
});

test('预测 · 适应漂移受 0.2%/天 上限钳制，并按天线性累计', () => {
  // formulaBmrKcal 必须与档案一致：calcBmr(80kg,175cm,30岁,男) = 1749，
  // 否则体重比例缩放会先把 BMR 放大，测试就测不到漂移了。
  // adaptationFactor 0.9 → 原始日漂移 (0.9−1)×0.05 = −0.5%，
  // 但超过 0.2%/天 的上限，应被钳到 −0.2%
  const base = {
    adaptedBmrKcal: 1600,
    formulaBmrKcal: 1749,
    currentWeightKg: 80,
    trendKgPerWeek: 0,
    adaptationFactor: 0.9,
    activityFactor: 1.5,
    avgExerciseNetKcal: 0,
    calibrationConfidence: 0.8,
  };

  const trend = predictMetabolicTrend({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: true,
    horizonDays: 4,
  });

  // 钳制后日漂移 = −0.2% of 1600 = −3.2 kcal/天，逐日线性累计
  const expected = [1596.8, 1593.6, 1590.4, 1587.2];
  trend.forEach((d, i) => {
    assert.ok(
      Math.abs(d.predictedBmrKcal - expected[i]!) < 1,
      `第 ${i + 1} 天应为 ${expected[i]}，实得 ${d.predictedBmrKcal}`,
    );
  });
  // 逐日降幅恒定 → 是线性而非复利
  const d1 = Math.abs(trend[0]!.predictedBmrKcal - 1600);
  const d2 = Math.abs(trend[1]!.predictedBmrKcal - trend[0]!.predictedBmrKcal);
  assert.ok(Math.abs(d1 - d2) < 0.6, `逐日降幅应恒定：${d1} vs ${d2}`);
});

test('预测 · 增肌/维持期不应用负向漂移', () => {
  const base = {
    adaptedBmrKcal: 1600,
    formulaBmrKcal: 1749,
    currentWeightKg: 80,
    trendKgPerWeek: 0,
    adaptationFactor: 0.9,
    activityFactor: 1.5,
    avgExerciseNetKcal: 0,
    calibrationConfidence: 0.8,
  };
  const trend = predictMetabolicTrend({
    baseline: base,
    profile: { heightCm: 175, ageYears: 30, gender: 'male' },
    inDeficit: false,
    horizonDays: 3,
  });
  // 体重无变化、非缺口期时，预测应与今天完全一致
  trend.forEach((d) => assert.equal(d.predictedBmrKcal, 1600));
});

/* ================================================================== */
/* 9. 实时心率累计                                                     */
/* ================================================================== */

test('实时 · 逐秒积分累计消耗（首样本不产生时长）', () => {
  const config = {
    weightKg: 70,
    ageYears: 30,
    gender: 'male' as const,
    bmrKcal: 1440, // → 1 kcal/min
    restingHr: 60,
    maxHrRef: 190,
    sportCode: 'outdoor_running',
  };

  let s = createLiveEnergySession(0);
  // 60 个样本，间隔 1 秒；第一个样本没有前置时长，故有效时长 59 秒
  for (let i = 0; i < 60; i++) {
    s = accumulateHr(s, config, 150, i * 1000);
  }

  assert.equal(s.elapsedS, 59);
  assert.equal(s.hrCount, 60);
  assert.equal(s.hrMax, 150);
  assert.equal(s.hrMin, 150);
  assert.ok(s.netKcal > 0, '应累计出正的净消耗');
  assert.equal(s.zoneS.aerobic + s.zoneS.anaerobic, 59, '全部时长应落在有氧/无氧区');

  const snap = liveEnergySnapshot(s, config, 60 * 1000);
  assert.equal(snap.avgHr, 150);
  assert.equal(snap.hadGap, false);
  assert.ok(snap.currentRateKcalPerHour > 0);
  assert.match(snap.status, /净消耗/);
});

test('实时 · 断档时间被丢弃，不凭空补消耗', () => {
  const config = {
    weightKg: 70,
    ageYears: 30,
    gender: 'male' as const,
    bmrKcal: 1440,
    restingHr: 60,
    maxHrRef: 190,
    sportCode: 'outdoor_running',
    maxGapS: 30,
  };

  let s = createLiveEnergySession(0);
  s = accumulateHr(s, config, 150, 0);
  // 手环掉线 60 秒后恢复
  s = accumulateHr(s, config, 150, 60_000);

  assert.equal(s.elapsedS, 30, '60 秒断档应被截断到上限 30 秒');
  assert.ok(s.netKcal < 15, `不应把断档的 60 秒全算进去，实得 ${s.netKcal} kcal`);
});

test('实时 · 同一串心率重放结果一致（纯函数）', () => {
  const config = {
    weightKg: 70,
    ageYears: 30,
    gender: 'male' as const,
    bmrKcal: 1700,
    restingHr: 58,
    sportCode: 'outdoor_running',
  };
  const hrs = [110, 130, 150, 168, 175, 160, 140, 120, 105, 95];

  const run = (): number => {
    let s = createLiveEnergySession(0);
    hrs.forEach((hr, i) => {
      s = accumulateHr(s, config, hr, i * 1000);
    });
    return s.netKcal;
  };

  assert.equal(run(), run(), '同样的输入必须得到同样的输出');
});

test('实时 · 间歇训练的分段积分高于同等平均心率的稳态估计', () => {
  const config = {
    weightKg: 70,
    ageYears: 30,
    gender: 'male' as const,
    bmrKcal: 1700,
    restingHr: 58,
    maxHrRef: 190,
    sportCode: 'hiit',
  };

  // 10 分钟：5 分钟 175，5 分钟 105 → 平均 140
  let intermittent = createLiveEnergySession(0);
  for (let i = 0; i < 600; i++) {
    const hr = i < 300 ? 175 : 105;
    intermittent = accumulateHr(intermittent, config, hr, i * 1000);
  }

  // 10 分钟恒定 140
  let steady = createLiveEnergySession(0);
  for (let i = 0; i < 600; i++) {
    steady = accumulateHr(steady, config, 140, i * 1000);
  }

  assert.equal(Math.round(intermittent.hrSum / intermittent.hrCount), 140, '两者平均心率应相同');
  // Keytel 对心率是线性的，所以两者接近；但区间分布不同（EPOC 与区间统计会不同）
  assert.ok(
    Math.abs(intermittent.netKcal - steady.netKcal) < 5,
    'Keytel 为线性模型，同平均心率下总消耗应接近',
  );
  assert.ok(
    intermittent.zoneS.extreme + intermittent.zoneS.anaerobic >
      steady.zoneS.extreme + steady.zoneS.anaerobic,
    '间歇训练的无氧/极限区间时长应显著更多（EPOC 据此上调）',
  );
});

test('实时 · 低心率时速率不会低于基础代谢', () => {
  const rate = liveRatePerMinute(
    {
      weightKg: 70,
      ageYears: 30,
      gender: 'male',
      bmrKcal: 1440, // 1 kcal/min
      sportCode: 'yoga',
    },
    45, // 极低心率
  );
  assert.ok(rate.grossPerMin >= 1, '总消耗速率不应低于同时段 BMR');
  assert.ok(rate.netPerMin >= 0, '净消耗速率不应为负');
});

/* ================================================================== */
/* 10. 每日快照组装                                                    */
/* ================================================================== */

test('快照 · 标定成功时给出完整结论，且明确标注来源为 calibrated', () => {
  const days = synthDays({
    days: 28,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  });

  const snap = buildMetabolicSnapshot({
    profile: {
      heightCm: 175,
      ageYears: 30,
      gender: 'male',
      declaredActivityLevel: 'moderate',
      goalType: 'cut',
    },
    days,
    latestWeightKg: 78.73,
    restingHr: 58,
    lifts: [{ exerciseName: '深蹲', oneRmKg: 160 }],
  });

  assert.equal(snap.calibrated, true);
  assert.equal(snap.bmrSource, 'calibrated');
  assert.equal(snap.adaptedBmrKcal, 1700);
  assert.equal(snap.measuredExpenditureKcal, 2550);
  assert.equal(snap.goalLabel, '减脂');
  // 减脂默认取区间中点 −17.5% → 2550 × 0.825 = 2103.75 → 2104
  assert.equal(snap.dailyTargetKcal, 2104);
  assert.ok(snap.tomorrow != null);
  assert.ok(snap.facts.length >= 5);
  assert.match(snap.summary, /已完成自适应标定/);
});

test('快照 · 数据不足时明确标注未标定，且不用公式值冒充实测值', () => {
  const days = synthDays({
    days: 5,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  });

  const snap = buildMetabolicSnapshot({
    profile: {
      heightCm: 175,
      ageYears: 30,
      gender: 'male',
      declaredActivityLevel: 'moderate',
      goalType: 'maintain',
    },
    days,
    latestWeightKg: 80,
  });

  assert.equal(snap.calibrated, false);
  assert.equal(snap.bmrSource, 'formula', '无力量数据时应退回纯公式');
  assert.equal(snap.measuredExpenditureKcal, null, '未标定时不得给出"实测"消耗');
  assert.match(snap.summary, /还没完成自适应标定/);
});

test('快照 · 未标定但有力量数据时用力量先验，且修正幅度不超过 ±8%', () => {
  const days = synthDays({
    days: 5,
    startWeightKg: 80,
    trueExpenditureKcal: 2550,
    avgIntakeKcal: 2200,
    steps: 10000,
  });

  const formulaBmr = calcBmr({ weightKg: 80, heightCm: 175, ageYears: 30, gender: 'male' }).value;
  const snap = buildMetabolicSnapshot({
    profile: {
      heightCm: 175,
      ageYears: 30,
      gender: 'male',
      declaredActivityLevel: 'moderate',
      goalType: 'maintain',
    },
    days,
    latestWeightKg: 80,
    lifts: [
      { exerciseName: '深蹲', oneRmKg: 200 },
      { exerciseName: '卧推', oneRmKg: 140 },
      { exerciseName: '硬拉', oneRmKg: 240 },
    ],
  });

  assert.equal(snap.bmrSource, 'formula_with_strength_prior');
  const ratio = snap.adaptedBmrKcal / formulaBmr;
  assert.ok(ratio >= 0.92 && ratio <= 1.08, `先验修正应限制在 ±8% 内，实得 ${ratio}`);
});

test('快照 · 完全没有体重时只说明缺什么，不产出任何数字', () => {
  const snap = buildMetabolicSnapshot({
    profile: {
      heightCm: 175,
      ageYears: 30,
      gender: 'male',
      declaredActivityLevel: 'moderate',
      goalType: 'maintain',
    },
    days: [],
  });

  assert.equal(snap.calibrated, false);
  assert.equal(snap.referenceWeightKg, 0);
  assert.equal(snap.adaptedBmrKcal, 0);
  assert.equal(snap.tomorrow, null);
  assert.match(snap.summary, /还没有体重记录/);
});

test('快照 · 模型版本号被写入，便于日后区分口径', () => {
  const snap = buildMetabolicSnapshot({
    profile: {
      heightCm: 175,
      ageYears: 30,
      gender: 'male',
      declaredActivityLevel: 'moderate',
      goalType: 'maintain',
    },
    days: [],
  });
  assert.equal(snap.modelVersion, 'ame-1.0.0');
});
