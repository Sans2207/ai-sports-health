'use client';

/**
 * 菜谱编辑器（规格 §3.3 C1 / §4.9.1 食材编辑器）
 *
 * 按「配方表」的排版来录入：原料（含准备说明）/ 用量 / 比例（自动算）/ 操作步骤，
 * 另外支持分区、比例基准、成品量、灵感来源与脚注。
 *
 *  - 用量可以填数字（`1.5` / `1/2` / `半`），也可以填「依需要」这类自由文本
 *  - 「比例」列由 @ash/core 的 computeRecipeNutrition 实时算出（烘焙比例法：基准行 = 100%）
 *  - 营养与比例一律调用 @ash/core，页面不重写公式
 *
 * 保存走 `POST /api/recipes`（服务端保存后会用同一套 core 逻辑物化营养）。
 */

import * as React from 'react';
import { AlertTriangle, GripVertical, Loader2, Plus, Save, Search, Trash2, X } from 'lucide-react';
import { RECIPE_DIFFICULTIES, RECIPE_DIFFICULTY_LABELS } from '@ash/core/domain/index';
import { computeRecipeNutrition, formatQuantity, isMetricUnitName, parseQuantity } from '@ash/core/nutrition/index';
import type { IngredientLine, IngredientRatio, NutrientKey, RecipeDifficulty } from '@ash/core/domain/index';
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
  NumberStat,
  Textarea,
  toast,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { PRESET_UNITS, parseAliasText, unitNameOf, type FoodItem } from '@/features/foods/food-constants';

interface DraftIngredient {
  key: string;
  foodId: number | null;
  foodName: string;
  /** 用量文本：数字（1.5 / 1/2 / 半）或自由文本（依需要、依口味） */
  amount: string;
  unitId: number | null;
  /** 准备说明，跟在原料名后面（如「去皮并去芯」） */
  note: string;
  /** 分区标题：菜谱表里用横线隔开的一个食材组 */
  section: string;
  /** 比例基准（烘焙比例法：这一行是 100%） */
  isRatioBase: boolean;
}

interface DraftStep {
  key: string;
  title: string;
  text: string;
  /** 关联的食材行 key：步骤会显示在对应食材行的右侧 */
  linkedKeys: string[];
}

interface DraftFootnote {
  key: string;
  marker: string;
  text: string;
}

interface FoodListPayload {
  data: FoodItem[];
  total: number;
}

/** 保存菜谱后服务端回执的自动补录结果（对应 @/lib/foods/auto-ingest 的 AutoIngestResult） */
interface AutoIngestSummary {
  linked: Array<{ name: string; matchedName: string }>;
  created: Array<{ name: string; kcal100g: number | null }>;
  skipped: Array<{ name: string; message: string }>;
}

