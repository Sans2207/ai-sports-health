'use client';

/**
 * 饮食历史 · 按日回看（模板 B：列表页）
 *
 * 三块：日期切换 / 当日汇总 3 数 / 按餐次分组的行式列表。
 * 数据来自 `GET /api/meal-logs?date=`；演示模式只有「今天」有数据。
 */

import * as React from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { MEAL_TYPES, MEAL_TYPE_LABELS } from '@ash/core/domain/index';
import { addDays } from '@ash/core/format/index';
import type { MealType } from '@ash/core/domain/index';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  ListSkeleton,
  NumberStat,
} from '@ash/ui';
import { fetchJson } from '@/lib/utils';

export interface DiaryRow {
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

interface ApiMeal {
  id: number;
  mealType: MealType;
  recipeId: number | null;
  foodId: number | null;
  grams: number | null;
  snapshot: { kcal: number | null; protein: number | null; fat: number | null; carbs: number | null };
  note: string | null;
  source: string;
}

function fromApi(meal: ApiMeal): DiaryRow {
  const label =
    meal.note ??
    (meal.recipeId != null ? `菜谱 #${meal.recipeId}` : meal.foodId != null ? `食材 #${meal.foodId}` : '未命名记录');
  return {
    id: meal.id,
    mealType: meal.mealType,
    label,
    portionLabel: meal.grams != null ? `${meal.grams} 克` : '1 份',
    kcal: meal.snapshot.kcal ?? 0,
    protein: meal.snapshot.protein,
    fat: meal.snapshot.fat,
    carbs: meal.snapshot.carbs,
    estimated: meal.source === 'ai' || meal.source === 'photo',
    source: meal.source,
  };
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function dayLabel(iso: string, today: string): string {
  if (iso === today) return '今天';
  const date = new Date(`${iso}T00:00:00`);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${WEEKDAYS[date.getDay()]}`;
}

function isoOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function NutritionDiary({
  today,
  demoMeals,
  targetKcal,
  dataSource,
}: {
  today: string;
  demoMeals: DiaryRow[];
  targetKcal: number | null;
  dataSource: string;
}) {
  const [date, setDate] = React.useState(today);
  const [rows, setRows] = React.useState<DiaryRow[]>(date === today ? demoMeals : []);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(
    async (wanted: string) => {
      if (dataSource === 'demo') {
        setRows(wanted === today ? demoMeals : []);
        setError(null);
        return;
      }
      setLoading(true);
      setError(null);
      const result = await fetchJson<{ data: { meals: ApiMeal[] } }>(`/api/meal-logs?date=${wanted}`);
      if ('error' in result) {
        setError(result.error.message);
        setRows([]);
      } else {
        setRows(result.data.meals.map(fromApi));
      }
      setLoading(false);
    },
    [dataSource, demoMeals, today],
  );

  React.useEffect(() => {
    void load(date);
  }, [date, load]);

  function shift(days: number) {
    setDate((prev) => {
      const next = isoOf(addDays(new Date(`${prev}T00:00:00`), days));
      return next > today ? prev : next;
    });
  }

  const kcalSum = Math.round(rows.reduce((acc, row) => acc + row.kcal, 0));
  const proteinSum = Math.round(rows.reduce((acc, row) => acc + (row.protein ?? 0), 0));
  const carbsSum = Math.round(rows.reduce((acc, row) => acc + (row.carbs ?? 0), 0));

  const grouped = MEAL_TYPES.map((type) => ({
    type: type as MealType,
    label: MEAL_TYPE_LABELS[type as MealType],
    rows: rows.filter((row) => row.mealType === type),
  }));

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 日期切换 ---------- */}
      <Card className="p-3">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" aria-label="前一天" onClick={() => shift(-1)}>
            <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </Button>
          <span className="min-w-0 flex-1 text-center text-200 font-semibold text-ink">
            {dayLabel(date, today)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="后一天"
            disabled={date >= today}
            onClick={() => shift(1)}
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </Button>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <Input
            type="date"
            value={date}
            max={today}
            aria-label="选择日期"
            className="h-9 text-100"
            onChange={(event) => {
              const next = event.target.value;
              if (next) setDate(next > today ? today : next);
            }}
          />
          {date !== today ? (
            <Button variant="subtle" size="sm" onClick={() => setDate(today)}>
              今天
            </Button>
          ) : null}
        </div>
      </Card>

      {/* ---------- 当日汇总 ---------- */}
      {/* 2026-10-31 文案审查（数字与单位口径统一）：
            · 改前热量有 `/ 2032` 却没有单位（只传了 denominator，没传 denominatorLabel），
              而左侧值写的是「0 千卡」——同一行两种口径，读起来像两个不同量纲的数。
            · 改前蛋白质/碳水单位写英文 `g`，同一屏里还有中文「千卡」，中英混排无空格。
            现在：全屏统一「数值 + 空格 + 中文单位」；分母也带上单位。
          注：NumberStat 的 denominatorLabel 是既有能力（见 packages/ui/src/number-stat.tsx:18
          的注释示例 `/1654 千卡`），这里只是把缺失的参数补上。 */}
      <Card className="p-4">
        <div className="grid grid-cols-3 gap-3">
          <NumberStat
            label="热量"
            value={kcalSum}
            unit="千卡"
            size="sm"
            tone="kcal"
            denominator={targetKcal ?? undefined}
            denominatorLabel={targetKcal != null ? ' 千卡' : undefined}
          />
          <NumberStat label="蛋白质" value={proteinSum} unit="克" size="sm" tone="key" />
          <NumberStat label="碳水" value={carbsSum} unit="克" size="sm" tone="burn" />
        </div>
      </Card>

      {/* ---------- 按餐次分组 ---------- */}
      {loading ? (
        <ListSkeleton rows={3} />
      ) : error ? (
        <ErrorState what="历史加载失败" detail={error} onRetry={() => void load(date)} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="这天还没有记录"
          description="这一天的三餐都没记；用上面的「记一餐」补记，或用日期切换看别的日子。"
        />
      ) : (
        <Card className="p-4">
          <ul className="divide-y divide-line-soft">
            {grouped.map((group) =>
              group.rows.length === 0 ? null : (
                <li key={group.type} className="py-2 first:pt-0 last:pb-0">
                  <p className="text-100 font-medium text-ink-3">
                    {group.label} · {Math.round(group.rows.reduce((sum, row) => sum + row.kcal, 0))} 千卡
                  </p>
                  <ul className="mt-1 space-y-2">
                    {group.rows.map((row) => (
                      <li key={row.id} className="flex items-center gap-3">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-200 text-ink">{row.label}</span>
                          <span className="block text-100 text-ink-3">{row.portionLabel}</span>
                        </span>
                        <span className="tnum shrink-0 text-200 font-semibold text-ink">
                          {row.kcal}
                          <span className="ml-0.5 text-100 font-normal text-ink-3"> 千卡</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              ),
            )}
          </ul>
        </Card>
      )}

      {loading ? (
        <p className="flex items-center justify-center gap-1.5 text-100 text-ink-3">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          加载中
        </p>
      ) : null}
    </div>
  );
}