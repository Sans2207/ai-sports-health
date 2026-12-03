/**
 * 身体与代谢计算测试（规格 3.2 B2、4.7.1）
 * 运行：node --test packages/core/test/
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  calcAge,
  calcBmr,
  calcDailyBudget,
  calcDailyTarget,
  calcEnergyPlan,
  calcLeanBodyMass,
  calcMacroProgress,
  calcMacroTargets,
  calcTdee,
  classifyBmi,
  estimateBodyFatPct,
  healthyWeightRange,
  katchMcArdle,
  macroKcal,
  macroRatio,
  mifflinStJeor,
  movingAverage,
} from '../src/body/index.ts';
import { analyzeDeficitVsWeight, linearRegression } from '../src/body/regression.ts';

/** 70kg / 175cm / 30 岁，用于手算复核 */
const BASE = { weightKg: 70, heightCm: 175, ageYears: 30 } as const;

test('BMR · Mifflin-St Jeor 男 = 10×kg + 6.25×cm − 5×age + 5', () => {
  // 700 + 1093.75 − 150 + 5 = 1648.75
  assert.equal(mifflinStJeor(70, 175, 30, 'male'), 1648.75);
  assert.equal(calcBmr({ ...BASE, gender: 'male' }).value, 1649);
});

test('BMR · Mifflin-St Jeor 女 = 10×kg + 6.25×cm − 5×age − 161', () => {
  // 700 + 1093.75 − 150 − 161 = 1482.75
  assert.equal(mifflinStJeor(70, 175, 30, 'female'), 1482.75);
  assert.equal(calcBmr({ ...BASE, gender: 'female' }).value, 1483);
});

test('BMR · 有体脂率时自动切换到 Katch-McArdle：370 + 21.6 × 瘦体重', () => {
  const lbm = calcLeanBodyMass(70, 20); // 56kg
  assert.equal(lbm, 56);
  assert.equal(katchMcArdle(56), 370 + 21.6 * 56); // 1579.6

  const result = calcBmr({ ...BASE, gender: 'male', bodyFatPct: 20 });
  assert.equal(result.formula, 'katch_mcardle');
  assert.equal(result.value, 1580);
  assert.equal(result.leanBodyMassKg, 56);
});

test('BMR · forceFormula 可强制指定公式', () => {
  const result = calcBmr({ ...BASE, gender: 'male', bodyFatPct: 20, forceFormula: 'mifflin_st_jeor' });
  assert.equal(result.formula, 'mifflin_st_jeor');
  assert.equal(result.value, 1649);
});

test('年龄计算 · 生日未到不算周岁', () => {
  assert.equal(calcAge('1996-10-15', new Date(2026, 9, 14)), 29); // 10-14 < 10-15
  assert.equal(calcAge('1996-10-14', new Date(2026, 9, 14)), 30);
});

test('TDEE = BMR × 活动系数 + 运动净消耗', () => {
  const bmr = 1649;
  const result = calcTdee({ bmr, activityLevel: 'moderate' });
  assert.equal(result.activityFactor, 1.55);
  assert.equal(result.tdee, Math.round(bmr * 1.55)); // 2556

  const withExercise = calcTdee({ bmr, activityLevel: 'moderate', exerciseNetCalories: 300 });
  assert.equal(withExercise.tdee, Math.round(bmr * 1.55) + 300);
});

test('每日目标热量 · 减脂 −15%~−20%，增肌 +10%~+15%', () => {
  const tdee = 2556;

  const cutMin = calcDailyTarget({ tdee, goalType: 'cut', intensity: 0 });
  assert.equal(cutMin.adjustRatio, -0.2);
  assert.equal(cutMin.targetKcal, Math.round(tdee * 0.8));

  const cutMax = calcDailyTarget({ tdee, goalType: 'cut', intensity: 1 });
  assert.equal(cutMax.adjustRatio, -0.15);
  assert.equal(cutMax.targetKcal, Math.round(tdee * 0.85));

  const bulk = calcDailyTarget({ tdee, goalType: 'bulk', intensity: 1 });
  assert.equal(bulk.adjustRatio, 0.15);

  const maintain = calcDailyTarget({ tdee, goalType: 'maintain' });
  assert.equal(maintain.targetKcal, tdee);
});

test('calcEnergyPlan 一步给出 TDEE 与目标', () => {
  const plan = calcEnergyPlan({
    profile: { ...BASE, gender: 'male' },
    activityLevel: 'moderate',
    goalType: 'cut',
    intensity: 0,
  });
  assert.equal(plan.energy.bmr, 1649);
  assert.equal(plan.target.targetKcal, Math.round(plan.energy.tdee * 0.8));
});

