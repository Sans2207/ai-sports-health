'use client';

/**
 * 运动概览（`/workouts` · 2026-11 改版 v3）
 *
 * ## 三端同源
 *
 * 这一个组件同时喂给：
 *   · `apps/web`（服务端组件查库后传 props）
 *   · `apps/android-app`（走 `/api/mobile/workouts-view` 取同一批函数的结果）
 * 所以"电脑和手机一起改"在这里是物理保证，不存在只改一端。
 *
 * ## 相比改版前，动了五处（每一处都对应一个具体病灶）
 *
 * ① **三个同心环 → 一个环 + 两条带进度的行。**
 *    库里今天只有步数在走（1,001 / 8,000），热量与运动都是 0。
 *    三个环并排时有两个是"空环"，读起来像图表坏了。
 *    现在中心放真的在推进的那个（步数），另外两个降级成带数字的行；
 *    **进度为 0 时不画空条** —— 空条不是信息，是噪声。
 *
 * ② **新增「今天该练」。**
 *    改版前这一页读完只知道"这几天练了多少"，不知道"现在该干嘛"。
 *    这块从训练计划取今天那一天的槽位，给出动作 + 组次 + 一键开始。
 *
 * ③ **「本周」从一句话 → 一周节奏条。**
 *    原来是一张卡写着「0 次」+ 一句"这周还没练"，占一卡的信息量却什么都没说。
 *    现在七天横排（有安排的紫点、今天选中），底下一行本周/上周对比。
 *
 * ④ **补回遗漏的「恢复与疲劳」。**
 *    ACWR 0.16 用刻度尺画，甜区 0.8–1.3 高亮，指针按比例落点。
 *
 * ⑤ **手环实时条**（用户 2026-11-03 要求：手环信息要实时回填到需要的地方）。
 *    心率、静息、睡眠、电量一行读完；没连接时不闪动、不假装有数据。
 *
 * 口径一律来自 `@ash/core` 与 `buildTodayView()`，本文件不算任何公式。
 */

import * as React from 'react';
import Link from 'next/link';
import { Activity, ChevronRight, Heart, Play } from 'lucide-react';
import {
  ACWR_ZONE_LABELS,
  ACWR_ZONE_TONES,
  buildLoadSeries,
  calcAcwr,
  weekStartOf,
} from '@ash/core/training/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import { Badge, Button } from '@ash/ui';
import type { WorkoutSnapshot } from '@ash/ai';
import { ActivityRings, type ActivityRingSpec } from '@/features/dashboard/activity-rings';
import type { BandLiveState } from '@/features/band/band-snapshot-data';
import { WorkoutRow } from './workout-row';

/* ------------------------------------------------------------------ */
/* Props：形状与产品页 / 接口返回完全一致                                */
/* ------------------------------------------------------------------ */

export interface WorkoutsOverviewRingStat {
  label: string;
  cur: number;
  goal: number;
  unit: string;
  color: string;
}

