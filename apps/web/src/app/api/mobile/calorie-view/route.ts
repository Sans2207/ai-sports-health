/**
 * /api/mobile/calorie-view —— 热量计算器页要的**预填值**（含真实周岁）。
 *
 * ## 为什么要单独一个接口，而不是复用 `/api/profile`
 *
 * 产品 `tools/calorie-calculator/page.tsx` 除了档案快照，还多做了一步：
 * 用 **prisma 里的真实生日** `calcAge()` 算周岁，而不是用快照里预存的
 * `ageYears`（年龄会随时间涨，快照可能是几个月前的）：
 *
 *   let ageYears = profile.ageYears;
 *   if (dataSource === 'database' && userId != null) {
 *     const row = await prisma.profile.findUnique({ ... select: { birthdate: true } });
 *     if (row) ageYears = calcAge(row.birthdate);
 *   }
 *
 * 这一步在浏览器里做不到（要有 `@ash/db` 与当前用户），所以整段照抄到这里。
 * 客户端页面只负责把 `initial` 交给产品同一个 `<CalorieCalculator />`。
 *
 * ⚠️ 顺序/条件一个字都没改：`dataSource === 'database'` 且 `userId != null` 才查库，
 * 查不到就退回快照的 `ageYears`。演示模式下不查库（`getDashboardData()` 的 demo 分支
 * 本来也没有这条 profile 记录）。
 */

import { calcAge } from '@ash/core/body/index';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    // 与产品 page.tsx L16-17 同一行
    const { profile, dataSource } = await getDashboardData();
    const userId = await resolveUserId();

    // 与产品 page.tsx L19-28 同一段（注释见文件头）
    let ageYears = profile.ageYears;
    if (dataSource === 'database' && userId != null) {
      const { prisma } = await import('@ash/db');
      const row = await prisma.profile.findUnique({
        where: { userId: BigInt(userId) },
        select: { birthdate: true },
      });
      if (row) ageYears = calcAge(row.birthdate);
    }

    return ok({
      initial: {
        weightKg: profile.weightKg,
        heightCm: profile.heightCm,
        ageYears,
        gender: profile.gender,
        bodyFatPct: profile.bodyFatPct,
      },
    });
  });
}