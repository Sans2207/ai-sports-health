/**
 * 热量与宏量目标（模板 D：表单页）
 *
 * 目标不是手填的数，由档案（体重、活动水平、减脂或增肌）按 @ash/core 推导；
 * 本页只做试算（GET 表单），长期生效要改档案。表单在 `features/foods/nutrition-targets-form`。
 */

import { ACTIVITY_LEVEL_ORDER } from '@ash/core/domain/index';
import { calcBmr, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { getDashboardData } from '@/lib/data';
import { NutritionTargetsForm } from '@/features/foods/nutrition-targets-form';

export const dynamic = 'force-dynamic';

export default async function NutritionTargetsPage({
  searchParams,
}: {
  searchParams: Promise<{ weightKg?: string; activity?: string; goal?: string; exercise?: string }>;
}) {
  const params = (await searchParams) ?? {};
  const { profile, daily } = await getDashboardData();

  const weightKg = Number(params.weightKg) > 0 ? Number(params.weightKg) : (profile.weightKg ?? 0);
  const activityLevel = (
    ACTIVITY_LEVEL_ORDER.includes(params.activity as ActivityLevel) ? params.activity : profile.activityLevel
  ) as ActivityLevel;
  const goalType = (['cut', 'maintain', 'bulk'].includes(params.goal ?? '')
    ? params.goal
    : profile.goalType) as GoalType;
  const exerciseNetCalories = Number.isFinite(Number(params.exercise))
    ? Number(params.exercise)
    : Math.round((daily?.activeCalories ?? 0) * 0.8);

  const bmr = calcBmr({
    weightKg,
    heightCm: profile.heightCm,
    ageYears: profile.ageYears,
    gender: profile.gender === 'female' ? 'female' : 'male',
    bodyFatPct: profile.bodyFatPct,
  });
  const energy = calcTdee({ bmr: bmr.value, activityLevel, exerciseNetCalories });
  const target = calcDailyTarget({ tdee: energy.tdee, goalType });
  const macros = calcMacroTargets({ weightKg, targetKcal: target.targetKcal, goalType });

  return (
    <NutritionTargetsForm
      data={{
        weightKg,
        activityLevel,
        goalType,
        exerciseNetCalories,
        heightCm: profile.heightCm,
        ageYears: profile.ageYears,
        gender: profile.gender === 'female' ? 'female' : 'male',
        bmr: Math.round(bmr.value),
        tdee: energy.tdee,
        targetKcal: target.targetKcal,
        weeklyWeightChangeKg: target.weeklyWeightChangeKg,
        proteinG: Math.round(macros.proteinG),
        fatG: Math.round(macros.fatG),
        carbsG: Math.round(macros.carbsG),
        carbsClamped: macros.carbsClamped,
      }}
    />
  );
}