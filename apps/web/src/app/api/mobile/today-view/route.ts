/**
 * /api/mobile/today-view —— 今日页需要的**整页服务端组合结果**。
 *
 * ## 为什么改成这个形状（2026-11-02 像素级复刻时的架构修正）
 *
 * 之前本地今日页（`apps/android-app/src/pages/today.tsx`，815 行）是**手抄**
 * `lib/views/today.ts` 的算式再逐块拼界面，代价有三：
 *
 *   1. 抄一遍就有偏差：文件头自己列了三条"与网页端已知差异"（训练记录取法、
 *      体重窗口 180 条 vs 180 天…）。用户看到的就是"手机上这个数怎么不一样"。
 *   2. 界面也是手搓的，于是连卡片结构都对不上（产品三环卡没有标题，
 *      手搓版加了「三环 / 热量 / 运动 / 步数」；产品今日训练是「开始训练」虚线按钮，
 *      手搓版写成「今天还没有训练记录」）。像素差 25%。
 *   3. 产品的口径以后一改，本地就静默落后，且没有任何机制会报错。
 *
 * 所以这里把**组合这一步也放到服务端**，并且调的是产品页面用的**同一个函数**：
 *
 *   const data  = await getDashboardData();      // 与 page.tsx L55 同一行
 *   const view  = await buildTodayView(data);    // 与 page.tsx L68 同一行
 *   const load  = await getMuscleLoad(7);        // 与 page.tsx L71 同一行
 *
 * 客户端拿到 `{ view, data, muscleLoad }` 后**只负责渲染**，页面代码是产品
 * `app/(app)/page.tsx` 的 JSX 逐行照抄（见 `apps/android-app/src/pages/today.tsx`）。
 * 这样"数字"和"长相"两边都只有一个来源。
 *
 * ## 为什么不复用现有的一堆细接口
 *
 * 逐个接口取再在客户端拼，等于把 `buildTodayView()` 的调用顺序和入参形状
 * 又抄一遍 —— 那就是上面第 1 条问题的另一种写法。整页组合结果只多传几 KB。
 *
 * `data` 一起返回是因为页面上有两处直接读它（`dataSource === 'demo'` 的「演示数据」
 * 角标）。其余字段一律从 `view` 取，避免出现两份同名字段。
 */

import { guarded, ok } from '@/lib/api';
import { getDashboardData, getMuscleLoad } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const data = await getDashboardData();
    const [view, muscleLoad] = await Promise.all([buildTodayView(data), getMuscleLoad(7)]);

    return ok({
      view,
      muscleLoad,
      dataSource: data.dataSource,
    });
  });
}