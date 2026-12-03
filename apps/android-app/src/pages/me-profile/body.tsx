/**
 * 身体（本地 App）—— **产品 `app/(app)/body/page.tsx` 的 JSX 逐行照抄**，只换数据来源。
 *
 * ## 为什么从"手搓界面"改成"照抄 JSX"
 *
 * 2026-11-02 用户要求「每一个界面、每一个组件、每一个效果百分百像素级复刻」，
 * 判据是 `_tools/pixdiff2.mjs` 的像素差。手搓版即使数值对得上，卡片结构 /
 * `Reveal` 入场 / 「记录」按钮位置任何一处不同都会立刻变成几个百分点。
 *
 * 所以 `return (...)` 之后与产品页**逐字一致**（连注释都保留），顶部只允许三类差异：
 *   ① 页面的 server block（四条查询 + 曲线/摘要/回归）→ `useApi('/api/mobile/me-profile/body')`；
 *   ② 加载 / 错误态（产品由服务端直出，这里必须自己给）；
 *   ③ 注释。
 *
 * 服务端那段在 `apps/web/src/app/api/mobile/me-profile/body/route.ts` 里是**逐行搬运**，
 * 返回的字段名与本文件下面用到的变量名逐个对齐（latestWeight / weightDelta / deficit…），
 * 因此这里不存在任何"第二套算式"。
 *
 * ## 写完自动刷新
 *
 * `<BodyLogForm>` 保存成功后调 `router.refresh()`（Next 里是重跑服务端组件）。
 * 本地把 refresh 翻译成 `useRefreshSignal()`，放进 `useApi` 的 deps → 自动重拉。
 * 没有这一步，用户记完体重会以为没存上（数字不变）。
 */

import Link from 'next/link';
import { Card, CardHeader, InlineNote, Reveal, cn } from '@ash/ui';
import {
  CompositionCard,
  WeightTrendCard,
  type GirthSeries,
  type SeriesPoint,
} from '@/features/body/body-charts';
import { DeficitScatter, type DeficitPoint } from '@/features/body/deficit-chart';
import { BodyLogForm } from '@/features/body/body-log-form';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

/** 摘要卡差值基准天数 —— 与产品页 `DELTA_DAYS` 一致（只用于文案「N 天」） */
const DELTA_DAYS = 7;

