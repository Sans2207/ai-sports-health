/**
 * GET /api/mobile/nutrition —— 给「打包进手机的本地 App」的饮食页**一次取齐**
 *
 * ## 为什么新增这个接口（而不是让 App 自己拼几个现成的 /api/*）
 *
 * 本地 App（`apps/android-app`）的饮食页是纯客户端渲染，能调的只有 `/api/*`。
 * 把网页饮食页搬过去时，发现「拼现成接口」有三个绕不过去的坑（都是本机实测）：
 *
 * 1. **餐次明细拿不到名字**。`/api/meal-logs` 只回裸外键（recipeId / foodId），
 *    网页版是在服务端批量取名（见 `lib/data/prisma.ts` 的 mealRecipeName / mealFoodName）。
 *    客户端要自己解名字，就得拉整本食材库：实测 **1410 条**，单页 100 条已经 49 KB；
 *    而 `/api/recipes` 的全量列表在本机实测 **>10 s 超时**。手机上这条路走不通。
 *    取名逻辑本来就在服务端，放这儿不重复实现。
 *
 * 2. **口径必须和网页逐位相同**。目标 / 结余 / 宏量目标一旦在 App 里另算一遍，
 *    手机上看到一个数、电脑上看到另一个数 —— 这种"两个界面说两个数"的 bug 极难发现
 *    （规格 §4 计算口径约定：公式只在 packages/core 里，页面不重写）。
 *    所以这里**直接复用网页饮食页用的那几个函数**：
 *      `getDashboardData()` → `buildTodayView()`（结余 / 目标 / 宏量目标 / 活动消耗）
 *      `getNutritionPageData()`（带名字的餐次明细）
 *    一行公式都不新写。
 *
 * 3. **往返次数**。APK 在手机上、服务在电脑上，一次请求比分三四次稳（规格 §10.1）。
 *
 * ## 口径：TDEE（与网页饮食页一致，**有意**与今日页不同）
 *
 * 饮食页的每日目标是 `calcTdee → calcDailyTarget`（TDEE ± 目标调整）；
 * 今日页是基础代谢口径。两处并存是项目里的**历史决定**，不在本接口里统一。
 *
 * ## 只支持「今天」
 *
 * `getDashboardData()` 内部把日期钉死成今天（与网页今日页同源）。想看历史日期，
 * 继续用 `/api/meal-logs?date=YYYY-MM-DD`。本接口**故意不开 date 参数**：
 * 开了却只算今天，比不开口子更坑。
 */

import { MEAL_TYPE_LABELS, MEAL_TYPES } from '@ash/core/domain/index';
import type { MealType } from '@ash/core/domain/index';
import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource, getDashboardData, getNutritionPageData } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';

export const runtime = 'nodejs';
/* 每次都按当前用户、当前时刻的数据现算：不允许任何缓存或构建期预渲染 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /* 演示模式不查库、也不需要用户（与 `/api/meal-logs` 的处理方式一致） */
    if (currentDataSource() !== 'demo') {
      const auth = await requireUser();
      if (!auth.ok) return auth.response;
    }

    const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
    const view = await buildTodayView(dashboard);

    /*
     * 宏量的分子：今日各餐营养汇总。
     * 与网页饮食页**同一写法** —— 从每条日志的营养快照求和，而不是用
     * `dashboard.nutrition`（那里面不含手动补录，且已被取整成整数）。
     */
    const macroIntake = page.meals.reduce(
      (acc, meal) => ({
        protein: acc.protein + (meal.protein ?? 0),
        fat: acc.fat + (meal.fat ?? 0),
        carbs: acc.carbs + (meal.carbs ?? 0),
      }),
      { protein: 0, fat: 0, carbs: 0 },
    );

    /*
     * 有没有「目标」取决于有没有体重：`buildTodayView` 在 weightKg = 0 时
     * 算出的 targetKcal 是 0。App 侧看到 hasTarget=false 就不画 0/0 的进度条，
     * 而是提示"先去补档案"。
     */
    const hasTarget = (dashboard.profile.weightKg ?? 0) > 0;

    const mealsByType = MEAL_TYPES.map((type) => {
      const items = page.meals.filter((meal) => meal.mealType === type);
      return {
        mealType: type as MealType,
        label: MEAL_TYPE_LABELS[type as MealType],
        /* 空餐次也要返回（App 要显示"还没记录"，而不是整组消失） */
        kcal: Math.round(items.reduce((sum, meal) => sum + meal.kcal, 0)),
        count: items.length,
        items: items.map((meal) => ({
          id: meal.id,
          label: meal.label,
          portionLabel: meal.portionLabel,
          kcal: Math.round(meal.kcal),
          protein: meal.protein,
          fat: meal.fat,
          carbs: meal.carbs,
          estimated: meal.estimated,
        })),
      };
    });

    return ok({
      date: page.today,
      dataSource: dashboard.dataSource,

      /* ── 热量：全部来自 buildTodayView，App 只负责显示 ── */
      energy: {
        /** 今日已吃 = 饮食日记汇总 + 手动补录（与网页首页/饮食页同一个加法） */
        intakeKcal: view.intakeKcal,
        /** 其中来自饮食日记的部分（给"手动补录"拆分用） */
        mealKcal: Math.round(dashboard.nutrition.kcal),
        manualIntakeKcal: dashboard.manual.intakeKcal ?? 0,
        /** 每日目标（TDEE 口径） */
        targetKcal: view.targetKcal,
        /** 今日活动消耗（可抵扣；网页饮食页的"目标"= 目标 + 它） */
        burnedKcal: view.burnedKcal,
        /** 今日可摄入 = 每日目标 + 活动消耗 */
        availableKcal: view.availableKcal,
        /** 结余（超了为负） */
        remainingKcal: view.remainingKcal,
        /** 结余的绝对值，App 直接显示，不用判符号 */
        remainingAbs: view.remainingAbs,
        /** 「今日结余」/「今日已超出」—— 与网页同一句文案 */
        remainingLabel: view.remainingLabel,
        /** 完成度 0~1（已 clamp） */
        completion: view.completion,
        pct: view.pct,
        overBudget: view.overBudget,
        hasTarget,
      },

      /* ── 宏量：分子来自日志求和，分母来自 view.macros ── */
      macros: {
        actual: macroIntake,
        target: hasTarget
          ? {
              proteinG: view.macros.proteinG,
              fatG: view.macros.fatG,
              carbsG: view.macros.carbsG,
            }
          : null,
        carbsClamped: view.macros.carbsClamped,
      },

      mealsByType,
    });
  });
}