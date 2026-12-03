/**
 * /api/mobile/band-view —— 手环页（`/band`）需要的整页服务端组合结果。
 *
 * ## 做法与 `mobile/workouts-view` 完全一致
 *
 * 产品 `apps/web/src/app/(app)/band/page.tsx` 是服务端组件，直接调
 * `loadBandView()`，把结果作为 props 交给 `<BandPageView>`。
 * 本地 App 没有数据库，所以在这里调**同一个函数**，返回同一份 `BandViewData`。
 *
 * ## 为什么这一步不能省（历史教训）
 *
 * 改版前手机端手环页和桌面端是两套 JSX，各自打 `/api/health/today`
 * 再自己算一遍。结果是同一台手环、同一时刻，两端会显示不同的数字，
 * 甚至出现「主卡说未连接、今日数据却有 913 步」的自相矛盾。
 *
 * 热量估算（`estimateActiveKcal`）与睡眠分段折叠（`foldSleepSegments`）
 * 尤其不能各算一份 —— 那是纯函数，两端只要有一份实现不同，
 * 913 步对应的千卡数就会不一样，而且极难从截图上发现。
 */

import { NextResponse } from 'next/server';

import { loadBandView } from '@/features/band/band-view-data';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    const data = await loadBandView();
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    /*
     * `loadBandView` 内部已经把失败降级成空态了，走到这里说明是更外层的问题
     * （模块加载失败等）。仍然返回 200 + 空态：手环是可选外设，
     * 没连过手环的用户不该看到一个 500 页面。
     */
    console.warn('[api/mobile/band-view] 组装失败：', err);
    const { emptyBandView } = await import('@/features/band/band-view-data');
    return NextResponse.json({ ok: true, data: emptyBandView() });
  }
}