/** 一个摘要数字：值 + 单位；给了 delta 才显示「与 N 天前差值」（降 = intake，升 = burn） */
function Metric({
  label,
  value,
  unit,
  digits = 1,
  delta,
}: {
  label: string;
  value: number | null;
  unit?: string;
  digits?: number;
  delta?: number | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-100 font-medium text-ink-2">{label}</span>
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="tnum text-num font-semibold leading-none tracking-tight text-ink">
          {value == null ? '--' : value.toFixed(digits)}
        </span>
        {unit ? <span className="text-100 text-ink-3">{unit}</span> : null}
      </span>
      {delta === undefined ? null : (
        <span
          className={cn(
            'tnum text-100 font-medium',
            delta == null ? 'text-ink-3' : delta > 0 ? 'text-burn' : delta < 0 ? 'text-intake' : 'text-ink-3',
          )}
        >
          {delta == null ? (
            '—'
          ) : (
            <>
              <span className="font-normal text-ink-3">{DELTA_DAYS} 天 </span>
              {delta > 0 ? '+' : delta < 0 ? '−' : ''}
              {Math.abs(delta).toFixed(digits)}
            </>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * `/api/mobile/me-profile/body` 的返回形状。
 *
 * ⚠️ 按配方 §2.3 **不 import web 侧类型**，本地写一遍。
 * （`@/features/**` 的类型可以 import —— 那些模块本来就在 App 的打包图里；
 * 禁的是 `@/lib/views/**`、`@/lib/data` 这类 web 服务端模块的类型。）
 */
interface BodyPayload {
  dataSource: 'database' | 'demo';
  profile: { targetWeightKg: number | null };
  weightSeries: SeriesPoint[];
  bodyFatSeries: SeriesPoint[];
  girthSeries: GirthSeries[];
  latestWeight: SeriesPoint | null;
  latestFat: SeriesPoint | null;
  latestWaist: SeriesPoint | null;
  weightDelta: number | null;
  fatDelta: number | null;
  waistDelta: number | null;
  bmi: number | null;
  bmiDelta: number | null;
  deficit: {
    avgDeficitKcal: number;
    actualWeeklyChangeKg: number;
    theoreticalWeeklyChangeKg: number;
    sampleDays: number;
    enoughData: boolean;
    r2: number;
    deviationPct: number | null;
    /** 回归拟合线：正好两个端点（与 `DeficitScatter` 的 prop 类型一致） */
    fitLine: [{ x: number; y: number }, { x: number; y: number }] | null;
  };
  deficitPoints: DeficitPoint[];
}

export function BodyPage() {
  /* 表单保存 → router.refresh() → 信号 +1 → 重新取数 */
  const refreshSignal = useRefreshSignal();
  const { data, loading, error, reload } = useApi<BodyPayload>(
    () => apiGet<BodyPayload>('/api/mobile/me-profile/body'),
    [refreshSignal],
  );

  if (loading || error || !data) {
    return <PageState loading={loading} error={error} reload={reload} what="身体数据" />;
  }

  /* ↓↓↓ 以下与产品 `app/(app)/body/page.tsx` 第 245 行起的 JSX 逐字一致 ↓↓↓ */

  const {
    profile,
    weightSeries,
    bodyFatSeries,
    girthSeries,
    latestWeight,
    latestFat,
    latestWaist,
    weightDelta,
    fatDelta,
    waistDelta,
    bmi,
    bmiDelta,
    deficit,
    deficitPoints,
  } = data;

  return (
    <Reveal className="space-y-3 lg:space-y-4">
      {/* 1. 头部行：页面标题由顶栏负责，这里只放次要入口。
          ⚠️ 链接要给 min-h-[24px]：纯文字只有 26×21，达不到 WCAG 2.5.8 AA 的 24×24。 */}
      <div className="flex items-center justify-end">
        <Link
          href="/body/profile"
          className="inline-flex min-h-[24px] items-center text-100 font-medium text-accent"
        >
          档案
        </Link>
      </div>

      {/* 2. 摘要卡
          2026-10-31 重构：原来**四个数字全是 `text-num`（28px）平铺**，评审第 2 条实测
          「`69.7 / 17.3 / 22.8 / 74.7` 同字号同级，**看不出哪个是主角**」。
          这页的主角只有一个 —— **体重**（其它三项都是派生指标），所以：
            · 体重升到 `text-hero`（44px 起），独占一行；
            · 体脂率 / BMI / 腰围降为次级，三列一行，加一条细分隔线。
          没有砍任何信息，只是把"谁最重要"画出来了。 */}
      <Card>
        <div className="flex items-baseline gap-2">
          <span className="text-100 font-medium text-ink-2">体重</span>
          {weightDelta === undefined ? null : (
            <span
              className={cn(
                'tnum text-100 font-medium',
                weightDelta == null || weightDelta === 0
                  ? 'text-ink-3'
                  : weightDelta > 0
                    ? 'text-burn'
                    : 'text-intake',
              )}
            >
              {weightDelta == null || weightDelta === 0
                ? '—'
                : `${weightDelta > 0 ? '+' : ''}${weightDelta.toFixed(1)}`}
            </span>
          )}
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="tnum text-hero font-semibold leading-none tracking-tight text-ink">
            {latestWeight?.value == null ? '--' : latestWeight.value.toFixed(1)}
          </span>
          <span className="text-200 font-medium text-ink-3">kg</span>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-x-3 border-t border-line-soft pt-3">
          <Metric label="体脂率" value={latestFat?.value ?? null} unit="%" delta={fatDelta} />
          <Metric label="BMI" value={bmi} digits={1} delta={bmiDelta} />
          <Metric label="腰围" value={latestWaist?.value ?? null} unit="cm" delta={waistDelta} />
        </div>
      </Card>

      {/* 3. 记录（行内展开）—— 紧贴摘要卡：先看数字，再改数字 */}
      <BodyLogForm defaultWeightKg={latestWeight?.value ?? null} />

      {/* 4. 体重（E36 目标带：目标体重来自档案 Profile.targetWeightKg，没填就不画） */}
      <WeightTrendCard series={weightSeries} targetWeightKg={profile.targetWeightKg} />

      {/* 5. 体脂 / 围度 */}
      <CompositionCard bodyFat={bodyFatSeries} girths={girthSeries} />

      {/* 6. 热量缺口 vs 体重 */}
      <Card>
        <CardHeader title="热量缺口" />
        <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
          <Metric label="日均缺口" value={deficit.avgDeficitKcal} unit="千卡" digits={0} />
          <Metric label="实际周变化" value={deficit.actualWeeklyChangeKg} unit="kg" digits={2} />
          <Metric label="理论周变化" value={deficit.theoreticalWeeklyChangeKg} unit="kg" digits={2} />
          <Metric label="样本" value={deficit.sampleDays} unit="天" digits={0} />
        </div>
        {deficit.enoughData ? null : (
          <InlineNote className="mt-3" tone="warning">
            至少需要 7 天「有体重 + 有饮食记录」
          </InlineNote>
        )}
        <div className="mt-3">
          <DeficitScatter points={deficitPoints} fitLine={deficit.fitLine} />
        </div>
        {deficit.enoughData ? (
          <p className="mt-2 text-nano text-ink-3">
            R² {deficit.r2.toFixed(2)}
            {deficit.deviationPct != null ? ` · 偏差 ${deficit.deviationPct}%` : ''}
          </p>
        ) : null}
      </Card>
    </Reveal>
  );
}