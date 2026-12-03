/**
 * GET /api/mobile/workout-records/new —— 「记录运动」页（`/workouts/new`）的表单初始数据
 *
 * ## 产品页要什么
 *
 * `app/(app)/workouts/new/page.tsx` 是服务端组件，它**只取一件事**：动作库候选
 * （力量训练那一栏的 `<datalist>` 提示用）。页面的全部交互都在客户端组件
 * `<WorkoutWizard exercises={...} />` 里，所以本地 App 只需要把 `exercises` 拿到手，
 * 然后**原样渲染同一个 WorkoutWizard**。
 *
 * ## 口径：与产品页逐行相同
 *
 * 产品页里那段查询是内联在页面里的（没有单独的 data 函数可以复用），所以这里
 * 按**原样**复制同一段 Prisma 查询：
 *
 *   prisma.exercise.findMany({
 *     select: { id, name, category },
 *     orderBy: { name: 'asc' },
 *     take: 300,
 *   })
 *
 * 复制查询而不是改写（比如改成模糊搜索、改成按分组排序）是**有意的**：
 * 手机上弹出的动作候选列表要和电脑上完全一样，用户才不会觉得"同一台设备两个 App"。
 * 如果哪天产品页改了这段查询，这里必须跟着改（两处都写了同样的注释，方便搜）。
 *
 * ## 演示模式
 *
 * 演示模式（DATA_SOURCE != database）没有动作库表。产品页在这种情况下查库会抛错；
 * 本地这里返回**空数组**：WorkoutWizard 的 datalist 是纯提示，空了只是没有自动补全，
 * 手动输入动作名照样能保存（`/api/workouts` 会按名字建自定义动作）。
 * 让整页因为"没有候选"而打不开是不合理的降级。
 */

import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 与产品页 `ExerciseOption` 一致的形状（见 features/workouts/workout-wizard.tsx） */
interface ExerciseOptionDto {
  id: number;
  name: string;
  category: string | null;
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return ok({ dataSource: 'demo' as const, exercises: [] as ExerciseOptionDto[] });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const rows = await prisma.exercise.findMany({
      select: { id: true, name: true, category: true },
      orderBy: { name: 'asc' },
      take: 300,
    });

    return ok({
      dataSource: 'database' as const,
      exercises: rows.map((row) => ({
        /* id 是 BigInt：直接 JSON.stringify 会抛「Do not know how to serialize a BigInt」 */
        id: Number(row.id),
        name: row.name,
        category: row.category,
      })),
    });
  });
}