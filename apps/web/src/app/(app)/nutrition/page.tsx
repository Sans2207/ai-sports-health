/**
 * 饮食 · 今日（模板 A：仪表页）
 *
 * 结构（首屏 7 块，顺序冻结）：
 *  0. 头部行：左「今日」，右「历史」→ /nutrition/diary
 *  1. 热量卡：环 + 剩余额度（大数字）+ 已吃 / 目标
 *  2. 宏量卡：蛋白 / 脂肪 / 碳水 三条 Progress
 *  3. 体重卡：当前体重 + 7 天变化 + 目标进度 → /body（数据取 `buildTodayView`）
 *  4. 餐次卡：早/午/晚/加餐 四行，各自的 + 打开记一餐弹层（带默认餐次）
 *  5. 饮水行：一条进度 + +200 / +300 / +500
 *  6. 厨房 4 入口：备餐 / 采购 / 库存 / 点菜
 *  7. 目标行：每日目标 → /nutrition/targets
 *
 * 口径：热量卡四个数（结余 / 已吃 / 目标 / 完成度）、体重、宏量目标、每日目标
 * 全部取 `buildTodayView()`，本页不再写任何能量/体重公式，和今日页物理上不可能漂开。
 * 只有「今日各餐营养汇总」由本页从 `page.meals` 求和（餐次卡与宏量条的分子）。
 */

import Link from 'next/link';
import {
  ChefHat,
  ChevronRight,
  Plus,
  Refrigerator,
  ShoppingCart,
  UtensilsCrossed,
} from 'lucide-react';
import { MEAL_TYPES, MEAL_TYPE_LABELS } from '@ash/core/domain/index';
import { calcMacroProgress } from '@ash/core/body/index';
import type { MealType } from '@ash/core/domain/index';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  LegendDot,
  NumberStat,
  Progress,
  ProgressRing,
  cn,
} from '@ash/ui';
import { getDashboardData, getNutritionPageData } from '@/lib/data';
import { formatKcal } from '@/lib/utils';
import { buildTodayView } from '@/lib/views/today';
import { QuickLogButton } from '@/features/foods/quick-log-sheet';
import { WaterSection } from '@/features/foods/meal-water-section';

const MACRO_COLORS = {
  proteinContent: 'var(--c-key)',
  fatContent: 'var(--c-kcal)',
  carbohydrateContent: 'var(--c-burn)',
} as const;

const MACRO_LABELS = {
  proteinContent: '蛋白质',
  fatContent: '脂肪',
  carbohydrateContent: '碳水',
} as const;

const MACRO_TONES = {
  proteinContent: 'key',
  fatContent: 'kcal',
  carbohydrateContent: 'burn',
} as const;

const KITCHEN_ENTRIES = [
  { href: '/mealplan', label: '备餐', icon: ChefHat },
  { href: '/shopping', label: '采购', icon: ShoppingCart },
  { href: '/pantry', label: '库存', icon: Refrigerator },
  { href: '/dishes', label: '点菜', icon: UtensilsCrossed },
] as const;

