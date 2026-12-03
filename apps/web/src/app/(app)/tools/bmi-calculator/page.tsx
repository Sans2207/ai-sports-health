/**
 * BMI 计算器页（2026-10-29 改版 · 模板 D）
 *
 * Server Component 只取当前档案的体重 / 身高做预填，计算与分级在客户端组件里完成。
 */

import { BmiCalculator } from '@/features/body/bmi-calculator';
import { getDashboardData } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function BmiCalculatorPage() {
  const { profile } = await getDashboardData();

  return <BmiCalculator initial={{ weightKg: profile.weightKg, heightCm: profile.heightCm }} />;
}