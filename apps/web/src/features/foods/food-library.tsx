'use client';

/**
 * 食材库 · 模板 B
 *
 *  - 顶部分段控件 `食材库 / 冰箱库存`（与 `/pantry` 共用 `FoodSegmented`）
 *  - 搜索一行 + 分类 pill + 行式列表（名称 · 每 100g 热量 · chevron）
 *  - 行展开：营养表 / 别名 / 份量换算 / 编辑 / 删除；右上「新建」打开表单
 */

import * as React from 'react';
import { ChevronRight, Loader2, Pencil, Plus, Save, Scale, Search, Tag, Trash2, UtensilsCrossed, X } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  MetaRow,
  NumberInput,
  Skeleton,
  cn,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { FoodSegmented } from './food-segmented';
import { PRESET_UNITS, parseAliasText, unitNameOf, type FoodDraft, type FoodItem } from './food-constants';
import { NutrientPanel } from './nutrient-panel';

interface ListPayload {
  data: FoodItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 输入即搜的防抖窗口（毫秒）：够快得像"没停顿"，又不至于每个字母都打一次接口 */
const SEARCH_DEBOUNCE_MS = 300;

/** 已提交的检索条件（用于判断"值没变就别重复发请求"） */
interface AppliedSearch {
  q: string;
  category: string;
}

export function FoodLibrary({
  initialFoods,
  dataSource,
  initialQuery = '',
  initialCategory = '',
}: {
  initialFoods: FoodItem[];
  dataSource: string;
  /** 从 URL `?q=` 带进来的首个关键词（服务端读 searchParams，保证分享链接一打开就是搜索结果） */
  initialQuery?: string;
  /** 从 URL `?category=` 带进来的首个分类 */
  initialCategory?: string;
}) {
  const [query, setQuery] = React.useState(initialQuery);
  const [category, setCategory] = React.useState(initialCategory);
  const [categories, setCategories] = React.useState<string[]>([]);
  const [foods, setFoods] = React.useState<FoodItem[]>(initialFoods);
  const [total, setTotal] = React.useState<number>(initialFoods.length);
  /*
   * 2026-11-02 修 bug：初值从 `false` 改成「非演示模式就是 true」。
   *
   * 原因：`/foods` 是服务端组件，数据库模式下它只把 `initialFoods = []` 递下来
   * （`initialFoods` 只有演示模式才有内容），而首帧 `loading` 又是 false，
   * 于是每**一次冷加载**都会先渲染成「食材库还是空的」空态，
   * 等 effect 里的 `reload()` 跑完才变成列表 —— 用户看到的是"空库闪一下才有东西"，
   * 会以为数据丢了。`Invoke-WebRequest http://localhost:5000/foods` 的 HTML 里
   * 能直接 grep 到那句空态文案，可复现。
   *
   * 改成按 `dataSource` 决定初值：只要不是演示模式，我们就**知道**还要去拉一次，
   * 那么首帧就应该和"正在加载"一致（骨架屏），而不是"加载完了但是空的"。
   * 演示模式不需要发请求，所以仍然是 false。这样这条路径上不再有"假空态"。
   */
  const [loading, setLoading] = React.useState(dataSource !== 'demo');
  const [error, setError] = React.useState<string | null>(null);
  const [expandedId, setExpandedId] = React.useState<number | null>(null);

  // 编辑 / 新建
  const [editing, setEditing] = React.useState<FoodItem | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  // 演示模式下 initialFoods 已是演示数据；其它情况从接口拉
  const [loadedOnce, setLoadedOnce] = React.useState(dataSource === 'demo');

  /**
   * 请求票据：只有"最新一次"请求的结果才允许写进 state。
   * 输入即搜之后，连打三个字母会并发三个请求，慢的那个后返回会把新结果盖掉
   * （经典的 out-of-order response）。
   */
  const reqSeq = React.useRef(0);
  /** 已经提交给接口的检索条件 —— 用来判断"值没变就不用再发一次" */
  const appliedRef = React.useRef<AppliedSearch>({
    q: initialQuery.trim(),
    category: initialCategory,
  });
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = React.useCallback(async (keyword: string, onlyCategory: string) => {
    const ticket = ++reqSeq.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ q: keyword, pageSize: '50' });
    if (onlyCategory) params.set('category', onlyCategory);
    const result = await fetchJson<ListPayload>(`/api/foods?${params.toString()}`);
    // 过期响应：直接丢弃，既不写数据也不关 loading（新的那次会关）
    if (ticket !== reqSeq.current) return;
    if ('error' in result) {
      setError(result.error.message);
    } else {
      setFoods(result.data);
      setTotal(result.total);
    }
    setLoading(false);
    setLoadedOnce(true);
  }, []);

  /**
   * 把当前检索条件写进地址栏（可分享、可后退）。
   *
   * 用原生 `history.pushState/replaceState` 而不是 `router.replace`：
   *  · 本页是 force-dynamic，`router.replace` 每次都会触发一次 RSC 往返
   *    —— 打字时每 300ms 打一次服务端，纯浪费；
   *  · Next 16 明确支持原生 History API 并与自身路由同步
   *    （apps/web/node_modules/next/dist/docs .../04-linking-and-navigating.md「Native History API」）。
   *
   * mode 的取舍：连续打字用 replace（不在历史里堆几十条），
   * 按回车/点分类用 push（这是"用户主动发起的一次检索"，应当能后退回去）。
   */
  const syncUrl = React.useCallback((keyword: string, onlyCategory: string, mode: 'push' | 'replace') => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    if (keyword) params.set('q', keyword);
    if (onlyCategory) params.set('category', onlyCategory);
    const search = params.toString();
    const url = `${window.location.pathname}${search ? `?${search}` : ''}`;
    window.history[mode === 'push' ? 'pushState' : 'replaceState']({ q: keyword, category: onlyCategory }, '', url);
  }, []);

  /** 提交一次检索：同步地址栏 + 发请求（debounce / 回车 / 点分类 都走这里） */
  const commitSearch = React.useCallback(
    (keyword: string, onlyCategory: string, mode: 'push' | 'replace') => {
      const q = keyword.trim();
      appliedRef.current = { q, category: onlyCategory };
      syncUrl(q, onlyCategory, mode);
      void reload(q, onlyCategory);
    },
    [reload, syncUrl],
  );

  // 首屏：真实数据源从接口拉；URL 带了 q/category 时按它拉（分享链接直接出结果）
  React.useEffect(() => {
    if (!loadedOnce) void reload(initialQuery.trim(), initialCategory);
    else if (initialQuery.trim() || initialCategory) void reload(initialQuery.trim(), initialCategory);
  }, [loadedOnce, reload, initialQuery, initialCategory]);

  /**
   * 输入即搜：停止输入 SEARCH_DEBOUNCE_MS 后自动检索。
   * 值没变（含"刚被 popstate 写回来"的情况）就不发请求，避免自激循环。
   */
  React.useEffect(() => {
    const q = query.trim();
    if (q === appliedRef.current.q && category === appliedRef.current.category) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      commitSearch(query, category, 'replace');
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, category, commitSearch]);

  // 卸载时清掉挂起的定时器
  React.useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  // 浏览器前进/后退：地址栏是唯一真相，按它恢复输入框与列表
  React.useEffect(() => {
    function onPopState() {
      const params = new URLSearchParams(window.location.search);
      const q = params.get('q') ?? '';
      const onlyCategory = params.get('category') ?? '';
      appliedRef.current = { q: q.trim(), category: onlyCategory };
      setQuery(q);
      setCategory(onlyCategory);
      void reload(q.trim(), onlyCategory);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [reload]);

  // 分类清单只拉一次，用于筛选下拉
  React.useEffect(() => {
    if (dataSource === 'demo') return;
    void (async () => {
      const result = await fetchJson<{ data: string[] }>('/api/foods/categories');
      if (!('error' in result)) setCategories(result.data);
    })();
  }, [dataSource]);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    // 回车 = 立即检索（不等防抖），并压一条历史，方便后退回上一个关键词
    if (debounceRef.current) clearTimeout(debounceRef.current);
    commitSearch(query, category, 'push');
  }

  async function remove(food: FoodItem) {
    if (!window.confirm(`确定删除「${food.name}」吗？`)) return;
    setBusy(true);
    const result = await fetchJson<{ data: { message: string } }>(`/api/foods/${food.id}`, { method: 'DELETE' });
    setBusy(false);
    if ('error' in result) {
      setFeedback({ tone: 'danger', text: result.error.message });
      return;
    }
    setFoods((prev) => prev.filter((item) => item.id !== food.id));
    setTotal((n) => Math.max(0, n - 1));
    setFeedback({ tone: 'success', text: result.data.message });
  }

  const showEditor = creating || editing !== null;

  return (
    <div className="space-y-3 lg:space-y-4">
      <FoodSegmented active="foods" />

      {/* ---------- 搜索 + 新建 ---------- */}
      <div className="flex items-center gap-2">
        <form
          className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-pill bg-card px-3 shadow-1"
          onSubmit={submitSearch}
        >
          <Search className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜食材"
            className="h-full w-full bg-transparent text-200 text-ink outline-none placeholder:text-ink-3"
            aria-label="搜索食材"
          />
        </form>
        <Button
          size="sm"
          className="shrink-0"
          onClick={() => {
            setEditing(null);
            setCreating(true);
            setFeedback(null);
          }}
        >
          <Plus className="h-4 w-4" aria-hidden />
          新建
        </Button>
      </div>

      {/* ---------- 分类 pill ---------- */}
      {categories.length > 0 ? (
        <div
          className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-wrap lg:overflow-x-visible lg:px-0"
          role="tablist"
          aria-label="分类筛选"
        >
          {['', ...categories].map((name) => (
            <button
              key={name || 'all'}
              type="button"
              role="tab"
              aria-selected={category === name}
              onClick={() => {
                setCategory(name);
                if (debounceRef.current) clearTimeout(debounceRef.current);
                commitSearch(query, name, 'replace');
              }}
              className={
                'min-h-9 shrink-0 rounded-pill px-3 text-100 font-medium transition-colors duration-fast ' +
                (category === name ? 'bg-ink text-canvas' : 'bg-card text-ink-2 shadow-1 hover:bg-canvas')
              }
            >
              {name || '全部'}
            </button>
          ))}
        </div>
      ) : null}

      {feedback && feedback.tone === 'danger' ? (
        <InlineNote tone="danger">{feedback.text}</InlineNote>
      ) : null}

      {showEditor ? (
        <FoodEditor
          key={editing ? `edit-${editing.id}` : 'create'}
          food={editing}
          busy={busy}
          onCancel={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={(saved, mode) => {
            setBusy(false);
            setCreating(false);
            setEditing(null);
            setFeedback(null);
            setFoods((prev) => {
              const rest = prev.filter((item) => item.id !== saved.id);
              return mode === 'create' ? [saved, ...rest] : [saved, ...rest];
            });
            if (mode === 'create') setTotal((n) => n + 1);
          }}
          onError={(message) => {
            setBusy(false);
            setFeedback({ tone: 'danger', text: message });
          }}
          onBusy={() => setBusy(true)}
        />
      ) : null}

      {/* ---------- 列表 ---------- */}
      {loading && !showEditor ? (
        <Card className="space-y-2 p-0">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex min-h-14 items-center gap-3 px-4">
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-12" />
            </div>
          ))}
        </Card>
      ) : error ? (
        <ErrorState what="食材列表加载失败" detail={error} onRetry={() => void reload(query.trim(), category)} />
      ) : foods.length === 0 ? (
        <EmptyState
          icon={<UtensilsCrossed className="h-7 w-7" strokeWidth={1.5} />}
          title={query ? `没有找到「${query}」` : '食材库还是空的'}
          actionLabel="新建"
          onAction={() => {
            setEditing(null);
            setCreating(true);
          }}
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-line-soft">
            {foods.map((food) => {
              const open = expandedId === food.id;
              return (
                <li key={food.id}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setExpandedId((prev) => (prev === food.id ? null : food.id))}
                    className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-fast hover:bg-canvas"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-200 font-medium text-ink">{food.name}</span>
                        {food.confidence === 'ai_estimated' ? <Badge tone="kcal">AI</Badge> : null}
                      </span>
                      <span className="mt-0.5 block truncate text-100 text-ink-3">
                        {[food.category, food.brand].filter(Boolean).join(' · ') || '未分类'}
                      </span>
                    </span>
                    <span className="tnum shrink-0 text-200 text-ink-2">
                      {food.nutrition.kcal100g ?? '--'}
                      <span className="text-100 text-ink-3"> 千卡/100g</span>
                    </span>
                    <ChevronRight
                      className={cn(
                        'h-4 w-4 shrink-0 text-ink-3 transition-transform duration-fast',
                        open && 'rotate-90',
                      )}
                      aria-hidden
                    />
                  </button>

                  {open ? (
                    <div className="border-t border-line-soft px-4 pb-3">
                      <MetaRow
                        className="pt-2"
                        items={[
                          food.aliases.length > 0 ? `别名 ${food.aliases.join('、')}` : null,
                          food.conversions.length > 0
                            ? food.conversions.map((c) => `1 ${unitNameOf(c.unitId)} ≈ ${c.grams} 克`).join('，')
                            : null,
                          food.nutrients ? '中国食物成分表' : null,
                        ]}
                      />
                      <NutrientPanel food={food} className="mt-2" />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setCreating(false);
                            setEditing(food);
                            setFeedback(null);
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                          编辑
                        </Button>
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void remove(food)}>
                          <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />
                          删除
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 新建 / 编辑表单                                                      */
/* ------------------------------------------------------------------ */

function FoodEditor({
  food,
  busy,
  onCancel,
  onSaved,
  onError,
  onBusy,
}: {
  food: FoodItem | null;
  busy: boolean;
  onCancel: () => void;
  onSaved: (saved: FoodItem, mode: 'create' | 'update') => void;
  onError: (message: string) => void;
  onBusy: () => void;
}) {
  const [draft, setDraft] = React.useState<FoodDraft>(() => ({
    name: food?.name ?? '',
    category: food?.category ?? '',
    brand: food?.brand ?? '',
    barcode: food?.barcode ?? '',
    kcal100g: food?.nutrition.kcal100g ?? 0,
    protein100g: food?.nutrition.protein100g ?? 0,
    fat100g: food?.nutrition.fat100g ?? 0,
    carbs100g: food?.nutrition.carbs100g ?? 0,
    fiber100g: food?.nutrition.fiber100g ?? null,
    sugar100g: food?.nutrition.sugar100g ?? null,
    sodium100g: food?.nutrition.sodium100g ?? null,
    aliases: food?.aliases ?? [],
    conversions: food?.conversions ?? [],
  }));
  const [aliasText, setAliasText] = React.useState((food?.aliases ?? []).join('、'));
  const [localError, setLocalError] = React.useState<string | null>(null);

  function set<K extends keyof FoodDraft>(key: K, value: FoodDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    if (!draft.name.trim()) {
      setLocalError('请填写食材名称');
      return;
    }
    setLocalError(null);
    onBusy();

    const payload = {
      name: draft.name.trim(),
      category: draft.category.trim() || null,
      brand: draft.brand.trim() || null,
      barcode: draft.barcode.trim() || null,
      kcal100g: draft.kcal100g,
      protein100g: draft.protein100g,
      fat100g: draft.fat100g,
      carbs100g: draft.carbs100g,
      fiber100g: draft.fiber100g,
      sugar100g: draft.sugar100g,
      sodium100g: draft.sodium100g,
      aliases: parseAliasText(aliasText),
      conversions: draft.conversions,
      source: 'manual',
      confidence: 'confirmed',
    };

    const result = food
      ? await fetchJson<{ data: FoodItem }>(`/api/foods/${food.id}`, {
          method: 'PUT',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify(payload),
        })
      : await fetchJson<{ data: FoodItem }>('/api/foods', {
          method: 'POST',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify(payload),
        });

    if ('error' in result) {
      onError(result.error.message);
      return;
    }
    onSaved(result.data, food ? 'update' : 'create');
  }

  function addConversion() {
    const next = PRESET_UNITS.find((u) => !draft.conversions.some((c) => c.unitId === u.id)) ?? PRESET_UNITS[0]!;
    set('conversions', [...draft.conversions, { unitId: next.id, grams: 100 }]);
  }

  return (
    <Card>
      <CardHeader
        title={food ? `编辑「${food.name}」` : '新建食材'}
        action={
          <Button variant="ghost" size="sm" onClick={onCancel} aria-label="关闭编辑器">
            <X className="h-4 w-4" aria-hidden />
          </Button>
        }
      />

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="名称">
            <Input value={draft.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="分类">
            <Input value={draft.category} onChange={(e) => set('category', e.target.value)} />
          </Field>
          <Field label="品牌（可选）">
            <Input value={draft.brand} onChange={(e) => set('brand', e.target.value)} />
          </Field>
          <Field label="条码（可选）">
            <Input value={draft.barcode} onChange={(e) => set('barcode', e.target.value)} inputMode="numeric" />
          </Field>
        </div>

        <div>
          <p className="mb-2 text-100 font-semibold text-ink-2">每 100 克营养</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="能量（千卡）">
              <NumberInput value={draft.kcal100g} onChange={(e) => set('kcal100g', Number(e.target.value))} />
            </Field>
            <Field label="蛋白质（克）">
              <NumberInput value={draft.protein100g} onChange={(e) => set('protein100g', Number(e.target.value))} />
            </Field>
            <Field label="脂肪（克）">
              <NumberInput value={draft.fat100g} onChange={(e) => set('fat100g', Number(e.target.value))} />
            </Field>
            <Field label="碳水（克）">
              <NumberInput value={draft.carbs100g} onChange={(e) => set('carbs100g', Number(e.target.value))} />
            </Field>
            <Field label="膳食纤维（克，可选）">
              <NumberInput
                value={draft.fiber100g ?? ''}
                onChange={(e) => set('fiber100g', e.target.value === '' ? null : Number(e.target.value))}
              />
            </Field>
            <Field label="糖（克，可选）">
              <NumberInput
                value={draft.sugar100g ?? ''}
                onChange={(e) => set('sugar100g', e.target.value === '' ? null : Number(e.target.value))}
              />
            </Field>
            <Field label="钠（毫克，可选）">
              <NumberInput
                value={draft.sodium100g ?? ''}
                onChange={(e) => set('sodium100g', e.target.value === '' ? null : Number(e.target.value))}
              />
            </Field>
          </div>
        </div>

        <Field label="别名">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
            <Input
              value={aliasText}
              onChange={(e) => setAliasText(e.target.value)}
              placeholder="用「、」分隔"
            />
          </div>
        </Field>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-100 font-semibold text-ink-2">常用份量换算</p>
            <Button variant="outline" size="sm" onClick={addConversion}>
              <Plus className="h-3.5 w-3.5" aria-hidden />
              添加换算
            </Button>
          </div>
          {draft.conversions.length === 0 ? null : (
            <ul className="space-y-2">
              {draft.conversions.map((conv, index) => (
                <li key={`${conv.unitId}-${index}`} className="flex items-center gap-2">
                  <Scale className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
                  <span className="text-200 text-ink-2">1</span>
                  <select
                    value={conv.unitId}
                    onChange={(e) => {
                      const next = [...draft.conversions];
                      next[index] = { ...conv, unitId: Number(e.target.value) };
                      set('conversions', next);
                    }}
                    className="h-9 rounded-md bg-canvas px-2 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                    aria-label="选择单位"
                  >
                    {PRESET_UNITS.map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.name}
                      </option>
                    ))}
                  </select>
                  <span className="text-200 text-ink-2">≈</span>
                  <NumberInput
                    className="w-24"
                    value={conv.grams}
                    onChange={(e) => {
                      const next = [...draft.conversions];
                      next[index] = { ...conv, grams: Number(e.target.value) };
                      set('conversions', next);
                    }}
                  />
                  <span className="text-200 text-ink-2">克</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="删除该换算"
                    onClick={() => set('conversions', draft.conversions.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {localError ? <InlineNote tone="danger">{localError}</InlineNote> : null}

        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
            保存
          </Button>
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            取消
          </Button>
        </div>
      </div>
    </Card>
  );
}
