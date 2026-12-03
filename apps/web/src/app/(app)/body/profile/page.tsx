/**
 * 个人档案（2026-10-29 改版 · 模板 D）
 *
 * Server Component 只读出当前档案（含最新体重）交给 <ProfileForm>；
 * 表单分组、实时能量预览与 sticky 保存都在客户端组件里。
 */

import { toIsoDate } from '@ash/core/format/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import { ProfileForm, type ProfileFormInitial } from '@/features/body/profile-form';
import { currentDataSource } from '@/lib/data';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

const DEFAULT_BIRTHDATE = '1996-01-01';

export default async function BodyProfilePage() {
  const userId = await resolveUserId();
  const useDb = currentDataSource() === 'database' && userId != null;

  let initial: ProfileFormInitial = {
    heightCm: 170,
    birthdate: DEFAULT_BIRTHDATE,
    gender: 'male',
    bodyFatPct: null,
    activityLevel: 'moderate',
    goalType: 'maintain',
    targetWeightKg: null,
    weightKg: null,
    unitPrefs: { weight: 'kg', length: 'cm', energy: 'kcal', distance: 'km' },
  };

  if (useDb) {
    const { prisma } = await import('@ash/db');
    const [row, latest] = await Promise.all([
      prisma.profile.findUnique({ where: { userId: BigInt(userId) } }),
      prisma.bodyMeasurement.findFirst({
        where: { userId: BigInt(userId), weightKg: { not: null } },
        orderBy: { date: 'desc' },
      }),
    ]);

    if (row) {
      const unitPrefs = (row.unitPrefs as ProfileFormInitial['unitPrefs'] | null) ?? {};
      initial = {
        heightCm: row.heightCm,
        birthdate: toIsoDate(row.birthdate),
        gender: row.gender as Gender,
        bodyFatPct: row.bodyFatPct,
        activityLevel: row.activityLevel as ActivityLevel,
        goalType: row.goalType as GoalType,
        targetWeightKg: row.targetWeightKg,
        weightKg: latest?.weightKg ?? null,
        unitPrefs: {
          weight: unitPrefs.weight ?? 'kg',
          length: unitPrefs.length ?? 'cm',
          energy: unitPrefs.energy ?? 'kcal',
          distance: unitPrefs.distance ?? 'km',
        },
      };
    }
  }

  return <ProfileForm initial={initial} />;
}