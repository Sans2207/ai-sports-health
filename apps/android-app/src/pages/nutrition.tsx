/**
 * 饮食 · 今日（本地 App）—— **产品 `app/(app)/nutrition/page.tsx` 的 JSX 逐行照抄**。
 *
 * 配方见 `_tools/PIXEL-RECIPE.md`。旧版本是"照着重画"的手搓界面（自造标题、
 * 自造快捷入口卡、漏了环与 Reveal、少了两块卡），与产品站差得很远 —— 那个文件已整体替换。
 *
 * ## 数据从哪来
 *
 * `GET /api/mobile/nutrition-view`（本次新增）里调的是产品页同一批函数：
 * `getDashboardData()` + `getNutritionPageData()` + `buildTodayView(dashboard)`，
 * 顺序、参数、返回值都与产品页一致。本页只在客户端做三件产品页也做的事：
 *   ① `macroIntake`（今日各餐营养汇总，只是把 `meals` 里的三个数相加）；
 *   ② `calcMacroProgress(...)`（`@ash/core` 的同一个函数）；
 *   ③ `perMeal`（`MEAL_TYPES.map` 按餐次汇总条数与千卡）。
 * 这三个都是对 payload 的纯函数，不存在"第二套公式"。
 *
 * ## 关于「饮食日记」入口（用户要求保留）
 *
 * 产品页第 0 块就是头部行：左「今日」、右「历史」→ `/nutrition/diary`。
 * 也就是说**产品页自带饮食日记入口**，照抄即保留；另外第 7 块「每日目标」行
 * 指向 `/nutrition/targets`。因此本页不再额外插「快捷入口」卡（那正是旧版
 * 与产品站差得最多的一块），入口一个都没少。
 *
 * ## 维护约定
 *
 * `return (` 之后应当与产品页 L112-324 **逐字一致**。产品页改了这里要跟着改；
 * 改到不一致时 `node _tools/pixdiff2.mjs nutrition` 的差异率会立刻涨上去。
 * 顶部只允许三类差异：`await xxx()` → `useApi(...)`、加载/错误态、注释。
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
import { formatKcal } from '@/lib/utils';
import { QuickLogButton } from '@/features/foods/quick-log-sheet';
import { WaterSection } from '@/features/foods/meal-water-section';
import { apiGet } from '../lib/api';
import { useApi } from '../lib/use-api';

/* ------------------------------------------------------------------ */
/* 接口契约                                                            */
/*                                                                     */
/* ⚠️ 故意自己写一遍形状，**不从 `@/lib/views/today` import type** ——     */
/*    一旦 import web 侧类型，tsc 会把整个 apps/web/src 拉进 App 的      */
/*    类型检查程序，冒出与 App 无关的报错（配方 §2.3）。                  */
/* ------------------------------------------------------------------ */

/** `buildTodayView()` 里本页用到的字段（`lib/views/today.ts` 的 TodayView 子集） */
interface NutritionView {
  intakeKcal: number;
  availableKcal: number;
  targetKcal: number;
  remainingLabel: string;
  remainingAbs: number;
  overBudget: boolean;
  completion: number;
  pct: number;
  macros: { proteinG: number; fatG: number; carbsG: number; carbsClamped: boolean };
  weight: {
    latest: number | null;
    delta: number | null;
    start: number | null;
    target: number | null;
    progress: number | null;
  };
}

/** `getNutritionPageData().meals` 的元素（`MealLogEntry`） */
interface MealLogItem {
  id: number;
  mealType: MealType;
  label: string;
  portionLabel: string;
  kcal: number;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  estimated: boolean;
  source: string;
}

/** `getNutritionPageData().water`（`WaterSummary`） */
interface WaterSummaryData {
  date: string;
  totalMl: number;
  targetMl: number;
  entries: Array<{ id: number; ml: number; ts: string }>;
}

interface Payload {
  view: NutritionView;
  meals: MealLogItem[];
  water: WaterSummaryData;
  dataSource: 'database' | 'demo';
}

/* -------- 以下常量与产品页 L48-71 完全相同 -------- */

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

export function NutritionPage() {
  /* 产品页是服务端组件：数据在流式输出时才到，所以它没有加载态；
     App 里必须自己给（配方 §1 第 2 步）。 */
  const { data, loading, error } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/nutrition-view'),
    [],
  );

  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-[104px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[120px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[96px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">饮食数据没取到</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const { view, meals, water, dataSource } = data as Payload;

  /* ── 以下到 return 之前，与产品页 L79-110 逐行一致 ───────────────────── */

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

  /* ── 以下与产品页 L112-324 逐字一致 ──────────────────────────────────── */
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