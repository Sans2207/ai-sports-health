/**
 * 热量计算器（`/tools/calorie-calculator`）—— **产品页的逐行照抄**，只换"预填值从哪来"。
 *
 * ## 改之前的样子（为什么不算复刻）
 *
 * 旧版本同样多包了一层 `<Card className="p-4">`（组件内部本来就有「输入」「结果」
 * 两张卡），并且把"用真实生日算周岁"这一步放在客户端做。实测像素差 6.09%。
 *
 * ## 现在
 *
 * 产品页在服务端做了两件事：取档案快照 + 用 **prisma 里的真实生日** `calcAge()`
 * 算周岁（快照里的 `ageYears` 可能是几个月前的）。后者浏览器做不到（要 `@ash/db`
 * 与当前用户），所以整段搬到 `/api/mobile/calorie-view` 里照抄，
 * 连 `dataSource === 'database' && userId != null` 这个条件都保持原样。
 *
 * 客户端只负责把 `initial` 交给产品同一个 `<CalorieCalculator />`：
 * 5 个公式对照、TDEE、每日目标、宏量全部跑组件自己的实现，两端必然同数。
 *
 * 这个文件里除了 `useApi` 与下面那两行 loading/error，其余与
 * `apps/web/src/app/(app)/tools/calorie-calculator/page.tsx` 一一对应。
 */

import type { Gender } from '@ash/core/domain/index';
import { CalorieCalculator } from '@/features/body/calorie-calculator';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

/**
 * `GET /api/mobile/calorie-view` 的返回形状。
 *
 * 字段与产品 page.tsx 传给组件的 `initial` **完全一致**（含真实周岁 ageYears）。
 * 同样按配方 §2.3 自己写一遍，不从 web 侧 import 类型。
 */
interface CalorieViewPayload {
  initial: {
    weightKg: number | null;
    heightCm: number;
    ageYears: number;
    gender: Gender;
    bodyFatPct: number | null;
  };
}

export function CaloriePage() {
  const { data, loading, error, reload } = useApi<CalorieViewPayload>(
    () => apiGet<CalorieViewPayload>('/api/mobile/calorie-view'),
    [],
  );

  /* 加载 / 错误态：产品由服务端渲染承担，本地必须自己补（骨架带 animate-pulse，见 bmi.tsx） */
  if (loading && !data) return <PageState loading what="档案" />;
  if (error && !data) return <PageState error={error} reload={reload} what="档案" />;

  const { initial } = data as CalorieViewPayload;

  /* ↓↓↓ 与产品 page.tsx L31-39 同一行 ↓↓↓ */
  return <CalorieCalculator initial={initial} />;
}