export default async function NutritionPage() {
  const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
  const { dataSource } = dashboard;
  const { meals, water } = page;
  const view = await buildTodayView(dashboard);

  /** 宏量只有「今日各餐营养汇总」；目标、热量、体重全部取 view，本页不写任何公式 */
  const macroIntake = meals.reduce(
    (acc, meal) => ({
      protein: acc.protein + (meal.protein ?? 0),
      fat: acc.fat + (meal.fat ?? 0),
      carbs: acc.carbs + (meal.carbs ?? 0),
    }),
    { protein: 0, fat: 0, carbs: 0 },
  );

  const macroProgress = calcMacroProgress({
    target: {
      proteinContent: view.macros.proteinG,
      fatContent: view.macros.fatG,
      carbohydrateContent: view.macros.carbsG,
    },
    actual: {
      proteinContent: macroIntake.protein,
      fatContent: macroIntake.fat,
      carbohydrateContent: macroIntake.carbs,
    },
  });

  const perMeal = MEAL_TYPES.map((type) => {
    const rows = meals.filter((meal) => meal.mealType === type);
    return {
      type: type as MealType,
      label: MEAL_TYPE_LABELS[type as MealType],
      kcal: Math.round(rows.reduce((sum, meal) => sum + meal.kcal, 0)),
      count: rows.length,
    };
  });

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 0. 头部行 ---------- */}
      <div className="flex items-center justify-between gap-3">
        <span className="text-200 font-semibold tracking-title text-ink">今日</span>
        <Link
          href="/nutrition/diary"
          className="inline-flex min-h-tap items-center px-1 text-100 font-medium text-accent"
        >
          历史
        </Link>
      </div>

      <div className="space-y-3 lg:grid lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start lg:gap-4 lg:space-y-0">
        <div className="space-y-3 lg:space-y-4">
          {/* ---------- 1. 热量卡 ---------- */}
          <Card className="p-4 lg:p-5">
            <CardHeader title="今日热量" />
            <div className="flex items-center gap-4">
              {/* 环从 112 收到 96（2026-10-31）：评审第 2 条实测「32px 橙字与 148px 大环
                  同处首屏 = 两个视觉中心」（当时环 148px）。环是**装饰性的完成度**，
                  结余数字才是这页的主角 —— 所以环让位，数字升级到 hero 档。 */}
              <ProgressRing
                value={view.completion}
                size={96}
                stroke={9}
                color="var(--c-kcal)"
                gradient
                trackTone
                showEndCap
                innerRing
                label="热量完成度"
              >
                <span className="tnum text-200 font-semibold leading-none tracking-tight text-ink">
                  {view.pct}%
                </span>
              </ProgressRing>

              <div className="min-w-0 flex-1 space-y-3">
                <NumberStat
                  label={view.remainingLabel}
                  value={view.remainingAbs}
                  unit="千卡"
                  tone={view.overBudget ? 'danger' : 'kcal'}
                  over={view.overBudget}
                  size="hero"
                />
                <div className="flex items-baseline gap-5">
                  <NumberStat label="已吃" value={view.intakeKcal} unit="千卡" size="sm" />
                  <NumberStat label="目标" value={view.availableKcal} unit="千卡" size="sm" />
                </div>
              </div>
            </div>
          </Card>

          {/* ---------- 2. 宏量卡 ---------- */}
          <Card className="p-4 lg:p-5">
            <CardHeader
              title="宏量"
              badge={view.macros.carbsClamped ? <Badge tone="danger">碳水 0</Badge> : null}
            />
            <div className="space-y-3">
              {macroProgress.map((item) => (
                <div key={item.key} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <LegendDot color={MACRO_COLORS[item.key]} label={MACRO_LABELS[item.key]} />
                    <span className="tnum text-100 text-ink-3">
                      <b className={item.over ? 'font-semibold text-danger' : 'font-semibold text-ink'}>
                        {Math.round(item.actual)}
                      </b>{' '}
                      / {Math.round(item.target ?? 0)} g
                    </span>
                  </div>
                  <Progress
                    value={item.completion}
                    tone={MACRO_TONES[item.key]}
                    size="thin"
                    label={`${MACRO_LABELS[item.key]}完成度`}
                  />
                </div>
              ))}
            </div>
          </Card>

          {/* ---------- 3. 体重卡 ---------- */}
          {view.weight.latest == null ? (
            <EmptyState
              title="还没有体重记录"
              description="体重记录用于算每日热量目标；记一次之后这里会显示趋势。"
              actionLabel="记录体重"
              actionHref="/body"
            />
          ) : (
            <Card className="p-4 lg:p-5">
              <CardHeader
                title="体重"
                action={
                  <Link
                    href="/body"
                    className="inline-flex items-center gap-0.5 text-100 font-medium text-accent"
                  >
                    身体
                    <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
                  </Link>
                }
              />
              <div className="flex items-baseline gap-2">
                <span className="text-400 tnum font-semibold text-ink">{view.weight.latest}</span>
                <span className="text-100 text-ink-3">kg</span>
                {view.weight.delta != null ? (
                  <span
                    className={cn(
                      'ml-1 text-100 tnum font-medium',
                      view.weight.delta <= 0 ? 'text-intake' : 'text-burn',
                    )}
                  >
                    {view.weight.delta > 0 ? '+' : ''}
                    {view.weight.delta.toFixed(1)} kg / 7 天
                  </span>
                ) : null}
              </div>

              {view.weight.progress != null ? (
                <>
                  <div className="mt-3 h-1.5 overflow-hidden rounded-pill bg-card-2">
                    <div
                      className="h-full rounded-pill bg-ink"
                      style={{ width: `${Math.round(view.weight.progress * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-100 tnum text-ink-3">
                    <span>{view.weight.start?.toFixed(1)}</span>
                    <span>{view.weight.target?.toFixed(1)}</span>
                  </div>
                </>
              ) : null}
            </Card>
          )}

          {/* ---------- 4. 餐次卡 ---------- */}
          <Card className="p-4 lg:p-5">
            <CardHeader
              title="餐次"
              action={
                <QuickLogButton className="-mr-2 text-accent">
                  <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
                  记一餐
                </QuickLogButton>
              }
            />
            <ul className="divide-y divide-line-soft">
              {perMeal.map((item) => (
                <li key={item.type} className="flex min-h-[56px] items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-200 text-ink">{item.label}</span>
                    {item.count > 0 ? (
                      <span className="block text-100 text-ink-3">{item.count} 条</span>
                    ) : null}
                  </span>
                  <span className="tnum shrink-0 text-200 font-semibold text-ink">
                    {item.kcal > 0 ? item.kcal : '—'}
                    {item.kcal > 0 ? (
                      <span className="ml-0.5 text-100 font-normal text-ink-3">千卡</span>
                    ) : null}
                  </span>
                  <QuickLogButton meal={item.type} className="h-9 w-9 shrink-0 px-0">
                    <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
                    <span className="sr-only">添加{item.label}</span>
                  </QuickLogButton>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="space-y-3 lg:space-y-4">
          {/* ---------- 5. 饮水行 ---------- */}
          <WaterSection water={water} dataSource={dataSource} />

          {/* ---------- 6. 厨房 4 入口 ---------- */}
          <Card className="p-4 lg:p-5">
            <CardHeader title="厨房" />
            <div className="grid grid-cols-2 gap-2">
              {KITCHEN_ENTRIES.map(({ href, label, icon: Icon }) => (
                <Link
                  key={href}
                  href={href}
                  className="flex min-h-[64px] items-center gap-2 rounded-md bg-canvas px-3 text-ink transition-colors duration-fast hover:bg-line"
                >
                  <Icon className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
                  <span className="min-w-0 flex-1 text-200">{label}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
                </Link>
              ))}
            </div>
          </Card>

          {/* ---------- 7. 目标行 ---------- */}
          <Link
            href="/nutrition/targets"
            className="flex min-h-[56px] items-center justify-between gap-3 rounded-lg bg-card px-4 shadow-1 transition-colors duration-fast hover:bg-card-2"
          >
            <span className="text-200 text-ink">每日目标</span>
            <span className="flex items-center gap-1 text-100 text-ink-3">
              <b className="tnum text-200 font-semibold text-ink">{formatKcal(view.targetKcal)}</b>
              千卡
              <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </span>
          </Link>
        </div>
      </div>
    </div>
  );
}