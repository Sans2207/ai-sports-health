/**
 * /api/mobile/today —— 本地 App（APK）今日页的**补差**接口。
 *
 * ## 为什么需要它（现有接口确实缺这一块）
 *
 * 今日页三环里的「运动」= `max(今日训练记录时长, 手环实时 exercise_minutes)`，
 * 「步数」= `max(daily_summary.steps, 手环实时 steps)`（口径见 `lib/views/today.ts`）。
 * 后一半来自 `health_sample` 里 `source='band_live'` 的**当日累计快照**
 * （`getLiveMoveToday()` 取当天最大值），它**不在** `daily_summary` 里，
 * 所以现有接口一个都读不到：
 *   · `/api/health/today` 只给 daily_summary 的今日行 + 几个稀疏指标的最新样本；
 *   · `/api/health/live` 给「最新一条」样本，既不按天聚合、也不区分 source
 *     （拿它当"今日步数"会把昨天的样本算进来）。
 *
 * 结果就是：网页版能显示「今天手环动了 24 分钟」，只调现有接口的 APK 会显示 0/35。
 * 所以这里把网页端**同一个函数** `getLiveMoveToday()` 原样透出，两端口径物理一致。
 *
 * ## 为什么不顺手做成「整页聚合」接口
 *
 * 今日页其余 5 块要的数据（档案 / 今日汇总 / 饮食 / 手动补录 / 训练 / 体测）
 * 在既有 `/api/profile`、`/api/daily-summary`、`/api/meal-logs`、`/api/daily-manual`、
 * `/api/workouts`、`/api/body/measurements` 里都已经有了，客户端按 `@ash/core`
 * 的同一套公式本地算（见 `apps/android-app/src/pages/today.tsx`）。
 * 只在"现有接口拿不到的那一半"上开口子，避免为了省一次请求而出现第二份口径实现。
 *
 * ## 客户端怎么用
 *
 * 当作**可选**数据：请求失败就退化成"没有实时数据"（等价于网页端演示模式下
 * `getLiveMoveToday()` 返回 null 的行为），不允许它把整页拖成错误态。
 */

import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource, getLiveMoveToday } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    // 演示模式没有实时流：明确返回 null，而不是用 daily_summary 冒充"实时"
    if (currentDataSource() === 'demo') {
      return ok({
        dataSource: 'demo' as const,
        live: { steps: null, exerciseMin: null },
      });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const live = await getLiveMoveToday();

    return ok({ dataSource: 'database' as const, live });
  });
}