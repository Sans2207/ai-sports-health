/**
 * GET /api/metabolism —— 自适应代谢引擎（AME）的当日快照
 *
 * 引擎的全部结论都从 `packages/core/src/metabolism` 出来，这里只做取数与
 * 「每天算一次」的惰性触发，不写任何公式。
 *
 * 查询参数：
 *   ?recompute=1   强制重算（补录体重/饮食后想立刻看新结论时用）
 *   ?date=YYYY-MM-DD  查历史某一天；默认今天
 *
 * 幂等性：不加 `recompute` 时，同一天第一次访问会算并落库，
 * 之后仍是只读——这就是「每天获取这些数据计算一次」的实现。
 */

import { toIsoDate } from '@ash/core/format/index';
import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource, getMetabolicSnapshotToday } from '@/lib/data';
import { resolveUserId } from '@/lib/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const params = new URL(request.url).searchParams;

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const dateParam = params.get('date');
    const date =
      dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : toIsoDate(new Date());

    if (params.get('recompute') !== '1') {
      // 惰性取：当天已有快照就是纯读
      const snapshot = await getMetabolicSnapshotToday(date);
      if (!snapshot) {
        return fail('conflict', '这一天还没有代谢快照，先用 ?recompute=1 触发一次计算', 409);
      }
      return ok(snapshot);
    }

    // 强制重算：演示模式的结果是静态的，直接返回即可
    if (currentDataSource() === 'demo') {
      const demo = await import('@/lib/data/demo');
      return ok(demo.getDemoMetabolicSnapshot());
    }

    const userId = (await resolveUserId()) ?? auth.userId;
    const { recomputeMetabolicSnapshot } = await import('@/lib/metabolism/daily');
    const snapshot = await recomputeMetabolicSnapshot(userId, date);
    return ok(snapshot);
  });
}
