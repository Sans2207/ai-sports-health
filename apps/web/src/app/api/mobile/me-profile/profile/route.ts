/**
 * GET /api/mobile/me-profile/profile —— 本地 App「个人档案」页（`/body/profile`）的取数接口。
 *
 * ## 为什么不用现成的 `/api/profile`
 *
 * `/api/profile` 返回的是「档案 + 最新体重 + BMR/TDEE/每日目标/宏量预览」，
 * 是给**别的客户端**（今日页、饮食页）用的。档案表单要的是另一份东西：
 *
 *   ① `weightKg` 取「最近一条**带体重**的体测」（`weightKg: { not: null }`）；
 *      `/api/profile` 取的是「最近一条体测」—— 如果最新那条只有围度，
 *      它会回 null，表单里体重就空了。
 *   ② `unitPrefs` 要做**四舍五入到默认档**的合并（`?? 'kg'` 之类），
 *      页面在服务端做完了才交给表单。
 *
 * 这两处都是页面 `app/(app)/body/profile/page.tsx` 的行为，所以在服务端原样复刻，
 * 让 App 里的 <ProfileForm initial> 与网页拿到的是同一份 initial。
 *
 * ## 写操作不走这里
 *
 * 表单保存走产品既有的 `PUT /api/profile`（组件内部 `fetchJson('/api/profile')`）。
 * 本文件只读不写 —— 没有任何第二套保存逻辑。
 */

import { toIsoDate } from '@ash/core/format/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import type { ProfileFormInitial } from '@/features/body/profile-form';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 页面 DEFAULT_BIRTHDATE 原值 */
const DEFAULT_BIRTHDATE = '1996-01-01';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const userId = await resolveUserId();
    const useDb = currentDataSource() === 'database' && userId != null;

    /* 兜底初值与页面第 26–34 行逐字相同（演示模式 / 还没建过档案就走这里） */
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

    return ok({ initial, dataSource: currentDataSource() });
  });
}