let seq = 0;
function nextKey(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

/** 解析用量文本：能当数字就存 quantity，否则保留原文（「依需要」这类） */
function parseAmount(text: string): { quantity: number | null; amountText: string | null } {
  const parsed = parseQuantity(text);
  if (parsed != null && Number.isFinite(parsed) && parsed > 0) return { quantity: parsed, amountText: null };
  const trimmed = text.trim();
  return { quantity: null, amountText: trimmed === '' ? null : trimmed };
}

/** 比例文案：整数不带小数，否则保留一位 */
function formatRatio(percent: number): string {
  return `${Number.isInteger(percent) ? percent : percent.toFixed(1)}%`;
}

export function RecipeEditor() {
  const [name, setName] = React.useState('');
  const [servings, setServings] = React.useState(2);
  const [prepMin, setPrepMin] = React.useState(10);
  const [cookMin, setCookMin] = React.useState(15);
  const [difficulty, setDifficulty] = React.useState<RecipeDifficulty>('easy');
  const [cuisine, setCuisine] = React.useState('');
  const [tasteTags, setTasteTags] = React.useState('清淡、家常');
  const [description, setDescription] = React.useState('');
  const [yieldWeightText, setYieldWeightText] = React.useState('');
  const [attribution, setAttribution] = React.useState('');
  const [edition, setEdition] = React.useState('');

  const [ingredients, setIngredients] = React.useState<DraftIngredient[]>([
    // ⚠️ 初始行必须用**确定性**的 key，不能调 nextKey()：
    //    nextKey 依赖模块级自增计数器，服务端渐进渲染会渲染两次（seq 变 1 再变 2），
    //    客户端水合时是 1 → key 不一致 → hydration mismatch。
    //    nextKey() 只用于"用户点新增"之后（那时已在客户端，不存在跨端比对）。
    { key: 'ing-seed-1', foodId: null, foodName: '', amount: '1', unitId: 7, note: '', section: '', isRatioBase: true },
  ]);
  const [steps, setSteps] = React.useState<DraftStep[]>([
    { key: 'step-seed-1', title: '', text: '', linkedKeys: [] },
  ]);
  const [footnotes, setFootnotes] = React.useState<DraftFootnote[]>([
    { key: 'note-seed-1', marker: '', text: '' },
  ]);

  const [foodOptions, setFoodOptions] = React.useState<FoodItem[]>([]);
  const [busy, setBusy] = React.useState(false);

  // 载入食材候选（用于联想）
  React.useEffect(() => {
    void (async () => {
      const result = await fetchJson<FoodListPayload>('/api/foods?pageSize=100');
      if (!('error' in result)) setFoodOptions(result.data);
    })();
  }, []);

  const foodMap = React.useMemo(() => new Map(foodOptions.map((f) => [f.id, f])), [foodOptions]);

  /* -------- 营养与比例预览：组装 IngredientLine → core 计算 -------- */
  // 只有填了食材名或选中食材库的行才参与计算；下面靠 key 把结果映射回界面行
  const usableIngredients = ingredients.filter((ing) => ing.foodId != null || ing.foodName.trim());

  const lines: IngredientLine[] = usableIngredients.map((ing) => {
    const food = ing.foodId != null ? foodMap.get(ing.foodId) : undefined;
    const { quantity } = parseAmount(ing.amount);
    const unitName = ing.unitId != null ? (PRESET_UNITS.find((u) => u.id === ing.unitId)?.name ?? null) : null;
    return {
      foodId: food?.id ?? null,
      foodName: food?.name ?? (ing.foodName.trim() || null),
      quantity,
      unitId: ing.unitId,
      unitName,
      conversions: food?.conversions.map((c) => ({ unitId: c.unitId, unitName: unitNameOf(c.unitId), grams: c.grams })) ?? null,
      isRatioBase: ing.isRatioBase,
      nutrition: food
        ? {
            calories: food.nutrition.kcal100g,
            proteinContent: food.nutrition.protein100g,
            fatContent: food.nutrition.fat100g,
            carbohydrateContent: food.nutrition.carbs100g,
            fiberContent: food.nutrition.fiber100g,
            sugarContent: food.nutrition.sugar100g,
            sodiumContent: food.nutrition.sodium100g,
          }
        : null,
    } satisfies IngredientLine;
  });

  const nutrition = computeRecipeNutrition({ ingredients: lines, servings });
  const perServing = nutrition.perServing as Record<NutrientKey, number>;

  /** 行 key → 该行的换算结果（克数 / 比例 / 是否基准） */
  const ratioByKey = new Map<string, IngredientRatio>();
  usableIngredients.forEach((ing, index) => {
    const ratio = nutrition.perIngredient[index];
    if (ratio) ratioByKey.set(ing.key, ratio);
  });

  function updateIngredient(key: string, patch: Partial<DraftIngredient>) {
    setIngredients((prev) => prev.map((ing) => (ing.key === key ? { ...ing, ...patch } : ing)));
  }

  function addIngredient() {
    setIngredients((prev) => [
      ...prev,
      { key: nextKey('ing'), foodId: null, foodName: '', amount: '', unitId: 7, note: '', section: '', isRatioBase: false },
    ]);
  }

  function updateStep(key: string, patch: Partial<DraftStep>) {
    setSteps((prev) => prev.map((step) => (step.key === key ? { ...step, ...patch } : step)));
  }

  function toggleStepLink(stepKey: string, ingredientKey: string) {
    setSteps((prev) =>
      prev.map((step) => {
        if (step.key !== stepKey) return step;
        const has = step.linkedKeys.includes(ingredientKey);
        return { ...step, linkedKeys: has ? step.linkedKeys.filter((k) => k !== ingredientKey) : [...step.linkedKeys, ingredientKey] };
      }),
    );
  }

  async function save() {
    if (!name.trim()) {
      toast.error('请填写菜谱名称');
      return;
    }
    const cleanSteps = steps.filter((step) => step.text.trim());
    if (cleanSteps.length === 0) {
      toast.error('至少写一个步骤');
      return;
    }

    setBusy(true);

    // 食材先提交，步骤用「提交顺序号」引用它们（服务端建完食材再回填关联）
    const submittedIngredients = usableIngredients.map((ing) => {
      const { quantity, amountText } = parseAmount(ing.amount);
      const unitName = ing.unitId != null ? (PRESET_UNITS.find((u) => u.id === ing.unitId)?.name ?? '') : '';
      const name = ing.foodName.trim() || (ing.foodId != null ? (foodMap.get(ing.foodId)?.name ?? '') : '');
      return {
        foodId: ing.foodId,
        // 名字一定要带上：没匹配到食材库时，服务端靠它显示、也靠它自动补录入库
        foodName: name || null,
        quantity,
        unitId: ing.unitId,
        amountText,
        note: ing.note.trim() || null,
        section: ing.section.trim() || null,
        isRatioBase: ing.isRatioBase,
        // 匹配上的保留原始行文（回溯用）；没匹配的只存名字，避免脏串被当成食材名显示
        originalText: ing.foodId != null ? `${ing.amount.trim()} ${unitName} ${name}`.trim() : name || null,
      };
    });
    const orderByKey = new Map(usableIngredients.map((ing, index) => [ing.key, index + 1]));
    const yieldWeight = Number(yieldWeightText.trim());

    const result = await fetchJson<{ data: { slug: string; name: string; autoIngest?: AutoIngestSummary } }>('/api/recipes', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        name: name.trim(),
        servings,
        prepMin,
        cookMin,
        difficulty,
        cuisine: cuisine.trim() || null,
        tasteTags: parseAliasText(tasteTags),
        aliases: [],
        description: description.trim() || null,
        tags: parseAliasText(tasteTags),
        categories: cuisine.trim() ? [cuisine.trim()] : [],
        source: 'manual',
        attribution: attribution.trim() || null,
        yieldWeightG: Number.isFinite(yieldWeight) && yieldWeight > 0 ? yieldWeight : null,
        edition: edition.trim() || null,
        footnotes: footnotes
          .filter((note) => note.marker.trim() && note.text.trim())
          .map((note) => ({ marker: note.marker.trim(), text: note.text.trim() })),
        ingredients: submittedIngredients,
        steps: cleanSteps.map((step) => ({
          text: step.text.trim(),
          title: step.title.trim() || null,
          linkedIngredientOrders: step.linkedKeys.map((k) => orderByKey.get(k)).filter((x): x is number => x != null),
        })),
      }),
    });

    setBusy(false);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }

    const created = result.data.autoIngest?.created.length ?? 0;
    toast.success(created > 0 ? `已保存「${result.data.name}」，自动入库 ${created} 样食材` : `已保存「${result.data.name}」`);
  }

  const missingCount = nutrition.missing.length + nutrition.unconvertible.length;

  return (
    <div className="space-y-3 pb-[calc(var(--bottom-nav-h)+72px)] lg:pb-0 lg:space-y-4">
      {/* ---------- 1. 基本信息 ---------- */}
      <Card>
        <CardHeader title="基本信息" />
        <div className="space-y-3">
          <Field label="菜谱名称">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="菜谱名称" />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="份数">
              <NumberInput value={servings} min={1} onChange={(e) => setServings(Number(e.target.value) || 1)} />
            </Field>
            <Field label="准备（分钟）">
              <NumberInput value={prepMin} onChange={(e) => setPrepMin(Number(e.target.value))} />
            </Field>
            <Field label="烹饪（分钟）">
              <NumberInput value={cookMin} onChange={(e) => setCookMin(Number(e.target.value))} />
            </Field>
            <Field label="难度">
              <select
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as RecipeDifficulty)}
                className="h-11 w-full rounded-md bg-canvas px-3 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
              >
                {RECIPE_DIFFICULTIES.map((d) => (
                  <option key={d} value={d}>
                    {RECIPE_DIFFICULTY_LABELS[d]}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="菜系 / 分类">
              <Input value={cuisine} onChange={(e) => setCuisine(e.target.value)} placeholder="家常菜" />
            </Field>
            <Field label="口味标签">
              <Input value={tasteTags} onChange={(e) => setTasteTags(e.target.value)} placeholder="清淡、微辣" />
            </Field>
          </div>
        </div>
      </Card>

      {/* ---------- 2. 食材 ---------- */}
      <Card>
        <CardHeader
          title="食材"
          action={
            <Button size="sm" variant="outline" onClick={addIngredient}>
              <Plus className="h-4 w-4" aria-hidden />
              加食材
            </Button>
          }
        />

        <ul className="space-y-2">
          {ingredients.map((ing) => {
            const food = ing.foodId != null ? foodMap.get(ing.foodId) : undefined;
            const metric = isMetricUnitName(PRESET_UNITS.find((u) => u.id === ing.unitId)?.name);
            const ratio = ratioByKey.get(ing.key);
            return (
              <li key={ing.key} className="rounded-md bg-canvas p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <GripVertical className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />

                  <Input
                    className="w-24"
                    value={ing.amount}
                    onChange={(e) => updateIngredient(ing.key, { amount: e.target.value })}
                    onBlur={(e) => {
                      const parsed = parseQuantity(e.target.value);
                      if (parsed != null && Number.isFinite(parsed)) updateIngredient(ing.key, { amount: formatQuantity(parsed) });
                    }}
                    placeholder="用量"
                    aria-label="用量"
                  />

                  <select
                    value={ing.unitId ?? ''}
                    onChange={(e) => updateIngredient(ing.key, { unitId: e.target.value ? Number(e.target.value) : null })}
                    className="h-11 rounded-md bg-card px-2 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                    aria-label="单位"
                  >
                    {PRESET_UNITS.map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.name}
                      </option>
                    ))}
                  </select>

                  <div className="relative min-w-[10rem] flex-1">
                    <span className="flex h-11 items-center gap-2 rounded-md bg-card px-3 shadow-[inset_0_0_0_1px_var(--c-line)]">
                      <Search className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
                      <input
                        value={food?.name ?? ing.foodName}
                        onChange={(e) => updateIngredient(ing.key, { foodName: e.target.value, foodId: null })}
                        placeholder="搜食材名"
                        list={`food-list-${ing.key}`}
                        className="h-full w-full bg-transparent text-200 text-ink outline-none placeholder:text-ink-3"
                        aria-label="食材名"
                      />
                      <datalist id={`food-list-${ing.key}`}>
                        {foodOptions.map((option) => (
                          <option key={option.id} value={option.name} />
                        ))}
                      </datalist>
                    </span>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="删除该食材"
                    onClick={() => setIngredients((prev) => (prev.length > 1 ? prev.filter((x) => x.key !== ing.key) : prev))}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />
                  </Button>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Input
                    className="min-w-[12rem] flex-1"
                    value={ing.note}
                    onChange={(e) => updateIngredient(ing.key, { note: e.target.value })}
                    placeholder="准备说明"
                    aria-label="准备说明"
                  />
                  <Input
                    className="w-32"
                    value={ing.section}
                    onChange={(e) => updateIngredient(ing.key, { section: e.target.value })}
                    placeholder="分区"
                    aria-label="分区"
                  />
                  <label className="flex h-11 items-center gap-2 rounded-md bg-card px-3 text-100 text-ink-2 shadow-[inset_0_0_0_1px_var(--c-line)]">
                    <input
                      type="checkbox"
                      className="h-5 w-5 accent-[var(--c-accent)]"
                      checked={ing.isRatioBase}
                      onChange={(e) => updateIngredient(ing.key, { isRatioBase: e.target.checked })}
                    />
                    基准 100%
                  </label>
                  <Badge tone={ratio?.ratioPercent != null ? 'accent' : 'neutral'}>
                    比例 {ratio?.ratioPercent != null ? formatRatio(ratio.ratioPercent) : '—'}
                  </Badge>
                </div>

                {food ? (
                  <MetaRow
                    className="mt-2 pl-6"
                    items={[
                      `已匹配食材库 #${food.id}`,
                      metric || food.conversions.length ? null : '缺换算，营养可能算不准',
                      ratio?.grams != null ? `${Math.round(ratio.grams)} 克` : null,
                    ]}
                  />
                ) : ing.foodName.trim() ? (
                  <InlineNote className="mt-2" tone="warning">
                    <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                    「{ing.foodName.trim()}」未匹配到食材库，保存后不计入营养
                  </InlineNote>
                ) : null}
              </li>
            );
          })}
        </ul>

        {missingCount > 0 ? (
          <InlineNote className="mt-3" tone="warning">
            有 {missingCount} 项食材缺换算，营养仅供参考
          </InlineNote>
        ) : null}

        {/* 每份营养：随输入实时算（@ash/core），并入食材段 */}
        <div className="mt-4 border-t border-line pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-200 font-semibold text-ink">每份营养</p>
            <Badge tone={nutrition.complete ? 'intake' : 'kcal'}>{nutrition.complete ? '已完整' : '部分估算'}</Badge>
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <NumberStat label="热量" dot="var(--c-kcal)" tone="kcal" value={Math.round(perServing.calories)} unit="千卡" size="sm" />
            <NumberStat label="蛋白质" dot="var(--c-key)" tone="key" value={Math.round(perServing.proteinContent * 10) / 10} unit="克" size="sm" />
            <NumberStat label="脂肪" dot="var(--c-kcal)" tone="kcal" value={Math.round(perServing.fatContent * 10) / 10} unit="克" size="sm" />
            <NumberStat label="碳水" dot="var(--c-burn)" tone="burn" value={Math.round(perServing.carbohydrateContent * 10) / 10} unit="克" size="sm" />
          </div>
        </div>
      </Card>

      {/* ---------- 3. 步骤 ---------- */}
      <Card>
        <CardHeader
          title="步骤"
          action={
            <Button size="sm" variant="outline" onClick={() => setSteps((prev) => [...prev, { key: nextKey('step'), title: '', text: '', linkedKeys: [] }])}>
              <Plus className="h-4 w-4" aria-hidden />
              加步骤
            </Button>
          }
        />
        <ol className="space-y-3">
          {steps.map((step, index) => (
            <li key={step.key} className="rounded-md bg-canvas p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="tnum flex h-7 w-7 shrink-0 items-center justify-center rounded-pill bg-accent-2/10 text-100 font-semibold text-accent">
                  {index + 1}
                </span>
                <Input
                  className="min-w-[10rem] flex-1"
                  value={step.title}
                  onChange={(e) => updateStep(step.key, { title: e.target.value })}
                  placeholder="步骤小标题"
                  aria-label="步骤标题"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="删除该步骤"
                  onClick={() => setSteps((prev) => (prev.length > 1 ? prev.filter((x) => x.key !== step.key) : prev))}
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </div>

              <Textarea
                className="mt-2"
                value={step.text}
                onChange={(e) => updateStep(step.key, { text: e.target.value })}
                rows={2}
                placeholder="做法"
                aria-label="步骤正文"
              />

              {usableIngredients.length > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-100 text-ink-3">关联原料</span>
                  {usableIngredients.map((ing, i) => {
                    const active = step.linkedKeys.includes(ing.key);
                    const label = ing.foodName.trim() || `原料 ${i + 1}`;
                    return (
                      <button
                        key={ing.key}
                        type="button"
                        onClick={() => toggleStepLink(step.key, ing.key)}
                        aria-pressed={active}
                        className={
                          active
                            ? 'rounded-pill bg-accent-2/15 px-2.5 py-1 text-100 font-medium text-accent'
                            : 'rounded-pill bg-card px-2.5 py-1 text-100 text-ink-2 shadow-[inset_0_0_0_1px_var(--c-line)]'
                        }
                      >
                        {String(i + 1)}. {label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </Card>

      {/* ---------- 4. 备注 ---------- */}
      <Card>
        <CardHeader title="备注" />

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="成品量（克）">
            <Input
              value={yieldWeightText}
              onChange={(e) => setYieldWeightText(e.target.value)}
              inputMode="decimal"
              placeholder="成品量"
            />
          </Field>
          <Field label="灵感来源">
            <Input value={attribution} onChange={(e) => setAttribution(e.target.value)} placeholder="灵感来源" />
          </Field>
          <Field label="版本">
            <Input value={edition} onChange={(e) => setEdition(e.target.value)} placeholder="版本" />
          </Field>
        </div>

        <Field label="简介" className="mt-3">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
        </Field>

        <div className="mb-2 mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
          <p className="text-200 font-semibold text-ink">脚注</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setFootnotes((prev) => [...prev, { key: nextKey('note'), marker: '', text: '' }])}
          >
            <Plus className="h-4 w-4" aria-hidden />
            加脚注
          </Button>
        </div>
        <ul className="space-y-2">
          {footnotes.map((note) => (
            <li key={note.key} className="flex items-center gap-2">
              <Input
                className="w-16"
                value={note.marker}
                onChange={(e) => setFootnotes((prev) => prev.map((x) => (x.key === note.key ? { ...x, marker: e.target.value } : x)))}
                placeholder="标记"
                aria-label="脚注标记"
              />
              <Input
                className="flex-1"
                value={note.text}
                onChange={(e) => setFootnotes((prev) => prev.map((x) => (x.key === note.key ? { ...x, text: e.target.value } : x)))}
                placeholder="脚注内容"
                aria-label="脚注内容"
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label="删除该脚注"
                onClick={() => setFootnotes((prev) => (prev.length > 1 ? prev.filter((x) => x.key !== note.key) : prev))}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      {/* 保存条：移动端吸底（避开底部导航），桌面右下 */}
      <div className="sticky bottom-[var(--bottom-nav-h)] z-sticky lg:bottom-4">
        <div className="rounded-lg bg-card p-3 shadow-2">
          <Button size="lg" block onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
            保存菜谱
          </Button>
        </div>
      </div>
    </div>
  );
}
