'use client';

/**
 * 点菜（模板 B）
 *
 * 状态机 pending → accepted → cooking → done（含 cancelled / deferred），
 * 按钮一律来自服务端返回的 `nextStatuses`，服务端再校验一次。
 *
 * 布局：标题行（右：`点菜` 主按钮）+ 三段（待接单 / 制作中 / 已完成）+ 一张行式列表。
 * 庆祝动效只在「变已完成」时触发一次。
 */

import * as React from 'react';
import { ChefHat, Heart, Loader2, Plus, Star } from 'lucide-react';
import { DISH_REQUEST_STATUS_LABELS } from '@ash/core/domain/index';
import type { DishRequestStatus } from '@ash/core/domain/index';
import { Badge, Button, Card, EmptyState, Field, InlineNote, MetaRow, Textarea, cn } from '@ash/ui';
import type { BadgeTone } from '@ash/ui';
import { fetchJson, formatKcal, newIdempotencyKey } from '@/lib/utils';
import { getFlipState, playFlip } from '@/lib/motion/flip';
import { DishCelebration } from '@/features/dishes/dish-celebration';

export interface DishRequestView {
  id: number;
  recipeId: number | null;
  recipeName: string | null;
  description: string | null;
  status: DishRequestStatus;
  requesterId: number;
  requesterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  rating: number | null;
  review: string | null;
  createdAt: string;
  acceptedAt: string | null;
  cookingAt: string | null;
  completedAt: string | null;
  nextStatuses: DishRequestStatus[];
}

export interface DishBoardProps {
  initialItems: DishRequestView[];
  me: { id: number; name: string };
}

interface RecipeOption {
  id: number;
  name: string;
  perServingKcal: number | null;
}

const STATUS_TONE: Record<DishRequestStatus, BadgeTone> = {
  pending: 'kcal',
  accepted: 'accent',
  cooking: 'burn',
  done: 'intake',
  cancelled: 'neutral',
  deferred: 'neutral',
};

type SegmentKey = 'pending' | 'making' | 'done';

const SEGMENTS: ReadonlyArray<{ key: SegmentKey; label: string }> = [
  { key: 'pending', label: '待接单' },
  { key: 'making', label: '制作中' },
  { key: 'done', label: '已完成' },
];

function inSegment(status: DishRequestStatus, segment: SegmentKey): boolean {
  if (segment === 'pending') return status === 'pending';
  if (segment === 'making') return status === 'accepted' || status === 'cooking';
  return status === 'done';
}

function formatTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function DishBoard({ initialItems }: DishBoardProps) {
  const [items, setItems] = React.useState<DishRequestView[]>(initialItems);
  const [recipes, setRecipes] = React.useState<RecipeOption[]>([]);
  const [segment, setSegment] = React.useState<SegmentKey>('pending');
  const [composing, setComposing] = React.useState(false);
  const [mode, setMode] = React.useState<'recipe' | 'text'>('recipe');
  const [recipeId, setRecipeId] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [busyId, setBusyId] = React.useState<number | 'new' | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  // 完成庆祝：每单只喷一次
  const [celebrate, setCelebrate] = React.useState(0);
  const celebrated = React.useRef<Set<number>>(new Set());
  const [ratingDraft, setRatingDraft] = React.useState<Record<number, { rating: number; review: string }>>({});

  // 菜谱下拉：走已有的 /api/recipes 契约
  React.useEffect(() => {
    void (async () => {
      const result = await fetchJson<{ data: RecipeOption[] }>('/api/recipes?pageSize=100&sort=name');
      if ('error' in result) return;
      setRecipes(result.data.map((r) => ({ id: r.id, name: r.name, perServingKcal: r.perServingKcal })));
    })();
  }, []);

  const refresh = React.useCallback(async () => {
    const result = await fetchJson<{ data: { items: DishRequestView[] } }>('/api/dish-requests');
    if ('error' in result) return;
    setItems(result.data.items);
  }, []);

  async function create() {
    setBusyId('new');
    setFeedback(null);
    const payload = mode === 'recipe' ? { recipeId: Number(recipeId) } : { description: description.trim() };

    if (mode === 'recipe' && !recipeId) {
      setBusyId(null);
      setFeedback({ tone: 'danger', text: '先选菜谱或切到「一句话」' });
      return;
    }
    if (mode === 'text' && !description.trim()) {
      setBusyId(null);
      setFeedback({ tone: 'danger', text: '写一句想吃什么' });
      return;
    }

    const result = await fetchJson<{ data: { message: string } }>('/api/dish-requests', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify(payload),
    });
    setBusyId(null);
    if ('error' in result) {
      setFeedback({ tone: 'danger', text: result.error.message });
      return;
    }
    setFeedback({ tone: 'success', text: result.data.message });
    setRecipeId('');
    setDescription('');
    setComposing(false);
    setSegment('pending');
    await refresh();
  }

  async function changeStatus(id: number, status: DishRequestStatus) {
    setBusyId(id);
    setFeedback(null);

    // Flip：改状态会让条目在分段之间"跳"，先量旧位置，改完 DOM 再从旧位置动画过去
    const state = await getFlipState();

    const result = await fetchJson<{ data: { message: string } }>('/api/dish-requests', {
      method: 'PATCH',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ id, status }),
    });
    setBusyId(null);
    if ('error' in result) {
      setFeedback({ tone: 'danger', text: result.error.message });
      return;
    }
    setFeedback({ tone: 'success', text: result.data.message });
    // 只在「变已完成」时庆祝，且每单一次（降级时组件自己只出一行文字）
    if (status === 'done' && !celebrated.current.has(id)) {
      celebrated.current.add(id);
      setCelebrate((n) => n + 1);
      setSegment('done');
    }
    await refresh();
    playFlip(state);
  }

  async function submitRating(id: number) {
    const draft = ratingDraft[id] ?? { rating: 0, review: '' };
    if (draft.rating < 1) {
      setFeedback({ tone: 'danger', text: '先选星级（1~5 星）' });
      return;
    }
    setBusyId(id);
    const result = await fetchJson<{ data: { message: string } }>('/api/dish-requests', {
      method: 'PATCH',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ id, rating: draft.rating, review: draft.review || undefined }),
    });
    setBusyId(null);
    if ('error' in result) {
      setFeedback({ tone: 'danger', text: result.error.message });
      return;
    }
    setFeedback({ tone: 'success', text: result.data.message });
    await refresh();
  }

  const counts = React.useMemo(
    () => ({
      pending: items.filter((item) => item.status === 'pending').length,
      making: items.filter((item) => item.status === 'accepted' || item.status === 'cooking').length,
      done: items.filter((item) => item.status === 'done').length,
    }),
    [items],
  );

  const visible = items.filter((item) => inSegment(item.status, segment));
  const rest = items.filter((item) => item.status === 'cancelled' || item.status === 'deferred');

  return (
    <div className="space-y-3 lg:space-y-4">
      <DishCelebration trigger={celebrate} />

      {/* ---------- 标题行 ---------- */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-4">
          <span className="flex items-baseline gap-1.5">
            <span className="tnum text-400 font-semibold text-ink">{counts.pending}</span>
            <span className="text-100 text-ink-3">待接单</span>
          </span>
          <span className="flex items-baseline gap-1.5">
            <span className="tnum text-400 font-semibold text-ink">{counts.making}</span>
            <span className="text-100 text-ink-3">制作中</span>
          </span>
        </div>
        <Button size="sm" className="shrink-0" onClick={() => setComposing((v) => !v)}>
          {composing ? null : <Plus className="h-4 w-4" aria-hidden />}
          {composing ? '收起' : '点菜'}
        </Button>
      </div>

      {/* ---------- 下单一（行内表单） ---------- */}
      {composing ? (
        <Card>
          <div className="flex gap-1">
            {(
              [
                ['recipe', '从菜谱选'],
                ['text', '一句话'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setMode(key)}
                className={cn(
                  'min-h-9 rounded-pill px-3 text-100 font-medium transition-colors duration-fast',
                  mode === key ? 'bg-accent-2/10 text-accent' : 'bg-canvas text-ink-3 hover:bg-line',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-3">
            {mode === 'recipe' ? (
              <Field label="菜">
                <select
                  value={recipeId}
                  onChange={(e) => setRecipeId(e.target.value)}
                  className="h-11 w-full rounded-md bg-canvas px-3 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                  aria-label="选择菜谱"
                >
                  <option value="">{recipes.length ? '选一道菜' : '菜谱库是空的'}</option>
                  {recipes.map((recipe) => (
                    <option key={recipe.id} value={recipe.id}>
                      {recipe.name}
                      {recipe.perServingKcal ? `（${formatKcal(recipe.perServingKcal)} 千卡/份）` : ''}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="想吃什么">
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                />
              </Field>
            )}
          </div>

          <div className="mt-3">
            <Button onClick={() => void create()} disabled={busyId === 'new'}>
              {busyId === 'new' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Heart className="h-4 w-4" aria-hidden />
              )}
              下单
            </Button>
          </div>
        </Card>
      ) : null}

      {/* ---------- 分段 ---------- */}
      <div
        className="flex w-full gap-1 rounded-pill bg-card p-1 shadow-1 lg:w-fit"
        role="tablist"
        aria-label="点菜状态"
      >
        {SEGMENTS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={segment === key}
            onClick={() => setSegment(key)}
            className={cn(
              'min-h-9 flex-1 rounded-pill px-3 text-100 font-medium transition-colors duration-fast lg:flex-none lg:px-6',
              segment === key ? 'bg-canvas text-ink shadow-1' : 'text-ink-3 hover:text-ink',
            )}
          >
            {label} {counts[key]}
          </button>
        ))}
      </div>

      {feedback && feedback.tone === 'danger' ? (
        <InlineNote tone="danger">{feedback.text}</InlineNote>
      ) : null}

      {/* ---------- 行式列表 ---------- */}
      {visible.length === 0 ? (
        <EmptyState
          icon={<ChefHat className="h-7 w-7" strokeWidth={1.5} />}
          title={
            segment === 'pending' ? '没有待接单的菜' : segment === 'making' ? '没有在做的菜' : '还没有完成的菜'
          }
          description={
            segment === 'pending'
              ? '点菜后菜品会先进入待接单，做了之后再标成完成。'
              : segment === 'making'
                ? '在待接单里认领一道菜，它就会移到这一栏。'
                : '做完的菜会留在这里，方便回看这段时间吃了什么。'
          }
          actionLabel={segment === 'pending' && items.length === 0 ? '点一道' : undefined}
          onAction={segment === 'pending' && items.length === 0 ? () => setComposing(true) : undefined}
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-line-soft">
            {visible.map((item) => {
              const label = item.recipeName ?? item.description ?? '一道菜';
              const draft = ratingDraft[item.id] ?? { rating: item.rating ?? 0, review: item.review ?? '' };
              return (
                <li key={item.id} data-flip-id={`dish-${item.id}`} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-200 font-medium text-ink">
                        <span className="truncate">{label}</span>
                        {item.recipeId ? <Badge tone="neutral">菜谱</Badge> : <Badge tone="key">一句话</Badge>}
                      </p>
                      <MetaRow
                        className="mt-0.5"
                        items={[
                          `${item.requesterName} 点`,
                          item.assigneeName ? `${item.assigneeName} 做` : null,
                          formatTime(item.createdAt),
                          item.completedAt ? `完成 ${formatTime(item.completedAt)}` : null,
                        ]}
                      />
                    </div>
                    <Badge tone={STATUS_TONE[item.status]}>{DISH_REQUEST_STATUS_LABELS[item.status]}</Badge>
                  </div>

                  {/* 动作按钮单独一行，393px 下不会挤爆右侧 */}
                  {item.nextStatuses.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {item.nextStatuses.map((next) => (
                        <Button
                          key={next}
                          variant={next === 'cancelled' || next === 'deferred' ? 'outline' : 'primary'}
                          size="sm"
                          disabled={busyId === item.id}
                          onClick={() => void changeStatus(item.id, next)}
                        >
                          {busyId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                          ) : null}
                          {DISH_REQUEST_STATUS_LABELS[next]}
                        </Button>
                      ))}
                    </div>
                  ) : null}

                  {/* 已完成：评价 */}
                  {item.status === 'done' ? (
                    item.rating != null ? (
                      <div className="mt-2 rounded-md bg-canvas px-3 py-2">
                        <span className="flex items-center gap-1">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star
                              key={i}
                              className="h-4 w-4"
                              strokeWidth={1.5}
                              style={{ color: 'var(--c-kcal)' }}
                              fill={i < (item.rating ?? 0) ? 'var(--c-kcal)' : 'none'}
                              aria-hidden
                            />
                          ))}
                        </span>
                        {item.review ? <p className="mt-1 text-200 text-ink-2">{item.review}</p> : null}
                      </div>
                    ) : (
                      <div className="mt-2 space-y-2 rounded-md bg-canvas px-3 py-3">
                        <div className="flex items-center gap-1">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <button
                              key={i}
                              type="button"
                              aria-label={`${i + 1} 星`}
                              onClick={() =>
                                setRatingDraft((prev) => ({
                                  ...prev,
                                  [item.id]: { rating: i + 1, review: prev[item.id]?.review ?? '' },
                                }))
                              }
                              className="p-1"
                            >
                              <Star
                                className="h-5 w-5"
                                strokeWidth={1.5}
                                style={{ color: 'var(--c-kcal)' }}
                                fill={i < draft.rating ? 'var(--c-kcal)' : 'none'}
                                aria-hidden
                              />
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            value={draft.review}
                            onChange={(e) =>
                              setRatingDraft((prev) => ({
                                ...prev,
                                [item.id]: { rating: prev[item.id]?.rating ?? 0, review: e.target.value },
                              }))
                            }
                            placeholder="（选填）"
                            className="h-11 min-w-0 flex-1 rounded-md bg-card px-3 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                          />
                          <Button size="sm" onClick={() => void submitRating(item.id)} disabled={busyId === item.id}>
                            提交
                          </Button>
                        </div>
                      </div>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {/* ---------- 已取消 / 改天（终态，不进分段） ---------- */}
      {rest.length > 0 ? (
        <details className="rounded-lg bg-card px-4 py-3 shadow-1">
          <summary className="flex min-h-tap cursor-pointer items-center justify-between text-100 text-ink-3">
            <span>已取消 / 改天</span>
            <span className="tnum">{rest.length}</span>
          </summary>
          <ul className="mt-1 divide-y divide-line-soft">
            {rest.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0 truncate text-200 text-ink-3">{item.recipeName ?? item.description ?? '一道菜'}</span>
                <Badge tone="neutral">{DISH_REQUEST_STATUS_LABELS[item.status]}</Badge>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}