'use client';

/**
 * 全部运动记录（`/workouts/all` · 模板 B）
 *
 * ── 2026-11-03 改版（用户原话：「这两个界面太丑了，操作太不美观优雅了」）──
 *
 * 改版前的四个具体病灶，以及各自的解法：
 *
 *  ① **页面没有视觉锚点。** `docs/品味评审-独立.md` 对移动端 `/workouts/all`
 *     的原话是「无 ≥26px 数字 → 页面平」：整页最大的字是 24px，而比它更响的
 *     是两张 12 万像素的白卡 —— 两个重心等于没有重心。
 *     → 新增「区间摘要卡」：主数字用 `text-num`（clamp 28–44px），是全页
 *       唯一的大字；其余层级都为它让路。
 *
 *  ② **标题重复。** 顶栏 `<h1>` 已经是「全部记录」，页内又写一遍
 *     「全部记录」+「2026年11月 · 0 次」，两行同义文字叠在首屏最贵的位置。
 *     → 删掉页内标题；那一行改造成「区间标签 + 主数字 + 次级指标」。
 *
 *  ③ **空区间 = 三张空白卡。** 默认口径是「月」，而库里最新记录在 10 月，
 *     于是首屏是：空的「运动类型」卡 + 「个人纪录」卡 + 只写着「共 260 条」
 *     的列表卡 —— 三张卡全是"没有"。
 *     → 空区间只留**一张**卡：说清「这个区间没有记录 / 最近一次在 X」，
 *       并直接给出「查看全部 N 条」的出路；类型卡与列表卡在空区间不渲染。
 *
 *  ④ **个人纪录挤在列表前面**，可它其实是"回顾"不是"浏览"。
 *     → 移动端顺序改为：摘要 → 类型筛选 → 列表 → 个人纪录（回顾垫底）；
 *       桌面端（≥lg）个人纪录进右栏（固定 360px），列表拿到整栏宽度。
 *
 * 口径 / 分桶 / 合计仍然**全部**来自 `@ash/core`（training/history.ts），
 * 本文件不自己算任何一个数。这一份组件同时被
 * `apps/web`（Next 服务端组件喂 props）和 `apps/android-app`（走
 * `/api/mobile/workout-records/all` 取数）渲染 —— 所以"电脑 + 手机一起改"
 * 在这里是物理保证的，不存在只改一端。
 */

import * as React from 'react';
import Link from 'next/link';
import { Activity, ChevronRight, Plus } from 'lucide-react';
import { Button, Card, EmptyState } from '@ash/ui';
import {
  UNKNOWN_SPORT_TYPE,
  WORKOUT_PERIOD_LABELS,
  filterByRange,
  groupWorkoutsByMonth,
  groupWorkoutsBySportType,
  periodRange,
  periodRangeLabel,
  summarizeWorkouts,
} from '@ash/core/training/index';
import { formatDuration, relativeDayLabel } from '@ash/core/format/index';
import type { WorkoutPeriod, WorkoutTotals } from '@ash/core/training/index';
import type { WorkoutSnapshot } from '@ash/ai';
import { SegmentedControl } from './charts';
import { SportTypeBreakdownCard, sportTypeLabel } from './sport-type-breakdown-card';
import { WorkoutRow } from './workout-row';
import { formatKcal } from '@/lib/utils';

const PERIODS: WorkoutPeriod[] = ['week', 'month', 'year', 'all'];

/** 一次最多渲染多少行：再多的记录也没人往下翻，避免首屏塞进上千个 DOM 节点 */
const MAX_ROWS = 300;

/**
 * 区间次级指标（三项）。
 *
 * 为什么自己拆数值 + 单位，而不是直接用 `formatDuration(…, 'short')`：
 * 三段式是规格 §11.3 法则 #4 的硬要求（「单位与分母永远降一级字号」），
 * 而 `1h23m` 这种紧凑文本没法把"单位"单独降级。这里只输出数字，单位由
 * 渲染层用小一号、更灰的 `span` 补上。
 */
function periodStats(totals: WorkoutTotals): Array<{ label: string; value: string; unit: string }> {
  const hours = totals.durationS / 3600;
  const avgMinutes = totals.count > 0 ? Math.round(totals.durationS / 60 / totals.count) : 0;
  return [
    // ≥10 小时显示小时（一位小数），否则显示分钟 —— 单次训练看分钟更自然
    totals.durationS >= 10 * 3600
      ? { label: '总时长', value: (Math.round(hours * 10) / 10).toString(), unit: '小时' }
      : { label: '总时长', value: Math.round(totals.durationS / 60).toString(), unit: '分钟' },
    { label: '总消耗', value: formatKcal(totals.calories), unit: '千卡' },
    { label: '平均每次', value: Math.max(avgMinutes, 0).toString(), unit: '分钟' },
  ];
}

