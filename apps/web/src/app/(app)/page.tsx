/**
 * 今日 / 首页（2026-10-29 前端改版重写 · v2）
 *
 * ── 判据（用户要求）────────────────────────────────────────────────
 * 「今日界面只显示少部分核心信息，而且这些信息在另外三个界面都是有的。」
 * 首页从 9 个信息块砍到 **5 个**，只回答"今天怎么样"：
 *
 *   1 今日结余（唯一深色卡）  结余千卡 + 摄入/消耗/目标 + 完成度条 + 3 个动作
 *   2 三环                    热量 / 运动 / 步数 + 每组「现在 / 目标」
 *   3 今日训练                最多 2 条 + 全部 → 运动
 *   4 今日饮食                摄入千卡 + 宏量三项 → 饮食
 *   5 体重                    当前 + 7 天变化 + 目标进度 → 身体
 *
 * **被移走的块**（对应域里都有完整版本，不再占首屏）：
 *   一键测试手环卡、设备数据卡、手环心率/睡眠卡、肌肉热力图、点菜卡、冰箱临期卡，
 *   以及被 `SHOW_QUICK_ACTIONS=false` 隐藏的快捷入口行（本版已删掉这段死代码）。
 *
 * ── 布局 ───────────────────────────────────────────────────────────
 * 移动端：单列 5 块，动作在深色卡内底部（拇指区），一屏能看到"结余 + 三环"。
 * 桌面端：主卡占 2/3、三环卡占 1/3 并排；下面三张窄卡等分一排。
 * 这样 1180px 版心上不会出现"一张卡横贯全屏但内容只有一行"的松散感。
 *
 * ── 口径（沿用，不要改）────────────────────────────────────────────
 * 首页用**基础代谢口径**：今日可摄入 = BMR + 今日运动消耗，结余 = 可摄入 − 今日已吃。
 * 「今日已吃 = 饮食日记汇总 + 手动补录（当前恒 0）」；
 * 「运动消耗 = 当天明细汇总，没有明细才用手填值」。
 * 饮食页用 TDEE 口径 —— 两处并存是历史决定，本次不动（见总纲 §8「禁止动 lib/」）。
 */

