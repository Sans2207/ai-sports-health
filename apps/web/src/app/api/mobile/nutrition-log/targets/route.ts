/**
 * GET /api/mobile/nutrition-log/targets —— 本地 App「热量 / 宏量目标」页的服务端半边
 *
 * ## 它对应网页的哪个页面
 *
 * `apps/web/src/app/(app)/nutrition/targets/page.tsx`（服务端组件）：
 * 读 `searchParams`（weightKg / activity / goal / exercise）→ 取档案 →
 * 用 `@ash/core` 算 BMR / TDEE / 每日目标 / 宏量目标 → 把一个 `TargetsFormData`
 * 交给客户端组件 `@/features/foods/nutrition-targets-form`。
 *
 * App 里没有服务端组件，"表单 GET 提交 → 服务端按同一套公式重算"这一环必须
 * 有个 HTTP 端点，所以：**这个接口就是那个服务端重算**。参数名与网页的
 * searchParams 一模一样（`weightKg` / `activity` / `goal` / `exercise`），
 * 这样客户端把表单字段原样搬进 query string 就能得到和网页一模一样的数字。
 *
 * ## 一处必须说清的"搬运改动"
 *
 * 网页是 `<form method="get">` 无 JS 提交，浏览器刷新整页、服务端重渲染。
 * App 是本地 SPA（hash 路由），没有"整页刷新"，所以客户端那一侧是
 * 「拦下 submit → 把字段写进 hash query → 重新请求本接口 → 换 props」。
 * 这只改变了**表单怎么触达重算**，重算本身仍是下面这段、
 * 与 `targets/page.tsx:21-64` 逐行同源的代码，公式全部来自 `@ash/core`。
 *
 * ## 返回形状
 *
 * `{ data: TargetsFormData }`，字段名与页面传给组件的 `data` 完全一致
 * （类型就从组件文件里 `import type` 过来，两边不可能漂移）。
 */

import { ACTIVITY_LEVEL_ORDER } from '@ash/core/domain/index';
import { calcBmr, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { guarded, ok } from '@/lib/api';
import { getDashboardData } from '@/lib/data';
import type { TargetsFormData } from '@/features/foods/nutrition-targets-form';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    /* 与页面 `searchParams` 的同名参数：缺省（undefined）与空串走同一条兜底 */
    const params = {
      weightKg: url.searchParams.get('weightKg') ?? undefined,
      activity: url.searchParams.get('activity') ?? undefined,
      goal: url.searchParams.get('goal') ?? undefined,
      exercise: url.searchParams.get('exercise') ?? undefined,
    };

    const { profile, daily } = await getDashboardData();

    /* ↓↓↓ 以下到 return 为止，逐行镜像 nutrition/targets/page.tsx:22-64 ↓↓↓ */
    const weightKg = Number(params.weightKg) > 0 ? Number(params.weightKg) : (profile.weightKg ?? 0);
    const activityLevel = (
      ACTIVITY_LEVEL_ORDER.includes(params.activity as ActivityLevel)
        ? params.activity
        : profile.activityLevel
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

    const data: TargetsFormData = {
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
    };

    return ok(data);
  });
}