export function AllWorkoutsView({
  workouts,
  today,
  total,
  initialPeriod = 'month',
  extraSections,
}: {
  /** 全量记录（新 → 旧） */
  workouts: WorkoutSnapshot[];
  today: string;
  total: number;
  initialPeriod?: WorkoutPeriod;
  /** 插在列表之后的额外区块（个人纪录卡） */
  extraSections?: React.ReactNode;
}) {
  const [period, setPeriod] = React.useState<WorkoutPeriod>(initialPeriod);
  /**
   * 「只看某种运动」的筛选。null = 不筛选。
   * 用类型码而不是下标：切换口径后同一个下标可能指向另一种运动（甚至越界）。
   */
  const [sportFilter, setSportFilter] = React.useState<string | null>(null);

  // 换口径时清掉筛选：从「今年」切到「本周」后，原来选中的类型可能根本没有记录。
  React.useEffect(() => {
    setSportFilter(null);
  }, [period]);

  const range = React.useMemo(
    () => periodRange(period, today, workouts),
    [period, today, workouts],
  );
  const inPeriod = React.useMemo(() => filterByRange(workouts, range), [workouts, range]);
  const totals = React.useMemo(() => summarizeWorkouts(inPeriod), [inPeriod]);
  const sportGroups = React.useMemo(() => groupWorkoutsBySportType(inPeriod), [inPeriod]);

  /** 应用「只看某种运动」筛选后的记录，列表分组基于它 */
  const matched = React.useMemo(() => {
    if (!sportFilter) return inPeriod;
    return inPeriod.filter((w) => {
      const code = w.sportType && w.sportType.length > 0 ? w.sportType : UNKNOWN_SPORT_TYPE;
      return code === sportFilter;
    });
  }, [inPeriod, sportFilter]);

  const groups = React.useMemo(() => groupWorkoutsByMonth(matched), [matched]);
  const shown = React.useMemo(() => groups.flatMap((g) => g.items).slice(0, MAX_ROWS), [groups]);
  const shownIds = React.useMemo(() => new Set(shown.map((w) => w.id)), [shown]);
  const truncated = shown.length < matched.length;

  /** 最新一条记录（workouts 是「新 → 旧」，取第 0 条）。空区间时用它说"最近一次在 X" */
  const latest = workouts[0];
  const rangeLabel = periodRangeLabel(period, range);
  const emptyPeriod = totals.count === 0;
  const stats = periodStats(totals);

  if (workouts.length === 0) {
    return (
      <div className="space-y-3 lg:space-y-4">
        <Card>
          <EmptyState
            icon={<Activity className="h-7 w-7" strokeWidth={1.5} />}
            title="还没有运动记录"
            description="手工记录一次，或者先把手机上的运动数据同步过来。"
            actionLabel="记录"
            actionHref="/workouts/new"
          />
        </Card>
        {extraSections}
      </div>
    );
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 0. 口径（横滑珠） ---------- */}
      <SegmentedControl
        ariaLabel="时间范围"
        value={period}
        onChange={(next) => setPeriod(next)}
        options={PERIODS.map((p) => ({ value: p, label: WORKOUT_PERIOD_LABELS[p] }))}
      />

      {/* ---------- 移动：单列；桌面：左内容 + 右回顾 ---------- */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-4">
        <div className="grid gap-3 lg:gap-4">
          {/* ---------- 1. 区间摘要（全页唯一的大字） ---------- */}
          <Card>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-100 font-medium text-ink-3">{rangeLabel}</p>

                {emptyPeriod ? (
                  <>
                    <p className="mt-1 text-400 font-semibold leading-snug tracking-title text-ink">
                      这个区间没有记录
                    </p>
                    <p className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-100 text-ink-3">
                      {/*
                        每个信息套一个 `whitespace-nowrap` 的 span：整句当一个字符串的话，
                        394px 上会从「1 小」和「时」之间折行（把 "1 小时" 劈成两行）。
                        flex-wrap 之后只会在**条目之间**换行。
                      */}
                      {latest ? (
                        <>
                          <span className="whitespace-nowrap">
                            最近一次 {relativeDayLabel(latest.startAt, today)}
                          </span>
                          {latest.sportType ? (
                            <span className="whitespace-nowrap">
                              · {sportTypeLabel(latest.sportType)}
                            </span>
                          ) : null}
                          <span className="whitespace-nowrap">
                            · {formatDuration(latest.durationS, 'long')}
                          </span>
                        </>
                      ) : null}
                    </p>
                  </>
                ) : (
                  /* 单位 / 分母降一级字号（§11.3 法则 #4），主数字独占一行 */
                  <p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0">
                    <span className="tnum text-num font-semibold leading-tight tracking-title text-ink">
                      {totals.count}
                    </span>
                    <span className="text-200 text-ink-3">次</span>
                    <span className="text-100 text-ink-3">· {sportGroups.length} 种运动</span>
                  </p>
                )}
              </div>

              {/*
                「记录」用 outline 而不是主按钮：这一页的主业是**看**，
                建记录是次要动作。旧版那颗深色大胶囊和标题并排时，
                两个重心互相抢，卡片读起来是"两个头条"。
              */}
              <Button variant="outline" size="sm" asChild className="shrink-0">
                <Link href="/workouts/new">
                  <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
                  记录
                </Link>
              </Button>
            </div>

            {emptyPeriod ? (
              /* 空区间必须给出路，否则用户以为数据丢了 */
              <div className="mt-3 border-t border-line-soft pt-3">
                <Button variant="outline" size="sm" onClick={() => setPeriod('all')}>
                  查看全部 {total} 条
                  <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.8} aria-hidden />
                </Button>
              </div>
            ) : (
              /* 三段次级指标：凹陷面 + 竖分隔线，不堆第三个边框 */
              <dl className="mt-3 flex divide-x divide-line-soft overflow-hidden rounded-md bg-canvas">
                {stats.map((stat) => (
                  <div key={stat.label} className="min-w-0 flex-1 px-2.5 py-2">
                    <dt className="text-100 text-ink-3">{stat.label}</dt>
                    <dd className="tnum mt-0.5 truncate text-200 font-semibold text-ink">
                      {stat.value}
                      <span className="ml-0.5 text-100 font-normal text-ink-3">{stat.unit}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>

          {/* ---------- 2. 运动类型（同时是列表筛选器，所以必须在列表之上） ---------- */}
          {emptyPeriod ? null : (
            <SportTypeBreakdownCard
              groups={sportGroups}
              selected={sportFilter}
              onSelect={(next) => setSportFilter((current) => (current === next ? null : next))}
            />
          )}

          {/* ---------- 3. 记录列表 ----------
              空区间**不渲染这张卡**：一张只有「共 260 条」的空卡是旧版最刺眼的一处，
              而"这个区间没有记录"上面那张摘要卡已经说过了，这里再摆一张只是噪声。 */}
          {emptyPeriod ? null : (
            <Card>
              {/* 筛选生效时给出「现在只看什么 + 怎么退出」，否则列表变短会被当成丢数据 */}
              {sportFilter ? (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-100 text-ink-2">
                    只看 <b className="font-semibold text-ink">{sportTypeLabel(sportFilter)}</b> ·{' '}
                    {matched.length} 条
                  </span>
                  <button
                    type="button"
                    onClick={() => setSportFilter(null)}
                    className="inline-flex min-h-tap items-center rounded-pill border border-line px-3 text-100 font-medium text-ink outline-none transition-colors duration-fast hover:bg-canvas focus-visible:ring-2 focus-visible:ring-line"
                  >
                    显示全部
                  </button>
                </div>
              ) : null}

              <ul className="divide-y divide-line-soft">
                {groups.map((group) => {
                  const rows = group.items.filter((item) => shownIds.has(item.id));
                  if (rows.length === 0) return null;
                  return (
                    <React.Fragment key={group.key}>
                      {/* 月份小标题：左月名、右该月合计 —— 一行的信息量，两个都可扫 */}
                      <li className="flex min-h-9 items-center justify-between gap-2 pt-2 first:pt-0">
                        <span className="text-100 font-medium text-ink-2">{group.label}</span>
                        <span className="tnum text-100 text-ink-3">
                          {group.totals.count} 次
                          {group.totals.durationS > 0
                            ? ` · ${formatDuration(group.totals.durationS, 'short')}`
                            : ''}
                        </span>
                      </li>
                      {rows.map((workout) => (
                        <WorkoutRow key={workout.id} workout={workout} />
                      ))}
                    </React.Fragment>
                  );
                })}
              </ul>

              {/* 卡底元信息：合并成一行，不再单独占一张卡 */}
              <p className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-100 text-ink-3">
                <span>
                  共 {total} 条{truncated ? `，本页只列最近 ${MAX_ROWS} 条` : ''}
                </span>
                {matched.length !== total ? (
                  <span className="tnum">当前区间 {matched.length} 条</span>
                ) : null}
              </p>
            </Card>
          )}
        </div>

        {/* ---------- 4. 个人纪录（回顾，垫底 / 桌面进右栏） ---------- */}
        {extraSections ? <div className="grid gap-3 lg:gap-4">{extraSections}</div> : null}
      </div>
    </div>
  );
}
