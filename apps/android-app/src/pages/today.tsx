/**
 * 今日页（本地 App）—— **产品 `app/(app)/page.tsx` 的 JSX 逐行照抄**，只换数据来源。
 *
 * ## 为什么从"手抄算法 + 手搓界面"改成"照抄 JSX + 服务端组合数据"
 *
 * 2026-11-02：用户要求「每一个界面、每一个组件、每一个效果百分百像素级复刻」。
 * 一量才发现本页与产品站像素差 **25.77%**，原因不是数据错，而是：
 *
 *   · 三环卡产品**没有标题**（只有圆环 + 三行数值），手搓版自己加了
 *     「三环 / 热量 / 运动 / 步数」两行 —— 整张卡高度、所有元素位置全错；
 *   · 今日训练卡：产品是 `CardHeader(title="今日训练", action=全部)` + 虚线
 *     「+ 开始训练」按钮，手搓版写成一行「今天还没有训练记录」；
 *   · 产品每块都包 `Reveal`（滚动浮现），手搓版没有；
 *   · 产品页脚有 `MEDICAL_DISCLAIMER` 免责声明，手搓版漏了；
 *   · 产品用 `CountUp`（数字滚动）与 `ActivityRings`（环形进度），
 *     手搓版用的是另一套实现，圆环直径/线宽/间隔都不同。
 *
 * 结论：界面**不能手搓**，必须照抄。数据也不再在客户端重算 ——
 * `/api/mobile/today-view` 里调的是产品同一批函数（`getDashboardData()` /
 * `buildTodayView()` / `getMuscleLoad()`），一次返回整页要的所有东西。
 *
 * ## 维护约定（很重要）
 *
 * 本文件里 `return (...)` 之后的部分应当与 `apps/web/src/app/(app)/page.tsx`
 * **逐字一致**。产品那边改了 JSX，这里要跟着改；改到不一致时
 * `node _tools/pixdiff2.mjs today` 会立刻把差异率涨上去 —— 这就是护栏。
 *
 * 顶部只允许出现三类差异：
 *   ① `await getDashboardData()` 等 → `useApi(...)`；
 *   ② 加载/错误态（产品由 Next 的 Suspense 承担，这里必须自己给）；
 *   ③ 注释。
 */

import Link from 'next/link';
import { ChevronRight, Dumbbell, Plus, Sparkles, UtensilsCrossed } from 'lucide-react';
import { MEDICAL_DISCLAIMER, getSportLabel } from '@ash/core/domain/index';
import { formatDuration } from '@ash/core/format/index';
import { Card, CardHeader, NarrativeCard, Reveal, cn } from '@ash/ui';
import { formatKcal } from '@/lib/utils';
import { ActivityRings, CountUp } from '@/features/dashboard/activity-rings';
import { QuickLogButton } from '@/features/foods/quick-log-sheet';
import { MuscleMapCardLazy } from '@/features/workouts/muscle-map-lazy';
import { apiGet } from '../lib/api';
import { useApi } from '../lib/use-api';

/**
 * `TodayView` 的形状（对应 `apps/web/src/lib/views/today.ts`）。
 *
 * ⚠️ 这里**故意自己写一遍，不从 `@/lib/views/today` import type**：
 * 一旦 import 了 web 侧的类型，tsc 就会把整个 `apps/web/src` 拉进 App 的
 * 类型检查程序里去，用 App 的 tsconfig 去检查 web 的文件 —— 立刻冒出
 * `@ash/ai` 缺导出、`session.ts` 参数个数不对等**与 App 无关**的报错，
 * 把真正的错误淹掉。只拷需要的字段，代价小得多。
 */
interface TodayView {
  intakeKcal: number;
  availableKcal: number;
  remainingKcal: number;
  overBudget: boolean;
  pct: number;
  macroRows: Array<{ label: string; cur: number; goal: number; color: string }>;
  rings: Array<{ label: string; value: number; from: string; to: string }>;
  ringStats: Array<{ label: string; cur: number; goal: number; unit: string; color: string }>;
  todayWorkouts: Array<{
    id: number | string;
    sportType: string;
    durationS?: number | null;
    calories?: number | null;
  }>;
  weight: {
    latest: number | null;
    delta: number | null;
    start: number | null;
    target: number | null;
    progress: number | null;
  };
}

/** `getMuscleLoad()` 的返回形状（与 `lib/data/index.ts` L196 一致） */
type MuscleLoad = Array<{
  muscle: string;
  volumeKg: number;
  exercises?: Array<{ name: string; volumeKg: number; sets: number; primary: boolean }>;
  exerciseCount?: number;
}>;

interface Payload {
  view: TodayView;
  muscleLoad: MuscleLoad;
  dataSource: 'database' | 'demo';
}

