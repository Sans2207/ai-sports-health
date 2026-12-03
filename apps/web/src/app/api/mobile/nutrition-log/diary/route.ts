/**
 * GET /api/mobile/nutrition-log/diary —— 本地 App「饮食历史」页的服务端半边
 *
 * ## 它对应网页的哪个页面
 *
 * `apps/web/src/app/(app)/nutrition/diary/page.tsx`（服务端组件）：
 * 页面里 `await` 两个数据函数 + 一次热量目标推导，然后把 4 个 props 交给
 * 客户端组件 `@/features/foods/nutrition-diary`（`NutritionDiary`）。
 *
 * App 里没有 Node / 没有库，所以把**那 4 个 props** 原样算好、原样吐出来，
 * 客户端只负责「fetch → 把同一组件渲染出来」。
 *
 * ## 为什么用这两个函数（不自己拼 /api/meal-logs + /api/profile）
 *
 * 与 `/api/mobile/nutrition` 同一个理由：**口径必须逐位相同**。
 *   · `getDashboardData()`  —— 网页 diary 页取 goalType / activityLevel / 当日活动消耗用的就是它；
 *   · `getNutritionPageData()` —— 网页 diary 页取「今天的餐次明细（已由服务端解析好名字）」
 *     与 `today` 用的就是它。
 * 网页那两行 `calcTdee → calcDailyTarget`（page.tsx:20-31）在下面**逐行照抄**，
 * 只换了参数来源（函数返回值 vs 页面里的同名变量）。公式本身一行没改：
 * 唯一的真源在 `@ash/core/body`，接口里不写任何新算法。
 *
 * ⚠️ 抄的那 6 行与网页 `nutrition/diary/page.tsx` 是**同源镜像**：
 *    改公式请改 `@ash/core`（两边自动同步）；改取数口径要同时看这个文件。
 *    （`lib/views/today.ts` 的 `buildTodayView` 算的是同一个数，但它还会多跑
 *    一次手环实时查询与本日训练过滤，历史页用不上，所以这里没借它。）
 *
 * ## 返回形状
 *
 * `{ data: { today, dataSource, targetKcal, demoMeals } }` —— 与页面传给组件的
 * 4 个 props 一一对应（`demoMeals` 就是页面里的 `demoMeals: DiaryRow[]`）。
 *
 * 注意 `demoMeals` **只在演示模式下会被组件用到**（组件在 database 模式下会自己
 * 按所选日期去拉 `/api/meal-logs?date=`）。仍然照页面原样返回：少看到一个字段
 * 就去猜"什么时候用得上"是维护灾难。
 *
 * ## 鉴权
 *
 * 与网页页面一致：不单独拦。数据函数内部走 `resolveUserId()`
 * （会话 → `DEFAULT_USER_EMAIL` → 库里第一个账号）。本机是免登录模式，
 * APK 不带 cookie 也能取到数；一旦 `REQUIRE_LOGIN=true`，这里会由数据层报错，
 * 与网页页面同时失效 —— 行为一致，不会出现"网页能看、App 白屏"。
 */

import { calcDailyTarget, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { guarded, ok } from '@/lib/api';
import { getDashboardData, getNutritionPageData } from '@/lib/data';

export const runtime = 'nodejs';
/* 每次按当前用户、当前时刻现算：不允许缓存或构建期预渲染 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /* 与页面 page.tsx:17 同一对函数、同一个 Promise.all（并发而不是串行） */
    const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
    const { profile, daily, dataSource } = dashboard;

    /* ↓↓↓ 以下到 target 为止，逐行镜像 nutrition/diary/page.tsx:20-31 ↓↓↓ */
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
    /* ↑↑↑ 镜像结束：以下只是把页面传给组件的 props 序列化 ↑↑↑ */

    return ok({
      /** 页面里的 `today={page.today}`：客户端拿它当天花板的日期 */
      today: page.today,
      /** 页面里的 `dataSource={dataSource}`：演示模式不做 date 切换请求 */
      dataSource,
      /** 页面里的 `targetKcal={target.targetKcal}` */
      targetKcal: target.targetKcal,
      /** 页面里的 `demoMeals={demoMeals}`：字段与 `DiaryRow` 完全一致 */
      demoMeals: page.meals.map((meal) => ({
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
      })),
    });
  });
}