test('宏量目标 · 蛋白质 g/kg、脂肪 20~30%、碳水为剩余', () => {
  const macro = calcMacroTargets({ weightKg: 70, targetKcal: 2045, goalType: 'cut' });
  assert.equal(macro.usedProteinPerKg, 1.9); // (1.6+2.2)/2
  assert.equal(macro.proteinG, 133); // 70 × 1.9
  assert.equal(macro.fatG, 56.8); // 2045 × 0.25 ÷ 9
  assert.ok(Math.abs(macro.carbsG - 250.4) < 0.2);
  // 三项热量占比合计 ≈ 1
  const sum = macro.ratio.proteinContent + macro.ratio.fatContent + macro.ratio.carbohydrateContent;
  assert.ok(Math.abs(sum - 1) < 0.001);
});

test('宏量目标 · 热量过低时碳水被夹到 0 并给出提示', () => {
  const macro = calcMacroTargets({ weightKg: 100, targetKcal: 600, goalType: 'cut' });
  assert.equal(macro.carbsG, 0);
  assert.equal(macro.carbsClamped, true);
});

test('宏量换算与占比', () => {
  const kcal = macroKcal({ protein: 30, fat: 10, carbs: 50 });
  assert.deepEqual(kcal, { proteinKcal: 120, fatKcal: 90, carbsKcal: 200, totalKcal: 410 });

  const ratio = macroRatio({ proteinContent: 30, fatContent: 10, carbohydrateContent: 50 });
  assert.ok(Math.abs(ratio.proteinContent - 120 / 410) < 0.001);
});

test('宏量进度对比', () => {
  const progress = calcMacroProgress({
    target: { proteinContent: 133, fatContent: 56.8, carbohydrateContent: 250.4 },
    actual: { proteinContent: 100, fatContent: 60, carbohydrateContent: 300 },
  });
  const protein = progress.find((p) => p.key === 'proteinContent')!;
  assert.equal(protein.remaining, 33);
  assert.equal(protein.over, false);

  const fat = progress.find((p) => p.key === 'fatContent')!;
  assert.equal(fat.over, true);
  assert.ok(fat.completion > 1);
});

test('今日剩余额度 = 目标 + 运动 − 已摄入，可超支', () => {
  const budget = calcDailyBudget({ targetKcal: 2000, intakeKcal: 1500, burnedKcal: 300 });
  assert.equal(budget.remainingKcal, 800);
  assert.equal(budget.overBudget, false);

  const over = calcDailyBudget({ targetKcal: 2000, intakeKcal: 2600 });
  assert.equal(over.remainingKcal, -600);
  assert.equal(over.overBudget, true);
});

test('BMI 分级（中国标准）+ 健康体重区间', () => {
  const bmi = classifyBmi(70, 175)!;
  assert.equal(bmi.value, 22.9);
  assert.equal(bmi.category, 'normal');
  assert.equal(bmi.label, '正常');

  assert.equal(classifyBmi(95, 175)!.category, 'obese');
  assert.equal(classifyBmi(50, 175)!.category, 'underweight');

  const range = healthyWeightRange(175)!;
  assert.equal(range.minKg, Math.round(18.5 * 1.75 * 1.75 * 10) / 10); // 56.7
  assert.equal(range.maxKg, Math.round(23.9 * 1.75 * 1.75 * 10) / 10); // 73.2
});

test('体脂率估算有上下限保护', () => {
  const v = estimateBodyFatPct(22.9, 30, 'male');
  assert.ok(v > 3 && v < 60);
});

test('线性回归与移动平均', () => {
  // y = 2x + 1 的完全拟合
  const reg = linearRegression([
    { x: 0, y: 1 },
    { x: 1, y: 3 },
    { x: 2, y: 5 },
  ]);
  assert.equal(reg.slope, 2);
  assert.equal(reg.intercept, 1);
  assert.equal(reg.r2, 1);

  assert.deepEqual(movingAverage([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
});

test('热量缺口 ↔ 体重变化分析（规格 B5）', () => {
  // 30 天：日均缺口 420kcal，实际每天掉 0.05kg → 周均 −0.35kg
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    deficitKcal: 420,
    weightKg: 70 - 0.05 * i,
  }));

  const analysis = analyzeDeficitVsWeight(days);
  assert.equal(analysis.sampleDays, 30);
  assert.equal(analysis.avgDeficitKcal, 420);
  assert.ok(Math.abs(analysis.actualWeeklyChangeKg + 0.35) < 0.01);
  // 理论：−420 × 7 ÷ 7700 = −0.3818kg/周
  assert.ok(Math.abs(analysis.theoreticalWeeklyChangeKg + 0.38) < 0.01);
  assert.equal(analysis.enoughData, true);
  assert.match(analysis.summary, /日均缺口 420 kcal/);
  assert.match(analysis.summary, /实际周均掉秤/);

  // 数据不足时明确提示
  const few = analyzeDeficitVsWeight(days.slice(0, 3));
  assert.equal(few.enoughData, false);
  assert.match(few.summary, /数据不足/);
});