/**
 * 深色叙事卡上的动作胶囊样式（记一餐 / 记运动 / 问 AI 共用）。
 * 与产品 `page.tsx` L51 的常量**完全相同**（含 `lg-lens-surface` 折射镜头）。
 */
const DARK_ACTION =
  'lg-lens-surface flex min-h-tap w-full items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.07] px-2 text-100 font-medium text-white/85 transition-colors hover:bg-white/[0.12] hover:text-white';

export function TodayPage() {
  const { data, loading, error } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/today-view'),
    [],
  );

  /*
   * 产品这里是服务端组件，数据在流式输出时才到，所以它**没有**加载态。
   * 本地必须自己给一个：不给的话整页空白更难看。
   * 只渲染极简骨架（不改布局尺寸），数据一到就换成真内容。
   */
  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-[188px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[120px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[96px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">今日数据没取到</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const { view, muscleLoad } = data as Payload;

  /* ── 以下到 return 之前，与产品 page.tsx L72-91 逐行一致 ────────────── */
  const {
    intakeKcal,
    availableKcal,
    remainingKcal,
    overBudget,
    macroRows,
    rings,
    ringStats,
    todayWorkouts,
    pct,
    weight,
  } = view;

  const remaining = remainingKcal;
  const macroTotalCur = macroRows.reduce((s, m) => s + Math.max(0, m.cur), 0) || 1;
  const latestWeight = weight.latest != null ? { value: weight.latest } : null;
  const weightDelta = weight.delta;
  const startWeight = weight.start;
  const targetWeight = weight.target;
  const weightProgress = weight.progress;

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ── 1 主卡 + 2 三环（桌面并排 2:1）───────────────────────── */}
      <Reveal>
        <div className="grid items-stretch gap-3 lg:grid-cols-3 lg:gap-4">
          <NarrativeCard glow="rich" className="p-5 lg:col-span-2 lg:p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-100 font-medium text-white/60">
                  {overBudget ? '今日已超出' : '今日结余'}
                </p>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className={cn('display-num', overBudget ? 'text-[#ff9aa8]' : 'text-white')}>
                    {/* group：四位数起加千分位。滚动终帧与下面「已吃 / 目标」用同一条正则
                        （见 lib/utils.ts groupDigits），所以滚完不会出现 2,032 → 2032 的跳变。 */}
                    <CountUp value={Math.abs(remaining)} duration={900} group />
                  </span>
                  <span className="text-200 font-medium text-white/50">千卡</span>
                </div>
              </div>
              {data?.dataSource === 'demo' ? (
                <span className="shrink-0 text-nano text-white/35">演示数据</span>
              ) : null}
            </div>

            <div className="mt-4 h-1.5 overflow-hidden rounded-pill bg-white/10">
              <div
                className="h-full rounded-pill bg-white/85"
                style={{ width: `${pct}%` }}
                role="presentation"
              />
            </div>

            <div className="mt-3 grid grid-cols-3 text-100 tnum">
              <span className="text-white/45">
                已吃 <b className="font-semibold text-white/85">{formatKcal(intakeKcal)}</b>
              </span>
              <span className="text-center text-white/45">
                完成 <b className="font-semibold text-white/85">{pct}%</b>
              </span>
              <span className="text-right text-white/45">
                目标 <b className="font-semibold text-white/85">{formatKcal(availableKcal)}</b>
              </span>
            </div>

            {/* 动作条：放在深卡底部 = 拇指最容易够到的位置。
                「记一餐」是真按钮（打开弹层写 meal_logs），不再是 `?sheet=log` 死链。 */}
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/10 pt-4">
              <QuickLogButton className={DARK_ACTION}>
                <UtensilsCrossed className="h-4 w-4" strokeWidth={1.7} aria-hidden />
                记一餐
              </QuickLogButton>
              <DarkAction
                href="/workouts/new"
                label="记运动"
                icon={<Dumbbell className="h-4 w-4" strokeWidth={1.7} aria-hidden />}
              />
              <DarkAction
                href="/ai"
                label="问 AI"
                icon={<Sparkles className="h-4 w-4" strokeWidth={1.7} aria-hidden />}
              />
            </div>
          </NarrativeCard>

          <Card className="flex flex-col justify-center p-4 lg:p-5">
            <div className="flex items-center gap-4 lg:flex-col lg:gap-4">
              <ActivityRings rings={rings} size={120} stroke={9} gap={4} />
              <div className="min-w-0 flex-1 space-y-2 lg:w-full lg:flex-none">
                {ringStats.map((r) => (
                  <div key={r.label} className="flex items-center justify-between gap-3 text-100">
                    <span className="flex items-center gap-1.5 text-ink-2">
                      <span
                        aria-hidden
                        className="h-2 w-2 rounded-pill"
                        style={{ background: r.color }}
                      />
                      {r.label}
                    </span>
                    <span className="tnum text-ink-3">
                      <b className="font-semibold text-ink">{r.cur.toLocaleString('zh-CN')}</b> /{' '}
                      {r.goal.toLocaleString('zh-CN')} {r.unit}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </div>
      </Reveal>

      {/* ── 3 今日训练 · 4 今日饮食 · 5 体重（桌面三等分）────────── */}
      <Reveal delay={240}>
        <div className="grid gap-3 lg:grid-cols-3 lg:gap-4">
          <Card className="p-4 lg:p-5">
            <CardHeader
              title="今日训练"
              action={
                <Link href="/workouts" className="text-100 font-medium text-accent">
                  全部
                </Link>
              }
            />
            {todayWorkouts.length === 0 ? (
              <Link
                href="/workouts/new"
                className="flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-line-soft text-100 text-ink-3 transition-colors hover:text-ink"
              >
                <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
                开始训练
              </Link>
            ) : (
              <ul className="divide-y divide-line-soft">
                {todayWorkouts.slice(0, 2).map((w) => (
                  <li key={String(w.id)}>
                    <Link
                      href={`/workouts/${String(w.id)}`}
                      className="flex min-h-11 items-center gap-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-200 text-ink">
                        {getSportLabel(w.sportType)}
                      </span>
                      <span className="shrink-0 text-100 tnum text-ink-2">
                        {formatDuration(w.durationS ?? 0)} · {w.calories ?? 0} 千卡
                      </span>
                      <ChevronRight
                        className="h-4 w-4 shrink-0 text-ink-3"
                        strokeWidth={1.8}
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4 lg:p-5">
            <CardHeader
              title="今日饮食"
              action={
                <Link href="/nutrition" className="text-100 font-medium text-accent">
                  详情
                </Link>
              }
            />
            <div className="flex items-baseline gap-1.5">
              <span className="text-400 tnum font-semibold text-ink">{formatKcal(intakeKcal)}</span>
              <span className="text-100 text-ink-3">/ {formatKcal(availableKcal)} 千卡</span>
            </div>

            <div className="mt-3 flex h-1.5 overflow-hidden rounded-pill bg-card-2">
              {macroRows.map((m) => (
                <span
                  key={m.label}
                  aria-hidden
                  style={{
                    background: m.color,
                    width: `${(Math.max(0, m.cur) / macroTotalCur) * 100}%`,
                  }}
                />
              ))}
            </div>

            <div className="mt-2 flex items-center justify-between text-100 tnum">
              {macroRows.map((m) => (
                <span key={m.label} className="text-ink-3">
                  {m.label} <b className="font-semibold text-ink">{m.cur}</b>/{m.goal}
                </span>
              ))}
            </div>
          </Card>

          <Card className="p-4 lg:p-5">
            <CardHeader
              title="体重"
              action={
                <Link href="/body" className="text-100 font-medium text-accent">
                  曲线
                </Link>
              }
            />
            <div className="flex items-baseline gap-2">
              <span className="text-400 tnum font-semibold text-ink">{latestWeight?.value ?? '—'}</span>
              <span className="text-100 text-ink-3">kg</span>
              {weightDelta != null ? (
                <span
                  className={cn(
                    'ml-1 text-100 tnum font-medium',
                    weightDelta <= 0 ? 'text-intake' : 'text-burn',
                  )}
                >
                  {weightDelta > 0 ? '+' : ''}
                  {weightDelta.toFixed(1)} kg / 7 天
                </span>
              ) : null}
            </div>

            {weightProgress != null ? (
              <>
                <div className="mt-3 h-1.5 overflow-hidden rounded-pill bg-card-2">
                  <div
                    className="h-full rounded-pill bg-ink"
                    style={{ width: `${Math.round(weightProgress * 100)}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-100 tnum text-ink-3">
                  <span>{startWeight?.toFixed(1)}</span>
                  <span>{targetWeight?.toFixed(1)}</span>
                </div>
              </>
            ) : null}
          </Card>
        </div>
      </Reveal>

      {/* ── 6 本周肌肉图 ────────────────────────────────────────────── */}
      <Reveal>
        <MuscleMapCardLazy loads={muscleLoad} moreHref="/workouts" />
      </Reveal>

      {/* 页脚：法律必需（一行，不用 InlineNote） */}
      <p className="px-1 pb-2 text-nano leading-relaxed text-ink-3">{MEDICAL_DISCLAIMER}</p>
    </div>
  );
}

/** 深色卡里的动作胶囊（链接版） */
function DarkAction({
  href,
  label,
  icon,
}: {
  href: string;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <Link href={href} className={DARK_ACTION}>
      {icon}
      {label}
    </Link>
  );
}