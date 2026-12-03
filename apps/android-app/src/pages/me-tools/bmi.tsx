/**
 * BMI 计算器（`/tools/bmi-calculator`）—— **产品页的逐行照抄**，只换"预填值从哪来"。
 *
 * ## 改之前的样子（为什么不算复刻）
 *
 * 旧版本把 `<BmiCalculator>` 包进一层 `<Card className="p-4">`。
 * 产品页是直接 `<BmiCalculator initial={...} />`，而组件内部**自己就是两张卡**
 * （「输入」+「结果」）。多包一层卡 = 多一圈边框/投影/内边距，整页高度与所有
 * 元素位置全下移 —— 实测像素差 9.71%。
 *
 * ## 现在
 *
 * 产品：`const { profile } = await getDashboardData();` → 取两个数做预填。
 * 本地：`GET /api/mobile/bmi-view` 里跑的**也是** `getDashboardData()`，
 * 只把 `{ weightKg, heightCm }` 吐回来；客户端拿到后原样渲染同一个组件
 * （分级标准、刻度、健康体重区间全部走 `@ash/core`，两端必然一致）。
 *
 * 这个文件里除了 `useApi` 与下面那两行 loading/error，其余与
 * `apps/web/src/app/(app)/tools/bmi-calculator/page.tsx` 一一对应。
 */

import { BmiCalculator } from '@/features/body/bmi-calculator';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

/**
 * `GET /api/mobile/bmi-view` 的返回形状。
 *
 * 按配方 §2.3：**不 import web 侧类型**（`import type { X } from '@/lib/data'`），
 * 一旦 import，tsc 会把整个 `apps/web/src` 拉进 App 的类型检查程序里去。
 * 这里只拷页面真正用到的两个字段。
 */
interface BmiViewPayload {
  weightKg: number | null;
  heightCm: number | null;
}

export function BmiPage() {
  const { data, loading, error, reload } = useApi<BmiViewPayload>(
    () => apiGet<BmiViewPayload>('/api/mobile/bmi-view'),
    [],
  );

  /*
   * 产品是服务端组件，数据随 HTML 一起到，所以它没有加载/错误态。
   * 本地必须自己补这两个分支；骨架带上 `animate-pulse` 是有意的 ——
   * 像素对照台（`_tools/pixdiff2.mjs`）靠"骨架屏消失"判断页面已就绪，
   * 不带 pulse 会被当成已稳定，截到一张加载中的假差异。
   */
  if (loading && !data) return <PageState loading what="档案" />;
  if (error && !data) return <PageState error={error} reload={reload} what="档案" />;

  const { weightKg, heightCm } = data as BmiViewPayload;

  /* ↓↓↓ 与产品 page.tsx L15 同一行 ↓↓↓ */
  return <BmiCalculator initial={{ weightKg, heightCm }} />;
}