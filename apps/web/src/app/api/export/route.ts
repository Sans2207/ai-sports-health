/**
 * GET /api/export —— 全量导出（规格 设计原则③「数据可带走」、§8.7）
 *
 * ?format=json（默认）| csv   ?scope=all|workouts|meals|body
 *
 * 导出内容一律**不含** API Key 与密码哈希（即便加了密也不导出）。
 */

import { getDashboardData, getNutritionPageData, currentDataSource } from '@/lib/data';
import { guarded } from '@/lib/api';
import { RATE_LIMITS, guardRequest } from '@/lib/security/guards';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    // ── 安全：**全量导出 = 一次拖走所有个人健康数据** ──────────────────
    // 改之前：无鉴权 —— 任何人 GET 一下就拿到体重序列、饮食日记、经期记录、
    //   AI 记忆（aiMemory 里可能有人写下的个人偏好）。这是本仓库最严重的一个洞。
    // 改之后：① 必须登录；② 每用户 5 次/分钟（导出要查十几张表，是最重的读）。
    //   注意：这里是 GET，所以**不做** origin 校验（安全方法，见 origin.ts 说明）。
    const guard = await guardRequest(request, {
      route: 'GET /api/export',
      rateLimit: RATE_LIMITS.export,
      // GET 不是写方法，checkSameOrigin 内部会直接放行；这里显式写出来是为了
      // 让下一个读代码的人知道"这是想过的，不是漏了"。
      checkOrigin: true,
    });
    if (!guard.ok) return guard.response;
  const params = new URL(request.url).searchParams;
  const format = params.get('format') === 'csv' ? 'csv' : 'json';
  const scope = params.get('scope') ?? 'all';

  const [dashboard, nutrition] = await Promise.all([getDashboardData(), getNutritionPageData()]);
  const stamp = new Date().toISOString().slice(0, 10);

  const bundle = {
    exportedAt: new Date().toISOString(),
    dataSource: currentDataSource(),
    scope,
    profile: {
      heightCm: dashboard.profile.heightCm,
      weightKg: dashboard.profile.weightKg,
      bodyFatPct: dashboard.profile.bodyFatPct,
      ageYears: dashboard.profile.ageYears,
      gender: dashboard.profile.gender,
      activityLevel: dashboard.profile.activityLevel,
      goalType: dashboard.profile.goalType,
      targetWeightKg: dashboard.profile.targetWeightKg,
      // 注意：aiMemory 可能包含个人偏好，导出时保留（用户自己的数据自己带走）
      aiMemory: dashboard.profile.aiMemory,
    },
    bodyMeasurements: dashboard.weightSeries,
    dailySummary: dashboard.daily,
    workouts: dashboard.workouts,
    workoutRecords: dashboard.records,
    mealLogs: nutrition.meals,
    water: nutrition.water,
    pantry: dashboard.pantry,
    recipes: dashboard.recipes,
    dishRequests: dashboard.dishRequests,
    cycle: dashboard.cycle,
  };

  if (format === 'json') {
    return new Response(JSON.stringify(bundle, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="ai-sports-health-${stamp}.json"`,
      },
    });
  }

  // CSV：只导出最常用的两张表，多表打包成 zip 在 2C2G 上成本高，改为多段分隔的可读格式
  const sections: string[] = [];

  sections.push('# body_measurements');
  sections.push('date,weight_kg');
  for (const point of bundle.bodyMeasurements) sections.push(`${point.date},${point.value}`);

  sections.push('');
  sections.push('# workouts');
  sections.push('sport_type,start_at,duration_s,distance_km,calories,train_load,volume_kg');
  for (const workout of bundle.workouts) {
    sections.push(
      [
        workout.sportType,
        workout.startAt,
        workout.durationS ?? '',
        workout.distanceKm ?? '',
        workout.calories ?? '',
        workout.trainLoad ?? '',
        workout.volumeKg,
      ].join(','),
    );
  }

  sections.push('');
  sections.push('# meal_logs');
  sections.push('meal_type,label,portion,kcal,protein_g,fat_g,carbs_g,estimated');
  for (const meal of bundle.mealLogs) {
    sections.push(
      [
        meal.mealType,
        `"${meal.label.replace(/"/g, '""')}"`,
        `"${meal.portionLabel}"`,
        meal.kcal,
        meal.protein ?? '',
        meal.fat ?? '',
        meal.carbs ?? '',
        meal.estimated ? 'yes' : 'no',
      ].join(','),
    );
  }

    return new Response(sections.join('\n'), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="ai-sports-health-${stamp}.csv"`,
      },
    });
  });
}
