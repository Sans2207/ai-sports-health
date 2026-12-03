import { CardSkeleton, Skeleton } from '@ash/ui';

/**
 * (app) 分组的路由级加载骨架（2026-10-29 新增）
 *
 * 改版前全站**没有任何 loading 边界**：点击底栏后，服务端取数期间页面是"上一页留在原地"，
 * 大屏上读作"点了没反应"（`/workouts`、`/stats` 取数要几百毫秒）。
 * 这里给一个形状接近真实页面的骨架：一张主卡 + 三张窄卡，不带文字、不带解释。
 *
 * 为什么放在 `(app)` 而不是根目录：登录/注册页有各自的居中布局，
 * 套上这个骨架会闪一下再跳走。
 */
export default function AppLoading() {
  return (
    <div className="space-y-3 lg:space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">加载中</span>
      <Skeleton className="h-40 w-full rounded-lg lg:h-44" />
      <div className="grid gap-3 lg:grid-cols-3 lg:gap-4">
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </div>
    </div>
  );
}