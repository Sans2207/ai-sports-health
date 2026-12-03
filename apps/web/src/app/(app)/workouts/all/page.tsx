/**
 * 全部运动记录（`/workouts/all` · 模板 B）
 *
 * 取全量（见 lib/data 的 getWorkoutHistory）：「累计」口径必须准确。
 * 个人纪录走独立的 `getPersonalRecords()`，不复用 getDashboardData。
 */

import { toIsoDate } from '@ash/core/format/index';
import { WORKOUT_PERIODS } from '@ash/core/training/index';
import type { WorkoutPeriod } from '@ash/core/training/index';
import { getPersonalRecords, getWorkoutHistory } from '@/lib/data';
import { AllWorkoutsView } from '@/features/workouts/all-workouts-view';
import { PersonalRecordsCard } from '@/features/workouts/personal-records-card';

export const dynamic = 'force-dynamic';

/** 只认白名单里的口径，其余（含没传）一律回落到「月」 */
function normalizePeriod(raw: string | undefined): WorkoutPeriod {
  return (WORKOUT_PERIODS as readonly string[]).includes(raw ?? '') ? (raw as WorkoutPeriod) : 'month';
}

export default async function AllWorkoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const { period } = await searchParams;
  const [{ items, total }, records] = await Promise.all([getWorkoutHistory(), getPersonalRecords()]);

  return (
    <AllWorkoutsView
      workouts={items}
      today={toIsoDate(new Date())}
      total={total}
      initialPeriod={normalizePeriod(period)}
      extraSections={<PersonalRecordsCard records={records} />}
    />
  );
}