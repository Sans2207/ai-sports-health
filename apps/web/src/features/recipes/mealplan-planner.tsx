'use client';

/**
 * 备餐计划（模板 B/D 混合）
 *
 *  - 移动端：7 个星期 pill（单行横滑）+ 选中那天的 4 个餐次行 —— 不再有 44rem 横向滚动
 *  - ≥lg：7 列周网格（保留拖拽排入）
 *  - 排入方式统一两种：先点菜谱再点格子；或直接点空格子 → 就地弹出该餐的菜谱选择
 */

import * as React from 'react';
import { ChevronLeft, ChevronRight, Loader2, Plus, ShoppingCart, UtensilsCrossed, X } from 'lucide-react';
import { MEAL_TYPES, MEAL_TYPE_LABELS } from '@ash/core/domain/index';
import { addDays, isoWeekString, relativeDayLabel, toIsoDate, weekdayLabel } from '@ash/core/format/index';
import type { MealType } from '@ash/core/domain/index';
import { Button, Card, InlineNote, Skeleton, cn } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

interface PlanEntry {
  id: number;
  date: string;
  mealType: MealType;
  recipeId: number | null;
  recipeName: string | null;
  servings: number | null;
  note: string | null;
}

interface PlanResponse {
  data: { week: string; startDate: string; entries: PlanEntry[] };
}

interface RecipeOption {
  id: number;
  slug: string;
  name: string;
  servings: number;
  perServingKcal: number | null;
}