export interface WorkoutsOverviewViewProps {
  /** 今日三环的规格（`buildTodayView().rings`） */
  rings: ActivityRingSpec[];
  /** 今日三环的数值行（`buildTodayView().ringStats`） */
  ringStats: WorkoutsOverviewRingStat[];
  /** 体重（`buildTodayView().weight`） */
  weight: { latest: number | null; delta: number | null };
  /** 全部运动记录（页面从同一份里读本周 / ACWR / 最近记录） */
  workouts: WorkoutSnapshot[];
  /** 今天（ISO 日期） */
  today: string;
  /** 本周起始（ISO 日期） */
  weekStart: string;
  /** 近 7 天肌群负荷（已按 6 个大区归并、按组数算占比） */
  muscle: Array<{ name: string; pct: number; sets: number; volumeKg: number }>;
  /** 今天的训练计划（没有计划时为 null） */
  todayPlan: { theme: string; themeLabel: string; exercises: Array<{ name: string; sets: number; reps: number }> } | null;
  /** 本周已排训练的日子（0=周一 … 6=周日） */
  plannedDays: number[];
  /**
   * 手环快照（null = 从没连过手环）。
   *
   * 类型直接复用 `BandLiveState` 而不是在这里再手写一份：
   * 手写那一份一定会漏字段（第一次就漏了 `fromDevice` / `sourceLabel`，
   * 而 TS 只在**用到**的地方报错 —— 加字段时太容易忘记同步）。
   */
  band: BandLiveState | null;
  /** 桌面上要额外挂的东西（右栏等） */
  aside?: React.ReactNode;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'];

/** 把 ISO 日期转成「周一=0 … 周日=6」 */
function weekdayIndex(iso: string): number {
  const d = new Date(`${iso}T00:00:00`);
  return (d.getDay() + 6) % 7;
}

function isoAddDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 把分钟数写成 `7:12` */
function formatSleep(minutes: number | null): string | null {
  if (minutes == null || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* 今日环：只画真的在推进的那一个目标                                    */
/* ------------------------------------------------------------------ */

/**
 * 从三环里挑出"最该被放大"的那一个。
 *
 * 判据：progress > 0 里取进度最高的；都为 0 时退回第一环（步数），
 * 但那种情况会由 `cur > 0` 再筛一次 —— 真的什么都没有时不画弧，只报数。
 */
function pickHeroRing(stats: WorkoutsOverviewRingStat[]): WorkoutsOverviewRingStat | null {
  const withProgress = stats.filter((s) => s.goal > 0 && s.cur / s.goal > 0);
  if (withProgress.length > 0) {
    return withProgress.reduce((best, s) => (s.cur / s.goal > best.cur / best.goal ? s : best));
  }
  return stats[0] ?? null;
}

function TodayRing({
  hero,
  others,
}: {
  hero: WorkoutsOverviewRingStat | null;
  others: WorkoutsOverviewRingStat[];
}) {
  if (!hero) return null;
  const pct = hero.goal > 0 ? Math.min(hero.cur / hero.goal, 1) : 0;
  const hasArc = pct > 0;

  return (
    <div className="flex items-center gap-[var(--sp-3)]">
      <div className="relative h-[106px] w-[106px] shrink-0">
        <ActivityRings
          rings={[{ label: hero.label, value: pct, from: hero.color, to: hero.color }]}
          size={106}
          stroke={9}
        />
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <b className="tnum text-450 font-semibold leading-none tracking-tight text-white">
            {hero.cur.toLocaleString('zh-CN')}
          </b>
          <em className="mt-1 not-italic text-nano font-semibold tracking-wide text-white/40">
            {hero.goal.toLocaleString('zh-CN')} {hero.unit}
          </em>
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {others.map((stat, index) => {
          const ratio = stat.goal > 0 ? Math.min(stat.cur / stat.goal, 1) : 0;
          return (
            <div
              key={stat.label}
              className={
                index > 0
                  ? 'grid gap-1.5 border-t border-white/10 py-2.5'
                  : 'grid gap-1.5 py-2.5'
              }
            >
              <div className="flex items-baseline justify-between gap-2 text-75">
                <span className="flex items-center gap-1.5 font-semibold text-white/60">
                  <span aria-hidden className="h-1 w-1 rounded-pill" style={{ background: stat.color }} />
                  {stat.label}
                </span>
                <span className="tnum whitespace-nowrap text-white/45">
                  <b className="text-200 font-semibold tracking-tight text-white">
                    {stat.cur.toLocaleString('zh-CN')}
                  </b>{' '}
                  / {stat.goal.toLocaleString('zh-CN')} {stat.unit}
                </span>
              </div>
              {/* 进度为 0 时不画空条：空条不是信息，是噪声 */}
              {ratio > 0 ? (
                <span
                  aria-hidden
                  className="block h-[3px] overflow-hidden rounded-pill bg-white/10"
                >
                  <i
                    className="block h-full rounded-pill"
                    style={{ width: `${Math.round(ratio * 100)}%`, background: stat.color }}
                  />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 主组件                                                              */
/* ------------------------------------------------------------------ */

export function WorkoutsOverviewView({
  rings,
  ringStats,
  weight,
  workouts,
  today,
  weekStart,
  muscle,
  todayPlan,
  plannedDays,
  band,
  aside,
}: WorkoutsOverviewViewProps) {
  /* ---------- 纯派生（全部走 @ash/core，不自己算公式） ---------- */

  const thisWeek = workouts.filter((w) => w.startAt.slice(0, 10) >= weekStart);
  const lastWeekStart = isoAddDays(weekStart, -7);
  const lastWeek = workouts.filter((w) => {
    const d = w.startAt.slice(0, 10);
    return d >= lastWeekStart && d < weekStart;
  });

  const sumOf = (list: WorkoutSnapshot[]) =>
    list.reduce(
      (acc, w) => ({ count: acc.count + 1, volumeKg: acc.volumeKg + w.volumeKg }),
      { count: 0, volumeKg: 0 },
    );
  const thisWeekStat = sumOf(thisWeek);
  const lastWeekStat = sumOf(lastWeek);

  const loadSeries = buildLoadSeries(workouts as WorkoutForStats[], today, 28);
  const acwr = calcAcwr(loadSeries, today);
  const zone = acwr.zone;
  const acwrTone =
    ACWR_ZONE_TONES[zone] === 'success'
      ? 'intake'
      : ACWR_ZONE_TONES[zone] === 'danger'
        ? 'danger'
        : ACWR_ZONE_TONES[zone] === 'neutral'
          ? 'neutral'
          : 'kcal';

  const recent = workouts.slice(0, 5);
  const hero = pickHeroRing(ringStats);
  const others = ringStats.filter((s) => s !== hero);
  const todayIndex = weekdayIndex(today);

  /* 环上"其他两环"如果被 hero 选走后一个都不剩，就补回全部（避免右栏空白） */
  const othersFinal = others.length > 0 ? others : ringStats.filter((s) => s !== hero).slice(0, 2);

  return (
    <div className="space-y-3 lg:space-y-4">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-4">
        <div className="min-w-0 space-y-3 lg:space-y-4">
          {/* ════════ ① 深色主卡：今日 ════════ */}
          <section className="wk-hero p-4 lg:p-5" aria-labelledby="wk-today-heading">
            <p className="wk-kicker">
              今日 ·{' '}
              {`${new Date(`${today}T00:00:00`).getMonth() + 1} 月 ${new Date(`${today}T00:00:00`).getDate()} 日 周${WEEKDAY_CN[todayIndex]}`}
            </p>
            <h2 id="wk-today-heading" className="sr-only">
              今日概览
            </h2>

            <div className="mt-1.5">
              <TodayRing hero={hero} others={othersFinal} />
            </div>

            <div className="wk-hero-line mt-2 flex items-center justify-between gap-3 pt-2.5 text-75">
              <span className="tnum text-white/55">
                体重{' '}
                {weight.latest != null ? (
                  <>
                    <b className="font-semibold text-white">{weight.latest.toFixed(1)}</b> kg
                    {weight.delta != null ? (
                      <em className="ml-1.5 not-italic font-semibold text-intake">
                        {weight.delta > 0 ? '+' : ''}
                        {weight.delta.toFixed(1)} kg / 7 天
                      </em>
                    ) : null}
                  </>
                ) : (
                  <span className="text-white/40">未记录</span>
                )}
              </span>
              <Link
                href="/body"
                className="inline-flex min-h-tap items-center gap-0.5 font-semibold text-white/80"
              >
                身体
                <ChevronRight className="h-3 w-3" strokeWidth={2.4} aria-hidden />
              </Link>
            </div>
          </section>

          {/* ════════ ② 手环实时条 ════════ */}
          <section className="wk-card px-4 py-3" aria-label="手环">
            {band && band.hr != null ? (
              <>
                <div className="flex items-center gap-2.5">
                  <span
                    className="wk-live-dot"
                    data-quiet={band.live ? 'false' : 'true'}
                    aria-hidden
                  />
                  <Heart
                    className={band.fromDevice ? 'h-4 w-4 shrink-0 text-danger' : 'h-4 w-4 shrink-0 text-ink-3'}
                    strokeWidth={2}
                    aria-hidden
                  />
                  <span className="flex items-baseline gap-1">
                    <b className="tnum text-500 font-semibold leading-none tracking-tight text-ink">
                      {band.hr}
                    </b>
                    <em className="not-italic text-nano font-semibold text-ink-3">次/分</em>
                  </span>
                  <span className="ml-auto text-right text-nano leading-snug text-ink-3">
                    <b className="block text-75 font-semibold text-ink-2">
                      {band.live
                        ? `手环 · ${band.sourceLabel ?? '实时'}`
                        : band.fromDevice
                          ? `手环 · ${band.sourceLabel ?? '最近'}`
                          : '静息心率'}
                    </b>
                    {band.fromDevice ? band.syncedLabel : '今日日汇总'}
                  </span>
                </div>
                <p className="mt-2 border-t border-line-soft pt-2 text-75 font-semibold text-ink-3">
                  {band.restingHr != null ? (
                    <>
                      静息 <b className="font-semibold text-ink-2">{band.restingHr}</b>
                    </>
                  ) : null}
                  {band.sleepMinutes != null ? (
                    <>
                      {' · '}睡眠{' '}
                      <b className="font-semibold text-ink-2">{formatSleep(band.sleepMinutes)}</b>
                    </>
                  ) : null}
                  {band.battery != null ? (
                    <>
                      {' · '}电量 <b className="font-semibold text-ink-2">{band.battery}%</b>
                    </>
                  ) : null}
                  {band.steps != null ? (
                    <>
                      {' · '}步数{' '}
                      <b className="tnum font-semibold text-ink-2">{band.steps.toLocaleString('zh-CN')}</b>
                    </>
                  ) : null}
                </p>
              </>
            ) : (
              <Link href="/band" className="flex min-h-tap items-center gap-2.5">
                <span className="wk-live-dot" data-quiet="true" aria-hidden />
                <Heart className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={2} aria-hidden />
                <span className="text-100 font-semibold text-ink-2">还没连手环</span>
                <span className="ml-auto inline-flex items-center gap-0.5 text-75 font-semibold text-key">
                  去连接
                  <ChevronRight className="h-3 w-3" strokeWidth={2.4} aria-hidden />
                </span>
              </Link>
            )}
          </section>

          {/* ════════ ③ 今天该练 ════════ */}
          <section aria-labelledby="wk-plan-heading">
            <div className="wk-sechead">
              <h3 id="wk-plan-heading">今天该练</h3>
              <span className="wk-sechead-tail">
                {`周${WEEKDAY_CN[todayIndex]}`}
                {todayPlan ? ` · ${todayPlan.theme}` : ''}
              </span>
            </div>
            <div className="wk-card p-4">
              {todayPlan ? (
                <>
                  <div className="flex items-baseline gap-2.5">
                    <b className="text-500 font-semibold tracking-tight text-ink">{todayPlan.theme}</b>
                    <span className="text-75 font-semibold text-ink-3">
                      {todayPlan.exercises.length} 个动作 ·{' '}
                      {todayPlan.exercises.reduce((sum, e) => sum + e.sets, 0)} 组
                    </span>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {todayPlan.exercises.map((exercise) => (
                      <span key={exercise.name} className="wk-pill">
                        {exercise.name}
                        <b className="wk-pill-param">
                          {exercise.sets} × {exercise.reps}
                        </b>
                      </span>
                    ))}
                  </div>
                  <Button size="md" block className="mt-3" asChild>
                    <Link href="/workouts/new">
                      <Play className="h-4 w-4" strokeWidth={2} aria-hidden />
                      开始训练
                    </Link>
                  </Button>
                </>
              ) : (
                /*
                 * 空态**不能用 `EmptyState`**：它自带 `rounded-lg bg-card px-6 py-12 shadow-1`，
                 * 嵌在 `.wk-card` 里就变成"卡里再套一张卡"（双层圆角 + 双层阴影），
                 * 而且 py-12 在 394px 上会把这一块撑到近 300px 高 —— 实测过，
                 * 首屏被这一块吃掉了整屏，下面的「本周」完全看不见。
                 * 这里手写一个紧凑版：一行说明 + 一行出处，高度约 1/3。
                 */
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-100 font-semibold text-ink">这周还没排计划</p>
                    <p className="mt-0.5 text-75 leading-relaxed text-ink-3">
                      排好之后，这里会直接告诉你练什么、做几组。
                    </p>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/workouts/plans">去排计划</Link>
                  </Button>
                </div>
              )}
            </div>
          </section>

          {/* ════════ ④ 本周：七天节奏条 ════════ */}
          <section aria-labelledby="wk-week-heading">
            <div className="wk-sechead">
              <h3 id="wk-week-heading">本周</h3>
              <span className="wk-sechead-tail tnum">第 {isoWeekNumber(today)} 周</span>
            </div>
            <div className="wk-card overflow-hidden">
              <div className="wk-week">
                {WEEKDAY_CN.map((label, index) => (
                  <div
                    key={label}
                    className="wk-week-day"
                    data-planned={plannedDays.includes(index) ? 'true' : 'false'}
                    data-today={index === todayIndex ? 'true' : 'false'}
                  >
                    <span>{label}</span>
                    <span className="wk-week-dot" aria-hidden />
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2.5 border-t border-line px-4 py-2.5 text-75 text-ink-3">
                <span>
                  本周 <b className="tnum font-semibold text-ink">{thisWeekStat.count}</b> 次
                </span>
                <span>
                  上周 <b className="tnum font-semibold text-ink">{lastWeekStat.count}</b> 次
                  {lastWeekStat.volumeKg > 0 ? (
                    <>
                      {' · '}
                      <b className="tnum font-semibold text-ink">
                        {(lastWeekStat.volumeKg / 1000).toFixed(1)}
                      </b>{' '}
                      吨
                    </>
                  ) : null}
                </span>
              </div>
            </div>
          </section>

          {/* ════════ ⑤ 恢复与疲劳 ════════ */}
          <section aria-labelledby="wk-acwr-heading">
            <div className="wk-sechead">
              <h3 id="wk-acwr-heading">恢复与疲劳</h3>
              <span className="wk-sechead-tail">
                甜区 0.8 – 1.3
              </span>
            </div>
            <div className="wk-card p-4">
              <div className="flex items-baseline gap-2">
                <b className="tnum text-500 font-semibold leading-none tracking-tight text-ink">
                  {acwr.ratio ?? '--'}
                </b>
                <span className="text-75 font-semibold text-ink-3">负荷比</span>
                <Badge tone={acwrTone} className="ml-auto">
                  {ACWR_ZONE_LABELS[zone]}
                </Badge>
              </div>
              {/*
                ACWR 刻度尺：0 – 2.0，甜区 0.8–1.3 = 40%–65%。
                ⚠️ 甜区底色**不能写 `bg-intake/20`** —— 本项目的颜色是
                `var(--c-intake)` 这种纯 var()，Tailwind 生成不出 `/20` 变体，
                那个类在产物里根本不存在（改版第一版实测：甜区整块消失，
                只剩一个孤零零的黑点）。改用 `color-mix()` 内联。
              */}
              <div className="relative mt-4 h-1.5 rounded-pill bg-canvas-2">
                <span
                  aria-hidden
                  className="absolute -inset-y-[3px] rounded-xs"
                  style={{
                    left: '40%',
                    width: '25%',
                    background: 'color-mix(in srgb, var(--c-intake) 22%, transparent)',
                  }}
                />
                {acwr.ratio != null ? (
                  <span
                    aria-hidden
                    className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-ink"
                    style={{
                      left: `${Math.min(Math.max(acwr.ratio / 2, 0), 1) * 100}%`,
                      boxShadow: '0 0 0 3px var(--c-card)',
                    }}
                  />
                ) : null}
              </div>
              <div className="mt-2.5 flex justify-between text-nano font-semibold text-ink-3">
                <span>0</span>
                <span className="text-ink-2">1.0</span>
                <span>2.0</span>
              </div>
            </div>
          </section>

          {/* ════════ ⑥ 练到哪儿了 ════════ */}
          {muscle.length > 0 ? (
            <section aria-labelledby="wk-muscle-heading">
              <div className="wk-sechead">
                <h3 id="wk-muscle-heading">练到哪儿了</h3>
                <span className="wk-sechead-tail">近 7 天肌群负荷</span>
              </div>
              <div className="wk-card px-4 py-2">
                {muscle.map((item, index) => (
                  <div
                    key={item.name}
                    className={
                      index > 0
                        ? 'grid gap-1.5 border-t border-line-soft py-2.5'
                        : 'grid gap-1.5 py-2.5'
                    }
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <b className="text-100 font-semibold text-ink">{item.name}</b>
                      <span className="tnum text-100 font-semibold tracking-tight text-ink">
                        {item.sets}
                        <span className="ml-0.5 text-nano font-semibold text-ink-3">组</span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="wk-muscle-track flex-1" aria-hidden>
                        <i style={{ width: `${item.pct}%` }} />
                      </span>
                      <span className="tnum w-8 shrink-0 text-right text-nano font-semibold text-ink-3">
                        {item.pct}%
                      </span>
                    </div>
                  </div>
                ))}

              </div>
            </section>
          ) : null}

          {/* ════════ ⑦ 最近记录 ════════ */}
          <section aria-labelledby="wk-recent-heading">
            <div className="wk-sechead">
              <h3 id="wk-recent-heading">最近记录</h3>
              <Link
                href="/workouts/all"
                className="ml-auto inline-flex min-h-tap items-center gap-0.5 text-75 font-semibold text-key"
              >
                全部
                <ChevronRight className="h-3 w-3" strokeWidth={2.4} aria-hidden />
              </Link>
            </div>
            <div className="wk-card px-4 py-1">
              {recent.length === 0 ? (
                <div className="flex items-center gap-3 py-3">
                  <Activity className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-100 font-semibold text-ink">还没有运动记录</p>
                    <p className="mt-0.5 text-75 leading-relaxed text-ink-3">
                      手动记一次，或连上手环后自动同步。
                    </p>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/workouts/new">记一次</Link>
                  </Button>
                </div>
              ) : (
                <ul className="divide-y divide-line-soft">
                  {recent.map((workout) => (
                    <WorkoutRow key={workout.id} workout={workout} />
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>

        {/* ---------- 桌面右栏：只放"回顾"类内容 ---------- */}
        {aside ? <div className="hidden lg:block">{aside}</div> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* ISO 周号（本周节奏条标题用）                                         */
/* ------------------------------------------------------------------ */

/**
 * ISO-8601 周号。
 *
 * 注意：这里**故意不用** `@ash/core` 的 `weekStartOf` 之外的东西 ——
 * 只是为了让标题显示"第 45 周"，不参与任何统计口径。
 */
export function isoWeekNumber(iso: string): number {
  const date = new Date(`${iso}T00:00:00`);
  const target = new Date(date.valueOf());
  const dayNumber = (date.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNumber + 3);
  const firstThursday = target.valueOf();
  target.setMonth(0, 1);
  if (target.getDay() !== 4) {
    target.setMonth(0, 1 + ((4 - target.getDay() + 7) % 7));
  }
  return 1 + Math.ceil((firstThursday - target.valueOf()) / 604800000);
}

/** 供服务端页面算本周起始（避免页面自己再引一次 core） */
export { weekStartOf };
