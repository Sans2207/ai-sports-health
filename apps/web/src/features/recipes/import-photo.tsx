'use client';

/**
 * 识别一餐并记录：输入（拍照/选图）→ 预览核对 → 记入饮食日志
 *
 * 注意：这条链路**不创建菜谱**，最终写入的是 `POST /api/meal-logs`（饮食日志）。
 *
 * 关键约定：
 *  - 识别结果不落库，确认后才记入饮食日志
 *  - 每条都给出「置信度百分比」；低于阈值红色 + 警告图标
 *  - 未匹配到食材库的，提供「一键创建食材 / 加为别名」入口
 */

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  GripVertical,
  ImageIcon,
  Loader2,
  PlusCircle,
  RotateCcw,
  Tag,
  UtensilsCrossed,
} from 'lucide-react';
import { MEAL_TYPES, MEAL_TYPE_LABELS } from '@ash/core/domain/index';
import { nutritionForGrams } from '@ash/core/nutrition/index';
import type { MealType } from '@ash/core/domain/index';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Field,
  InlineNote,
  Input,
  MetaRow,
  NumberInput,
  toast,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

/* ----------------------------- 类型 ----------------------------- */

type Step = 'idle' | 'loading' | 'parse' | 'review' | 'done';

interface Dish {
  /** 前端行 id（后端不返回，便于编辑/排序） */
  key: string;
  name: string;
  matchedFoodId: number | null;
  matchedFrom: 'local' | 'off' | 'ai';
  confidence: 'confirmed' | 'ai_estimated';
  grams: number | null;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  portionNote: string | null;
}

interface PhotoPayload {
  data: {
    notice: string;
    dishes: Array<{
      name: string;
      matchedFoodId: number | null;
      matchedFrom: 'local' | 'off' | 'ai';
      confidence: 'confirmed' | 'ai_estimated';
      estimatedGrams: number | null;
      nutrition: { kcal: number | null; protein: number | null; fat: number | null; carbs: number | null };
      portionNote: string | null;
    }>;
  };
}

interface FoodListPayload {
  data: Array<{ id: number; name: string; aliases: string[]; nutrition: { kcal100g: number | null; protein100g: number | null; fat100g: number | null; carbs100g: number | null } }>;
  total: number;
}

/** 低于这个置信度就标红提醒（规格 §4.9.5：低于阈值红色 + 警告图标） */
const CONFIDENCE_THRESHOLD = 70;

let photoSeq = 0;
function nextPhotoKey(): string {
  photoSeq += 1;
  return `dish-${photoSeq}`;
}

/**
 * 置信度百分比。
 * 接口返回的是「来源 + 是否 AI 估算」两档定性信息，这里映射成一个便于比较的百分比：
 *  已匹配自有食材库 = 95，联网检索命中 = 80，AI 估算 = 55。
 */
function confidencePercent(dish: Pick<Dish, 'matchedFrom' | 'matchedFoodId' | 'confidence'>): number {
  if (dish.matchedFoodId != null && dish.matchedFrom === 'local') return 95;
  if (dish.matchedFrom === 'off') return 80;
  if (dish.confidence === 'confirmed') return 85;
  return 55;
}

/* ----------------------------- 组件 ----------------------------- */

