/**
 * 饮食历史（本地 App）—— **产品 `app/(app)/nutrition/diary/page.tsx` 的 JSX 逐行照抄**。
 *
 * 配方见 `_tools/PIXEL-RECIPE.md`。旧版本在组件外面多套了一条「刷新失败」横幅、
 * 还自己写了个「热量目标 ›」链接，产品页并没有这两样 —— 已全部删掉，改回产品的
 * 头部行（左「历史」、右「目标」）。
 *
 * ## 数据从哪来
 *
 * `GET /api/mobile/nutrition-log/diary`（本项目已存在的聚合接口）里调的是产品页同一批函数：
 * `getDashboardData()` + `getNutritionPageData()` → `calcTdee` / `calcDailyTarget`（`@ash/core`），
 * 返回的四个字段与产品页传给 `<NutritionDiary>` 的 props 一一对应：
 *   `today` / `demoMeals`（`page.meals` 的 `DiaryRow` 映射）/ `targetKcal` / `dataSource`。
 *
 * 日期切换、当日汇总、按餐次分组、空态、加载态、错误重试、`/api/meal-logs` 的取数
 * 全在产品组件 `NutritionDiary` 里（相对路径由 App 级 `lib/install-fetch-base.ts` 补前缀），
 * 本页不写任何业务逻辑。
 *
 * ## 维护约定
 *
 * `return (` 之后应当与产品页 L46-65 **逐字一致**；改到不一致时
 * `node _tools/pixdiff2.mjs nutrition-diary` 会立刻涨差异率。这是护栏，不是建议。
 */

import Link from 'next/link';
import { NutritionDiary, type DiaryRow } from '@/features/foods/nutrition-diary';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { apiGet } from '../../lib/api';

/* ------------------------------------------------------------------ */
/* 接口契约（与 apps/web/src/app/api/mobile/nutrition-log/diary/route.ts 一一对应） */
/* ------------------------------------------------------------------ */

interface DiaryPayload {
  /** 今天（服务端时区），组件用它当日期上限 */
  today: string;
  dataSource: 'demo' | 'database';
  /** 每日目标（TDEE 口径），与网页 diary 页同一个数 */
  targetKcal: number;
  /** 页面里 `demoMeals`：字段即 `DiaryRow` */
  demoMeals: DiaryRow[];
}

const ENDPOINT = '/api/mobile/nutrition-log/diary';

async function loadDiary(): Promise<DiaryPayload> {
  const payload = await apiGet<DiaryPayload>(ENDPOINT);
  /* 形状不对就当失败：宁可显示"重试"，也不要拿半截数据渲染出 0 千卡的破版 */
  if (!payload || typeof payload.today !== 'string' || !Array.isArray(payload.demoMeals)) {
    throw new Error('服务端返回的数据不完整（缺 today / demoMeals）');
  }
  return payload;
}

export function DiaryPage() {
  /* 产品组件里记完一餐会 `router.refresh()`；App 里它被翻译成自增信号，
     放进 deps 就能让本页跟着重拉接口（组件自己也会重拉 `/api/meal-logs`）。 */
  const refresh = useRefreshSignal();
  const { data, loading, error } = useApi<DiaryPayload>(loadDiary, [refresh]);

  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-6 w-24 animate-pulse rounded-md bg-card-2" />
        <div className="h-[148px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[220px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">饮食历史没取到</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const { today, demoMeals, targetKcal, dataSource } = data as DiaryPayload;

  /* ── 以下与产品页 L46-65 逐字一致 ────────────────────────────────────── */
  return (
    <div className="space-y-3 lg:space-y-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-200 font-semibold tracking-title text-ink">历史</span>
        <Link
          href="/nutrition/targets"
          className="inline-flex min-h-tap items-center px-1 text-100 font-medium text-accent"
        >
          目标
        </Link>
      </div>

      <NutritionDiary
        today={today}
        demoMeals={demoMeals}
        targetKcal={targetKcal}
        dataSource={dataSource}
      />
    </div>
  );
}