import Link from 'next/link';
import { ChevronRight, Dumbbell, Plus, Sparkles, UtensilsCrossed } from 'lucide-react';
import { MEDICAL_DISCLAIMER, calcMoveGoals, getSportLabel } from '@ash/core/domain/index';
import { calcDailyBudget, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import { formatDuration } from '@ash/core/format/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { Card, CardHeader, NarrativeCard, Reveal, cn } from '@ash/ui';
import { getDashboardData, getMuscleLoad } from '@/lib/data';
import { formatKcal } from '@/lib/utils';
import { buildTodayView } from '@/lib/views/today';
import { ActivityRings, CountUp, type ActivityRingSpec } from '@/features/dashboard/activity-rings';
import { QuickLogButton } from '@/features/foods/quick-log-sheet';
import { MuscleMapCardLazy } from '@/features/workouts/muscle-map-lazy';

/**
 * 深色叙事卡上的动作胶囊样式（记一餐 / 记运动 / 问 AI 共用）。
 * 记一餐是按钮（打开弹层），另外两个是链接 —— 视觉必须一致，所以样式抽成常量。
 *
 * 2026-10-30：加了 `lg-lens-surface` = 真折射镜头（学 Inspira UI 的 liquid-glass）。
 * 这三颗胶囊压在全站唯一天然有对比度的底（深色渐变卡）上，是折射真正看得见的位置。
 */
const DARK_ACTION =
  'lg-lens-surface flex min-h-tap w-full items-center justify-center gap-1.5 rounded-md border border-white/10 bg-white/[0.07] px-2 text-100 font-medium text-white/85 transition-colors hover:bg-white/[0.12] hover:text-white';

export default async function TodayPage() {
  const data = await getDashboardData();
  const { profile, daily, nutrition, manual, workouts, weightSeries, dataSource } = data;

  /* ── 今日视图：四组数（结余 / 三环 / 宏量 / 体重）只有一个计算入口 ─────
   *
   * 2026-10-30 用户要求：「今日界面里面的各个模块和内容，在运动和饮食界面都要有，
   * 这两个才是最主要的，今日界面只是从里面拿了几个模块过来」。
   * 于是「今日结余 / 三环 / 宏量 / 体重」四组数全部收敛到 `buildTodayView()`，
   * 三个页面拿的是同一个对象里的同一批字段，页面只决定"显示哪几块"：
   *   /           摘录 5 块（结余 + 三环 + 今日训练 + 今日饮食 + 体重）
   *   /workouts   三环完整版（今日活动）
   *   /nutrition  结余 + 宏量 + 体重完整版
   * 口径：calcTdee → calcDailyTarget → calcDailyBudget（与饮食页、目标页同源）。 */
  const view = await buildTodayView(data);
  /* 近 7 天肌群负荷（带动作明细）→ 本周肌肉图。与 /workouts 共用同一个数据源
     和同一个卡片组件，两页看到的是同一件事。 */
  const muscleLoad = await getMuscleLoad(7);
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
              {dataSource === 'demo' ? <span className="shrink-0 text-nano text-white/35">演示数据</span> : null}
            </div>

            <div className="mt-4 h-1.5 overflow-hidden rounded-pill bg-white/10">
              <div className="h-full rounded-pill bg-white/85" style={{ width: `${pct}%` }} role="presentation" />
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
              <DarkAction href="/workouts/new" label="记运动" icon={<Dumbbell className="h-4 w-4" strokeWidth={1.7} aria-hidden />} />
              <DarkAction href="/ai" label="问 AI" icon={<Sparkles className="h-4 w-4" strokeWidth={1.7} aria-hidden />} />
            </div>
          </NarrativeCard>

          <Card className="flex flex-col justify-center p-4 lg:p-5">
            <div className="flex items-center gap-4 lg:flex-col lg:gap-4">
              <ActivityRings rings={rings} size={120} stroke={9} gap={4} />
              <div className="min-w-0 flex-1 space-y-2 lg:w-full lg:flex-none">
                {ringStats.map((r) => (
                  <div key={r.label} className="flex items-center justify-between gap-3 text-100">
                    <span className="flex items-center gap-1.5 text-ink-2">
                      <span aria-hidden className="h-2 w-2 rounded-pill" style={{ background: r.color }} />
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

      {/* ── 3 今日训练 · 4 今日饮食 · 5 体重（桌面三等分）──────────
          2026-10-31：整组包一层 `Reveal delay={240}`（方案 §5.2 第 3 条）。
          之前这一排**完全没有入场动效**，而它上面那一块有 —— 同一屏里
          "有的块会浮现、有的块直接就位"，读起来像半成品。
         这里用**整组**揭示而不是每张卡 240ms 梯度，有两条具体理由：
            ① 移动端这三张都在折叠线以下，梯度只在桌面端看得见；
            ② 桌面端它们与主卡**并排**，错峰会让第一行看起来右边比左边慢半拍。
          主卡（含 LCP 数字）**不加延迟** —— 延迟 LCP 元素是最亏的一笔买卖。 */}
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
                  <Link href={`/workouts/${String(w.id)}`} className="flex min-h-11 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-200 text-ink">{getSportLabel(w.sportType)}</span>
                    <span className="shrink-0 text-100 tnum text-ink-2">
                      {formatDuration(w.durationS ?? 0)} · {w.calories ?? 0} 千卡
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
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
                style={{ background: m.color, width: `${(Math.max(0, m.cur) / macroTotalCur) * 100}%` }}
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
              <span className={cn('ml-1 text-100 tnum font-medium', weightDelta <= 0 ? 'text-intake' : 'text-burn')}>
                {weightDelta > 0 ? '+' : ''}
                {weightDelta.toFixed(1)} kg / 7 天
              </span>
            ) : null}
          </div>

          {weightProgress != null ? (
            <>
              <div className="mt-3 h-1.5 overflow-hidden rounded-pill bg-card-2">
                <div className="h-full rounded-pill bg-ink" style={{ width: `${Math.round(weightProgress * 100)}%` }} />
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

      {/* ── 6 本周肌肉图 ──────────────────────────────────────────────
          今日页放它是因为"今天该不该再练"取决于这周练到哪儿了：
          上面三张卡说的是"今天吃了/练了/多重"，这张说的是"这周的负荷落在哪"。 */}
      <Reveal>
        <MuscleMapCardLazy loads={muscleLoad} moreHref="/workouts" />
      </Reveal>

      {/* 页脚：法律必需（一行，不用 InlineNote） */}
      <p className="px-1 pb-2 text-nano leading-relaxed text-ink-3">{MEDICAL_DISCLAIMER}</p>
    </div>
  );
}

/** 深色卡里的动作胶囊（链接版） */
function DarkAction({ href, label, icon }: { href: string; label: string; icon: React.ReactNode }) {
  return (
    <Link href={href} className={DARK_ACTION}>
      {icon}
      {label}
    </Link>
  );
}
