/**
 * 饮食历史（模板 B：列表页）
 *
 * 入口：/nutrition 右上角「历史」。
 * 目标口径与 /nutrition 一致（calcDailyTarget），避免两页数字打架。
 */

import Link from 'next/link';
import { calcDailyTarget, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { getDashboardData, getNutritionPageData } from '@/lib/data';
import { NutritionDiary, type DiaryRow } from '@/features/foods/nutrition-diary';

export const dynamic = 'force-dynamic';

export default async function NutritionDiaryPage() {
  const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
  const { profile, daily, dataSource } = dashboard;

  const energy = calcTdee({
    profile: {
      weightKg: profile.weightKg ?? 0,
      heightCm: profile.heightCm,
      ageYears: profile.ageYears,
      gender: profile.gender === 'female' ? 'female' : 'male',
      bodyFatPct: profile.bodyFatPct,
    },
    activityLevel: profile.activityLevel as ActivityLevel,
    exerciseNetCalories: Math.round((daily?.activeCalories ?? 0) * 0.8),
  });
  const target = calcDailyTarget({ tdee: energy.tdee, goalType: profile.goalType as GoalType });

  const demoMeals: DiaryRow[] = page.meals.map((meal) => ({
    id: meal.id,
    mealType: meal.mealType,
    label: meal.label,
    portionLabel: meal.portionLabel,
    kcal: meal.kcal,
    protein: meal.protein,
    fat: meal.fat,
    carbs: meal.carbs,
    estimated: meal.estimated,
    source: meal.source,
  }));

  return (
    <div className="space-y-3 lg:space-y-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-200 font-semibold tracking-title text-ink">历史</span>
        <Link
          href="/nutrition/targets"
          className="inline-flex min-h-tap items-center px-1 text-100 font-medium text-accent"
        >
          目标
        </Link>
      </div>

      <NutritionDiary
        today={page.today}
        demoMeals={demoMeals}
        targetKcal={target.targetKcal}
        dataSource={dataSource}
      />
    </div>
  );
}