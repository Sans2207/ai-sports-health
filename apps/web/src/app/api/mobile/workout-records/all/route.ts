/**
 * GET /api/mobile/workout-records/all —— 「全部记录」页（`/workouts/all`）的数据源
 *
 * ## 为什么需要它
 *
 * 产品页 `app/(app)/workouts/all/page.tsx` 是服务端组件：页面里直接
 * `await getWorkoutHistory()` + `await getPersonalRecords()` 查库，浏览器只收到 HTML。
 * 这种东西**打不进 APK**（手机里没有 Node、没有 Postgres），所以本地 App
 * （`apps/android-app`）只能「界面在本地、数据走接口」。
 *
 * ## 口径：调用产品页用的**同一个函数**，一行公式都不重写
 *
 *   全量记录 → `getWorkoutHistory()`（`getWorkoutList(5000)`，新 → 旧，带 total）
 *   个人纪录 → `getPersonalRecords()`
 *
 * 这两个函数就是产品页 line 28 那两个，同一个数据源、同一套排序与聚合。
 * 一旦在这里另写一份查询（比如只取最近 200 条、或者自己按 sportType 过滤），
 * 手机上看到的「累计 / 个人纪录」就会和电脑上不一致 —— 那是本项目最严重的 bug。
 *
 * `today` 也在服务端算（`toIsoDate(new Date())`，与产品页同一行）：
 * 「周 / 月 / 年 / 总」的分桶基准日必须与网页一致，不能拿手机本地时间自己算，
 * 否则跨时区或跨零点时两台设备的「本周」会差一天。
 *
 * ## 客户端怎么用
 *
 * `apps/android-app/src/pages/workout-records/all.tsx`：
 *   const data = await apiGet<AllPayload>('/api/mobile/workout-records/all');
 *   <AllWorkoutsView workouts={data.workouts} today={data.today} total={data.total}
 *                    initialPeriod={...} extraSections={<PersonalRecordsCard records={data.records} />} />
 *
 * 也就是说：**渲染的还是产品里那两个客户端组件**，本地只换掉了取数方式。
 */

import { toIsoDate } from '@ash/core/format/index';
import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource, getPersonalRecords, getWorkoutHistory } from '@/lib/data';

export const runtime = 'nodejs';
/* 每次按当前用户、当前时刻现算：不允许任何缓存或构建期预渲染 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /*
     * 鉴权：与 `/api/mobile/nutrition` 保持同一套写法。
     * 免登录模式（本机 `.env` 的 REQUIRE_LOGIN=false + ASH_ALLOW_ANON_FALLBACK=1）下
     * `requireUser()` 会回退到 DEFAULT_USER_EMAIL 钉住的账号，不会 401；
     * 演示模式没有用户概念，跳过鉴权（与产品页不查库的行为一致）。
     */
    if (currentDataSource() !== 'demo') {
      const auth = await requireUser();
      if (!auth.ok) return auth.response;
    }

    const [{ items, total }, records] = await Promise.all([getWorkoutHistory(), getPersonalRecords()]);

    return ok({
      today: toIsoDate(new Date()),
      dataSource: currentDataSource(),
      /** 全量记录（新 → 旧），直接喂给 AllWorkoutsView */
      workouts: items,
      /** 全量条数（列表底部「共 N 条」用它，而不是当前页长度） */
      total,
      /** 个人纪录，直接喂给 PersonalRecordsCard */
      records,
    });
  });
}