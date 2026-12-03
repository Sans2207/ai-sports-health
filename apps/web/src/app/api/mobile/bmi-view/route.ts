/**
 * /api/mobile/bmi-view —— BMI 计算器页要的**预填值**（就两个数）。
 *
 * ## 为什么是"预填值"而不是"算好的结果"
 *
 * 产品 `tools/bmi-calculator/page.tsx` 是 Server Component，但它只做一件事：
 * 把档案里的身高体重喂给 `<BmiCalculator initial={...} />` 做预填，
 * **计算与分级全在客户端组件里**（`classifyBmi` / `healthyWeightRange` /
 * `waistHipRatio`，纯函数无网络）。所以这里要搬的只有"预填"这一步：
 * 调产品同一行 `const { profile } = await getDashboardData()`，把两个数吐出来。
 *
 * 客户端页面拿到后直接渲染 `<BmiCalculator initial={{...}} />`，
 * 分级标准/刻度/健康区间都跑产品同一个组件 —— 不存在第二套实现。
 */

import { guarded, ok } from '@/lib/api';
import { getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    // 与产品 page.tsx L13 同一行
    const { profile } = await getDashboardData();

    return ok({
      weightKg: profile.weightKg,
      heightCm: profile.heightCm,
    });
  });
}