export function MealplanPlanner({
  initialWeekStart,
  initialRecipes,
  dataSource,
}: {
  initialWeekStart: string;
  initialRecipes: RecipeOption[];
  dataSource: string;
}) {
  const [weekStartDate, setWeekStartDate] = React.useState(initialWeekStart);
  const [entries, setEntries] = React.useState<PlanEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [recipes, setRecipes] = React.useState<RecipeOption[]>(initialRecipes);
  const [selected, setSelected] = React.useState<RecipeOption | null>(null);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [busyCell, setBusyCell] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [generatedListId, setGeneratedListId] = React.useState<number | null>(null);

  const week = isoWeekString(weekStartDate);
  const days = React.useMemo(() => {
    const first = new Date(`${weekStartDate}T00:00:00`);
    return Array.from({ length: 7 }, (_, i) => toIsoDate(addDays(first, i)));
  }, [weekStartDate]);

  // 移动端当前查看的那一天：默认落在本周的今天，否则落到周一
  const today = toIsoDate(new Date());
  const weekFirstDay = days[0] ?? weekStartDate;
  const [activeDate, setActiveDate] = React.useState<string>(days.includes(today) ? today : weekFirstDay);

  React.useEffect(() => {
    setActiveDate(days.includes(today) ? today : weekFirstDay);
  }, [days, today, weekFirstDay]);

  /** 就地选菜的目标格子（点空格子时出现） */
  const [pickTarget, setPickTarget] = React.useState<{ date: string; mealType: MealType } | null>(null);

  const loadWeek = React.useCallback(async (startIso: string) => {
    setLoading(true);
    setError(null);
    const result = await fetchJson<PlanResponse>(`/api/mealplan?week=${isoWeekString(startIso)}`);
    if ('error' in result) {
      setEntries([]);
      setError(result.error.message);
    } else {
      setEntries(result.data.entries);
    }
    setLoading(false);
  }, []);

  React.useEffect(() => {
    void loadWeek(weekStartDate);
  }, [weekStartDate, loadWeek]);

  // 菜谱候选：演示模式用服务端传来的演示菜谱，否则拉接口
  React.useEffect(() => {
    if (dataSource === 'demo') return;
    void (async () => {
      const result = await fetchJson<{ data: RecipeOption[] }>('/api/recipes?pageSize=60&sort=updated');
      if (!('error' in result)) setRecipes(result.data);
    })();
  }, [dataSource]);

  function entryAt(date: string, mealType: MealType): PlanEntry | undefined {
    return entries.find((entry) => entry.date === date && entry.mealType === mealType);
  }

  async function assign(date: string, mealType: MealType, recipe: RecipeOption) {
    const cellKey = `${date}-${mealType}`;
    setBusyCell(cellKey);
    setFeedback(null);
    const result = await fetchJson<{ data: PlanEntry }>('/api/mealplan', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ date, mealType, recipeId: recipe.id, servings: recipe.servings }),
    });
    setBusyCell(null);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setEntries((prev) => {
      const rest = prev.filter((entry) => !(entry.date === date && entry.mealType === mealType));
      return [...rest, { ...result.data, recipeName: recipe.name }];
    });
    setSelected(null);
    setPickTarget(null);
  }

  async function clearCell(date: string, mealType: MealType) {
    const cellKey = `${date}-${mealType}`;
    setBusyCell(cellKey);
    setFeedback(null);
    const result = await fetchJson<{ data: PlanEntry }>('/api/mealplan', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ date, mealType }),
    });
    setBusyCell(null);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setEntries((prev) => prev.filter((entry) => !(entry.date === date && entry.mealType === mealType)));
  }

  async function generateShoppingList() {
    setGenerating(true);
    setGeneratedListId(null);
    setFeedback(null);
    const result = await fetchJson<{ data: { listId: number; totalItems: number; notice: string } }>(
      '/api/mealplan/shopping-list',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({ week }),
      },
    );
    setGenerating(false);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setGeneratedListId(result.data.listId);
    setFeedback(null);
  }

  const plannedCount = entries.filter((entry) => entry.recipeId != null).length;
  const isCurrentWeek = weekStartDate === initialWeekStart;
  const shiftWeek = (delta: number) =>
    setWeekStartDate(toIsoDate(addDays(new Date(`${weekStartDate}T00:00:00`), delta * 7)));

  /** 点格子：已选菜谱 → 直接排入；否则打开该餐的菜谱选择 */
  function onCellClick(date: string, mealType: MealType) {
    if (selected) {
      void assign(date, mealType, selected);
      return;
    }
    setPickTarget({ date, mealType });
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 标题行 ---------- */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="tnum truncate text-400 font-semibold text-ink">
            {weekFirstDay.slice(5)} – {(days[6] ?? weekFirstDay).slice(5)}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-100 text-ink-3">
            <span>{isCurrentWeek ? '本周' : week}</span>
            <span className="tnum">已排 {plannedCount} 餐</span>
          </p>
        </div>
        <Button size="sm" className="shrink-0" onClick={() => void generateShoppingList()} disabled={generating}>
          {generating ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <ShoppingCart className="h-4 w-4" aria-hidden />
          )}
          生成本周清单
        </Button>
      </div>

      {/* ---------- 周切换 ---------- */}
      <div className="flex items-center gap-1">
        <Button variant="subtle" size="sm" onClick={() => shiftWeek(-1)} aria-label="上一周">
          <ChevronLeft className="h-4 w-4" aria-hidden />
          上一周
        </Button>
        <Button variant="subtle" size="sm" disabled={isCurrentWeek} onClick={() => setWeekStartDate(initialWeekStart)}>
          本周
        </Button>
        <Button variant="subtle" size="sm" onClick={() => shiftWeek(1)} aria-label="下一周">
          下一周
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>

      {feedback ? <InlineNote tone="warning">{feedback}</InlineNote> : null}
      {generatedListId ? (
        <a className="text-100 font-medium text-accent underline" href={`/shopping?list=${generatedListId}`}>
          打开清单
        </a>
      ) : null}

      {/* ---------- 菜谱候选 ---------- */}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <p className="text-200 font-semibold text-ink">菜谱</p>
          {selected ? <p className="truncate text-100 font-medium text-accent">{selected.name}</p> : null}
        </div>
        {recipes.length === 0 ? (
          <p className="mt-2 text-100 text-ink-3">菜谱库是空的</p>
        ) : (
          <ul className="-mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1 lg:flex-wrap lg:overflow-x-visible">
            {recipes.map((recipe) => (
              <li key={recipe.id} className="shrink-0">
                <button
                  type="button"
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData('text/recipe-id', String(recipe.id));
                    setSelected(recipe);
                  }}
                  onClick={() => setSelected(selected?.id === recipe.id ? null : recipe)}
                  className={cn(
                    'flex min-h-9 items-center gap-1.5 rounded-pill px-3 text-100 font-medium transition-colors duration-fast',
                    selected?.id === recipe.id ? 'bg-accent-2/10 text-accent' : 'bg-canvas text-ink-2 hover:bg-line',
                  )}
                >
                  <UtensilsCrossed className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  {recipe.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {loading ? (
        <Card className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </Card>
      ) : error ? (
        <InlineNote tone="warning">计划读不出来（{error}）</InlineNote>
      ) : (
        <>
          {/* ---------- 移动端：星期 pill + 单日 4 餐 ---------- */}
          <Card className="lg:hidden">
            <div className="flex gap-1" role="tablist" aria-label="星期">
              {days.map((date) => {
                const active = date === activeDate;
                const isToday = date === today;
                return (
                  <button
                    key={date}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveDate(date)}
                    className={cn(
                      'flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-pill px-1 text-100 transition-colors duration-fast',
                      active ? 'bg-ink text-canvas' : 'bg-canvas text-ink-2 hover:bg-line',
                    )}
                  >
                    <span className={cn('font-semibold', isToday && !active && 'text-accent')}>
                      周{weekdayLabel(date)}
                    </span>
                    <span className="tnum text-75 opacity-70">{date.slice(8)}</span>
                  </button>
                );
              })}
            </div>

            <p className="mt-2 text-100 text-ink-3">{relativeDayLabel(activeDate)}</p>

            <ul className="mt-1 divide-y divide-line-soft">
              {MEAL_TYPES.map((mealType) => {
                const entry = entryAt(activeDate, mealType);
                const cellKey = `${activeDate}-${mealType}`;
                return (
                  <li key={mealType}>
                    <div
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        const id = Number(event.dataTransfer.getData('text/recipe-id'));
                        const recipe = recipes.find((r) => r.id === id) ?? selected;
                        if (recipe) void assign(activeDate, mealType, recipe);
                      }}
                      className="flex min-h-14 items-center gap-3 py-2"
                    >
                      <span className="w-10 shrink-0 text-100 text-ink-3">{MEAL_TYPE_LABELS[mealType]}</span>
                      <button
                        type="button"
                        onClick={() => onCellClick(activeDate, mealType)}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left"
                        aria-label={`${MEAL_TYPE_LABELS[mealType]} ${entry?.recipeName ?? '未排'}`}
                      >
                        {busyCell === cellKey ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-3" aria-hidden />
                        ) : entry && entry.recipeId != null ? (
                          <span className="truncate text-200 font-medium text-ink">{entry.recipeName ?? '已排'}</span>
                        ) : (
                          <span className="flex items-center gap-1 text-100 text-ink-3">
                            <Plus className="h-3.5 w-3.5" aria-hidden />未排
                          </span>
                        )}
                      </button>
                      {entry && entry.recipeId != null ? (
                        <button
                          type="button"
                          aria-label="清空该餐"
                          disabled={busyCell === cellKey}
                          onClick={() => void clearCell(activeDate, mealType)}
                          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink-3 hover:text-danger"
                        >
                          <X className="h-4 w-4" aria-hidden />
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>

          {/* ---------- 桌面端：7 列周网格 ---------- */}
          <Card className="hidden lg:block">
            <div className="grid grid-cols-7 gap-2">
              {days.map((date) => (
                <div key={date} className="rounded-md bg-canvas p-2">
                  <p className="mb-1 text-center text-100 font-semibold text-ink-2">周{weekdayLabel(date)}</p>
                  <p
                    className={cn(
                      'mb-2 text-center text-75',
                      date === today ? 'font-semibold text-accent' : 'text-ink-3',
                    )}
                  >
                    {date === today ? '今天' : `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`}
                  </p>
                  <ul className="space-y-1.5">
                    {MEAL_TYPES.map((mealType) => {
                      const entry = entryAt(date, mealType);
                      const cellKey = `${date}-${mealType}`;
                      return (
                        <li key={mealType}>
                          <div
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={(event) => {
                              event.preventDefault();
                              const id = Number(event.dataTransfer.getData('text/recipe-id'));
                              const recipe = recipes.find((r) => r.id === id) ?? selected;
                              if (recipe) void assign(date, mealType, recipe);
                            }}
                            onClick={() => onCellClick(date, mealType)}
                            className={cn(
                              'min-h-tap cursor-pointer rounded-md border border-dashed border-line p-1.5 text-100 transition-colors duration-fast',
                              selected ? 'bg-accent-2/5 hover:bg-accent-2/10' : 'bg-card hover:bg-canvas',
                            )}
                          >
                            <p className="text-ink-3">{MEAL_TYPE_LABELS[mealType]}</p>
                            {entry && entry.recipeId != null ? (
                              <div className="flex items-start justify-between gap-1">
                                <span className="min-w-0 flex-1 truncate font-medium text-ink">
                                  {entry.recipeName ?? '已排'}
                                </span>
                                <button
                                  type="button"
                                  aria-label="清空该餐"
                                  disabled={busyCell === cellKey}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void clearCell(date, mealType);
                                  }}
                                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-3 hover:text-danger"
                                >
                                  <X className="h-3 w-3" aria-hidden />
                                </button>
                              </div>
                            ) : busyCell === cellKey ? (
                              <Loader2 className="h-3 w-3 animate-spin text-ink-3" aria-hidden />
                            ) : (
                              <span className="flex items-center gap-1 text-ink-3">
                                <Plus className="h-3 w-3" aria-hidden />空
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}

      {/* ---------- 就地选菜 ---------- */}
      {pickTarget ? (
        <Card>
          <div className="flex items-center justify-between gap-2">
            <p className="text-200 font-semibold text-ink">
              为 {relativeDayLabel(pickTarget.date)}
              {MEAL_TYPE_LABELS[pickTarget.mealType]} 选一道菜
            </p>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => setPickTarget(null)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-pill text-ink-3 hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          {recipes.length === 0 ? (
            <p className="mt-2 text-100 text-ink-3">菜谱库是空的</p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {recipes.map((recipe) => (
                <li key={recipe.id}>
                  <button
                    type="button"
                    onClick={() => void assign(pickTarget.date, pickTarget.mealType, recipe)}
                    className="min-h-9 rounded-pill bg-canvas px-3 text-100 font-medium text-ink-2 hover:bg-line"
                  >
                    {recipe.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  );
}