export function RecipeImportPhoto() {
  const [step, setStep] = React.useState<Step>('idle');
  const [preview, setPreview] = React.useState<string | null>(null);
  const [fileName, setFileName] = React.useState<string>('');
  const [dishes, setDishes] = React.useState<Dish[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [mealType, setMealType] = React.useState<MealType>('lunch');
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [loggedCount, setLoggedCount] = React.useState(0);
  const dragIndex = React.useRef<number | null>(null);

  function reset() {
    setStep('idle');
    setPreview(null);
    setFileName('');
    setDishes([]);
    setError(null);
    setLoggedCount(0);
  }

  async function recognize(file: File) {
    setError(null);
    setDishes([]);
    setStep('loading');

    const form = new FormData();
    form.append('image', file);

    let response: Response;
    try {
      response = await fetch('/api/recipes/import/photo', { method: 'POST', body: form });
    } catch {
      setError('图片上传失败');
      setStep('idle');
      return;
    }

    const payload = (await response.json().catch(() => null)) as PhotoPayload | { error: { message: string } } | null;
    if (!response.ok || !payload || 'error' in payload) {
      const message =
        payload && typeof payload === 'object' && 'error' in payload ? payload.error.message : `识别失败（${response.status}）`;
      setError(message);
      setStep('idle');
      return;
    }

    const list: Dish[] = payload.data.dishes.map((d) => ({
      key: nextPhotoKey(),
      name: d.name,
      matchedFoodId: d.matchedFoodId,
      matchedFrom: d.matchedFrom,
      confidence: d.confidence,
      grams: d.estimatedGrams,
      kcal: d.nutrition.kcal,
      protein: d.nutrition.protein,
      fat: d.nutrition.fat,
      carbs: d.nutrition.carbs,
      portionNote: d.portionNote,
    }));

    setDishes(list);
    setStep('parse');
  }

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(file);
    });
    void recognize(file);
  }

  function patch(key: string, changes: Partial<Dish>) {
    setDishes((prev) => prev.map((d) => (d.key === key ? { ...d, ...changes } : d)));
  }

  /** 改克重后按每 100g 重算营养（调用 @ash/core，页面不重写公式） */
  function changeGrams(dish: Dish, grams: number) {
    if (dish.matchedFoodId == null) {
      patch(dish.key, { grams });
      return;
    }
    patch(dish.key, { grams, ...recalcFromGrams(dish, grams) });
  }

  async function createFood(dish: Dish) {
    const grams = dish.grams ?? 100;
    const per100 = per100gOf(dish, grams);
    setBusyKey(dish.key);
    const result = await fetchJson<{ data: { id: number; name: string } }>('/api/foods', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        name: dish.name,
        kcal100g: per100.calories,
        protein100g: per100.proteinContent,
        fat100g: per100.fatContent,
        carbs100g: per100.carbohydrateContent,
        aliases: [],
        source: dish.matchedFrom === 'ai' ? 'ai_estimated' : 'off',
        confidence: dish.matchedFrom === 'ai' ? 'ai_estimated' : 'confirmed',
      }),
    });
    setBusyKey(null);
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    patch(dish.key, { matchedFoodId: result.data.id, matchedFrom: 'local', confidence: 'ai_estimated' });
    setError(null);
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 1. 输入 ---------- */}
      <Card>
        <CardHeader
          title="识别一餐并记录"
          action={
            step !== 'idle' && step !== 'loading' ? (
              <Button variant="ghost" size="sm" onClick={reset}>
                <RotateCcw className="h-4 w-4" aria-hidden />
                重来
              </Button>
            ) : null
          }
        />
        <div className="flex flex-wrap items-center gap-4">
          <label className="surface-2 flex min-h-tap cursor-pointer items-center gap-2 px-4 py-3 text-200 font-medium text-ink">
            <Camera className="h-5 w-5 text-accent" strokeWidth={1.5} aria-hidden />
            拍照 / 选择图片
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handleFile} />
          </label>
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="待识别的照片" className="h-20 w-20 rounded-md object-cover shadow-1" />
          ) : (
            <span className="flex h-20 w-20 items-center justify-center rounded-md bg-canvas text-ink-3" aria-hidden>
              <ImageIcon className="h-5 w-5" strokeWidth={1.5} />
            </span>
          )}
          {fileName ? <MetaRow items={[fileName]} /> : null}
        </div>

        {step === 'loading' ? (
          <p className="mt-3 flex items-center gap-1.5 text-100 text-ink-3">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            正在识别
          </p>
        ) : null}
      </Card>

      {error ? <InlineNote tone="danger">{error}</InlineNote> : null}

      {/* ---------- 2. 预览核对 ---------- */}
      {step === 'parse' ? (
        <Card>
          <CardHeader title="逐条核对" badge={<Badge tone="neutral">{dishes.length} 条</Badge>} />
          <ul className="space-y-3">
            {dishes.map((dish) => (
              <li key={dish.key} className="rounded-md bg-canvas p-3">
                <DishEditor
                  dish={dish}
                  busy={busyKey === dish.key}
                  onPatch={(changes) => patch(dish.key, changes)}
                  onGrams={(grams) => changeGrams(dish, grams)}
                  onCreate={() => void createFood(dish)}
                />
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => setStep('review')}>
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              核对完成
            </Button>
          </div>
        </Card>
      ) : null}

      {/* ---------- REVIEW ---------- */}
      {step === 'review' ? (
        <section className="space-y-4">
          <Card>
            <CardHeader
              title="记入饮食日志"
              action={
                <select
                  value={mealType}
                  onChange={(e) => setMealType(e.target.value as MealType)}
                  className="h-9 rounded-md bg-canvas px-2 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                  aria-label="选择餐次"
                >
                  {MEAL_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {MEAL_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
              }
            />

            <ul className="space-y-2">
              {dishes.map((dish, index) => {
                const percent = confidencePercent(dish);
                const low = percent < CONFIDENCE_THRESHOLD;
                return (
                  <li
                    key={dish.key}
                    draggable
                    onDragStart={() => {
                      dragIndex.current = index;
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      const from = dragIndex.current;
                      dragIndex.current = null;
                      if (from == null || from === index) return;
                      setDishes((prev) => {
                        const next = [...prev];
                        const [moved] = next.splice(from, 1);
                        if (moved) next.splice(index, 0, moved);
                        return next;
                      });
                    }}
                    className="flex items-center gap-3 rounded-md bg-canvas px-3 py-2.5"
                  >
                    <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-ink-3" strokeWidth={1.5} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-200 font-medium text-ink">
                        {dish.name}
                        {low ? (
                          <Badge tone="danger">
                            <AlertTriangle className="mr-1 h-3 w-3" aria-hidden />
                            {percent}% 待确认
                          </Badge>
                        ) : (
                          <Badge tone="intake">{percent}%</Badge>
                        )}
                      </p>
                      <MetaRow items={[dish.grams != null ? `${dish.grams} 克` : '份量未知', dish.portionNote]} />
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="上移"
                        disabled={index === 0}
                        onClick={() =>
                          setDishes((prev) => {
                            if (index === 0) return prev;
                            const next = [...prev];
                            const a = next[index - 1];
                            const b = next[index];
                            if (a === undefined || b === undefined) return prev;
                            next[index - 1] = b;
                            next[index] = a;
                            return next;
                          })
                        }
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="下移"
                        disabled={index === dishes.length - 1}
                        onClick={() =>
                          setDishes((prev) => {
                            if (index === prev.length - 1) return prev;
                            const next = [...prev];
                            const a = next[index];
                            const b = next[index + 1];
                            if (a === undefined || b === undefined) return prev;
                            next[index] = b;
                            next[index + 1] = a;
                            return next;
                          })
                        }
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setStep('parse')}>
                返回逐条核对
              </Button>
              <Button
                onClick={() =>
                  void (async () => {
                    setBusyKey('logging');
                    let ok = 0;
                    for (const dish of dishes) {
                      if (dish.matchedFoodId == null) continue;
                      const result = await fetchJson<{ data: { id: number } }>('/api/meal-logs', {
                        method: 'POST',
                        headers: { 'Idempotency-Key': newIdempotencyKey() },
                        body: JSON.stringify({
                          mealType,
                          foodId: dish.matchedFoodId,
                          grams: dish.grams ?? 100,
                          source: 'photo',
                          note: dish.name,
                        }),
                      });
                      if (!('error' in result)) ok += 1;
                    }
                    setBusyKey(null);
                    setLoggedCount(ok);
                    if (ok === 0) {
                      setError('没有可记入的条目');
                      return;
                    }
                    setError(null);
                    setStep('done');
                  })()
                }
                disabled={busyKey === 'logging'}
              >
                {busyKey === 'logging' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <UtensilsCrossed className="h-4 w-4" aria-hidden />
                )}
                记入{MEAL_TYPE_LABELS[mealType]}
              </Button>
            </div>
          </Card>
        </section>
      ) : null}

      {/* ---------- DONE ---------- */}
      {step === 'done' ? (
        <Card>
          <CardHeader title="已记入饮食日志" badge={<Badge tone="intake">{loggedCount} 条</Badge>} />
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href="/nutrition">查看今日饮食</Link>
            </Button>
            <Button variant="outline" onClick={reset}>
              再记一餐
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

/* --------------------------- 单条编辑器 --------------------------- */

function DishEditor({
  dish,
  busy,
  onPatch,
  onGrams,
  onCreate,
}: {
  dish: Dish;
  busy: boolean;
  onPatch: (changes: Partial<Dish>) => void;
  onGrams: (grams: number) => void;
  onCreate: () => void;
}) {
  const [aliasQuery, setAliasQuery] = React.useState('');
  const [aliasOptions, setAliasOptions] = React.useState<FoodListPayload['data']>([]);

  const percent = confidencePercent(dish);
  const low = percent < CONFIDENCE_THRESHOLD;
  const unmatched = dish.matchedFoodId == null;

  async function searchFoods(keyword: string) {
    setAliasQuery(keyword);
    if (!keyword.trim()) {
      setAliasOptions([]);
      return;
    }
    const result = await fetchJson<FoodListPayload>(`/api/foods?q=${encodeURIComponent(keyword.trim())}&pageSize=8`);
    if (!('error' in result)) setAliasOptions(result.data);
  }

  async function addAlias(food: FoodListPayload['data'][number]) {
    const result = await fetchJson<{ data: { name: string } }>(`/api/foods/${food.id}`, {
      method: 'PUT',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ aliases: [...new Set([...food.aliases, dish.name])] }),
    });
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    onPatch({ matchedFoodId: food.id, matchedFrom: 'local' });
    toast.success(`已把「${dish.name}」加为「${food.name}」的别名`);
    setAliasOptions([]);
    setAliasQuery('');
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-64"
          value={dish.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          aria-label="菜名"
        />
        {low ? (
          <Badge tone="danger">
            <AlertTriangle className="mr-1 h-3 w-3" aria-hidden />
            置信度 {percent}%
          </Badge>
        ) : (
          <Badge tone="intake">置信度 {percent}%</Badge>
        )}
        {unmatched ? <Badge tone="kcal">未匹配食材库</Badge> : <Badge tone="neutral">已匹配</Badge>}
      </div>

      <MetaRow
        items={[
          dish.matchedFrom === 'local' ? '自有食材库' : dish.matchedFrom === 'off' ? '联网检索' : 'AI 估算',
          dish.portionNote,
        ]}
      />

      {low ? (
        <InlineNote tone="danger">
          <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden />
          置信度偏低，份量与营养可能不准
        </InlineNote>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Field label="克重">
          <NumberInput value={dish.grams ?? ''} onChange={(e) => onGrams(Number(e.target.value) || 0)} />
        </Field>
        <Field label="热量（千卡）">
          <NumberInput value={dish.kcal ?? ''} onChange={(e) => onPatch({ kcal: Number(e.target.value) })} />
        </Field>
        <Field label="蛋白质（克）">
          <NumberInput value={dish.protein ?? ''} onChange={(e) => onPatch({ protein: Number(e.target.value) })} />
        </Field>
        <Field label="脂肪（克）">
          <NumberInput value={dish.fat ?? ''} onChange={(e) => onPatch({ fat: Number(e.target.value) })} />
        </Field>
        <Field label="碳水（克）">
          <NumberInput value={dish.carbs ?? ''} onChange={(e) => onPatch({ carbs: Number(e.target.value) })} />
        </Field>
      </div>

      {unmatched ? (
        <div className="rounded-md bg-card p-3">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onCreate} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <PlusCircle className="h-4 w-4" aria-hidden />}
              一键创建「{dish.name}」
            </Button>
          </div>

          <div className="mt-3">
            <span className="flex h-9 items-center gap-2 rounded-md bg-canvas px-3 shadow-[inset_0_0_0_1px_var(--c-line)]">
              <Tag className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
              <input
                value={aliasQuery}
                onChange={(e) => void searchFoods(e.target.value)}
                placeholder="搜索食材"
                className="h-full w-full bg-transparent text-200 text-ink outline-none placeholder:text-ink-3"
                aria-label="搜索已有食材以添加别名"
              />
            </span>
            {aliasOptions.length > 0 ? (
              <ul className="mt-2 divide-y divide-line">
                {aliasOptions.map((food) => (
                  <li key={food.id}>
                    <button
                      type="button"
                      onClick={() => void addAlias(food)}
                      className="flex min-h-tap w-full items-center justify-between gap-3 rounded-md px-2 text-left text-200 text-ink hover:bg-canvas"
                    >
                      <span>{food.name}</span>
                      <span className="text-100 text-ink-3">{food.nutrition.kcal100g ?? '--'} 千卡/100克</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 由「克重 + 该克重的营养」反推每 100g，用于一键创建食材 */
function per100gOf(dish: Dish, grams: number) {
  const safeGrams = grams > 0 ? grams : 100;
  const factor = 100 / safeGrams;
  return {
    calories: Math.round((dish.kcal ?? 0) * factor),
    proteinContent: Math.round((dish.protein ?? 0) * factor * 10) / 10,
    fatContent: Math.round((dish.fat ?? 0) * factor * 10) / 10,
    carbohydrateContent: Math.round((dish.carbs ?? 0) * factor * 10) / 10,
  };
}

/** 按克重重算营养（core 口径，主要用于改克重后的同步） */
function recalcFromGrams(dish: Dish, grams: number) {
  const per100 = per100gOf(dish, dish.grams ?? grams);
  const n = nutritionForGrams(per100, grams);
  return {
    kcal: Math.round(n.calories),
    protein: Math.round(n.proteinContent * 10) / 10,
    fat: Math.round(n.fatContent * 10) / 10,
    carbs: Math.round(n.carbohydrateContent * 10) / 10,
  };
}
