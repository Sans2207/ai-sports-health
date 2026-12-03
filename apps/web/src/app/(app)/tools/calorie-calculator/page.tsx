/**
 * 热量计算器页（2026-10-29 改版 · 模板 D）
 *
 * Server Component 取档案（含真实生日算周岁）做预填；公式对照与结果在客户端组件里。
 */

import { calcAge } from '@ash/core/body/index';
import type { Gender } from '@ash/core/domain/index';
import { CalorieCalculator } from '@/features/body/calorie-calculator';
import { getDashboardData } from '@/lib/data';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function CalorieCalculatorPage() {
  const { profile, dataSource } = await getDashboardData();
  const userId = await resolveUserId();

  // 档案里有生日；这里用 prisma 取真实生日算周岁，取不到时退回 snapshot 的 ageYears
  let ageYears = profile.ageYears;
  if (dataSource === 'database' && userId != null) {
    const { prisma } = await import('@ash/db');
    const row = await prisma.profile.findUnique({
      where: { userId: BigInt(userId) },
      select: { birthdate: true },
    });
    if (row) ageYears = calcAge(row.birthdate);
  }

  return (
    <CalorieCalculator
      initial={{
        weightKg: profile.weightKg,
        heightCm: profile.heightCm,
        ageYears,
        gender: profile.gender as Gender,
        bodyFatPct: profile.bodyFatPct,
      }}
    />
  );
}