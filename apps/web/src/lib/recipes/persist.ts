/**
 * 菜谱写入/读取的共享实现：营养物化、逐行「比例」、步骤↔食材关联
 *
 * `/api/recipes` 与 `/api/recipes/[slug]` 需要做同一件事：把 RecipeIngredient
 * （schema 里只有 foodId 标量、没有 food 关联）组装成 @ash/core 的 IngredientLine，
 * 调 computeRecipeNutrition 算营养与逐行比例。
 *
 * ⚠️ 公式一律调用 @ash/core，本文件不重写任何计算。
 */

import type { Prisma, PrismaClient } from '@ash/db';
import { computeRecipeNutrition } from '@ash/core/nutrition/index';
import type { IngredientLine, UnitConversion } from '@ash/core/domain/index';

/** 已 include unit 的食材行（schema 里 RecipeIngredient 没有 food 关联，食材需单独查） */
export interface IngredientRowWithUnit {
  id: bigint;
  foodId: bigint | null;
  quantity: number | null;
  unitId: bigint | null;
  originalText: string | null;
  isRatioBase: boolean;
  unit: { id: bigint; name: string } | null;
}

/**
 * 组装 IngredientLine：查食材换算表与每 100g 营养，带上比例基准标记。
 */
export async function buildIngredientLines(
  prisma: PrismaClient,
  ingredients: IngredientRowWithUnit[],
): Promise<IngredientLine[]> {
  const foodIds = [...new Set(ingredients.map((i) => i.foodId).filter((x): x is bigint => x != null))];
  const foods = foodIds.length
    ? await prisma.food.findMany({
        where: { id: { in: foodIds } },
        include: { conversions: { include: { unit: true } } },
      })
    : [];
  const foodMap = new Map(foods.map((f) => [Number(f.id), f]));

  return ingredients.map((ing) => {
    const food = ing.foodId ? foodMap.get(Number(ing.foodId)) : undefined;
    const conversions: UnitConversion[] | null = food
      ? food.conversions.map((c) => ({ unitId: Number(c.unitId), unitName: c.unit.name, grams: c.grams }))
      : null;

    return {
      id: Number(ing.id),
      foodId: ing.foodId ? Number(ing.foodId) : null,
      foodName: food?.name ?? ing.originalText ?? null,
      quantity: ing.quantity,
      unitId: ing.unitId ? Number(ing.unitId) : null,
      unitName: ing.unit?.name ?? null,
      conversions,
      isRatioBase: ing.isRatioBase,
      nutrition: food
        ? {
            calories: food.kcal100g,
            proteinContent: food.protein100g,
            fatContent: food.fat100g,
            carbohydrateContent: food.carbs100g,
            fiberContent: food.fiber100g,
            sugarContent: food.sugar100g,
            sodiumContent: food.sodium100g,
          }
        : null,
    } satisfies IngredientLine;
  });
}

/**
 * 把步骤的「关联食材序号」映射成真实的食材 id 并回填 linkedIngredientIds。
 *
 * 为什么不能一步到位：食材与步骤是同一次 create 的嵌套写入，而
 * `linkedIngredientOrders` 指的是**提交顺序**，食材 id 要等建完才知道。
 */
export async function linkRecipeSteps(
  tx: Prisma.TransactionClient,
  recipeId: bigint,
  steps: Array<{ linkedIngredientOrders: number[] }>,
): Promise<void> {
  if (!steps.some((s) => s.linkedIngredientOrders.length > 0)) return;

  const createdIngredients = await tx.recipeIngredient.findMany({
    where: { recipeId },
    orderBy: { order: 'asc' },
    select: { id: true, order: true },
  });
  const idByOrder = new Map(createdIngredients.map((i) => [i.order, i.id]));

  const createdSteps = await tx.recipeStep.findMany({
    where: { recipeId },
    orderBy: { idx: 'asc' },
    select: { id: true, idx: true },
  });

  for (const step of createdSteps) {
    const orders = steps[step.idx - 1]?.linkedIngredientOrders ?? [];
    const ids = orders.map((o) => idByOrder.get(o)).filter((x): x is bigint => x != null);
    if (ids.length > 0) {
      await tx.recipeStep.update({ where: { id: step.id }, data: { linkedIngredientIds: ids } });
    }
  }
}

/**
 * 把「写菜谱时输入的食材名」整理成能入库的名字：
 * 去掉后面的准备说明与括号里的修饰，例如
 * `胡萝卜，去皮并去芯` → `胡萝卜`；`水（依需要）` → `水`；`无盐黄油，熔化的` → `无盐黄油`。
 */
export function cleanFoodName(raw: string): string {
  const first = raw.split(/[，,、；;（(]/)[0]?.replace(/[\s\u3000]+/g, ' ').trim();
  if (!first) return '';
  return first
    .replace(/^(约|大约|适量)/, '')
    .replace(/(适量|少许|若干|依需要|依口味)$/, '')
    .trim();
}

/** 接口提交的食材行（只描述用得到的字段，避免把 route 的 zod 类型引进来） */
export interface IngredientCreateInput {
  foodId?: number | null;
  foodName?: string | null;
  quantity?: number | null;
  unitId?: number | null;
  amountText?: string | null;
  note?: string | null;
  originalText?: string | null;
  section?: string | null;
  isRatioBase?: boolean;
}

/**
 * 食材行 → 可直接 create 的数据。
 *
 * 关键点：**名字必须落下来**。匹配到食材库的（含自动补录命中的）走 foodId，
 * 详情页的食材名由 food 关联给出；没命中的把名字写进 originalText，
 * 这样界面永远有名字可显示，不会出现「未命名食材」。
 */
export function mapIngredientCreate(
  ing: IngredientCreateInput,
  index: number,
  foodIdByName?: ReadonlyMap<string, number>,
) {
  const name = cleanFoodName(ing.foodName ?? ing.originalText ?? '');
  const resolvedFoodId = ing.foodId ?? (name ? (foodIdByName?.get(name) ?? null) : null);

  return {
    foodId: resolvedFoodId != null ? BigInt(resolvedFoodId) : null,
    quantity: ing.quantity ?? null,
    unitId: ing.unitId ? BigInt(ing.unitId) : null,
    amountText: ing.amountText ?? null,
    note: ing.note ?? null,
    // 命中食材库时保留原始行文（回溯用）；没命中则存干净的名字，供界面显示
    originalText: resolvedFoodId != null ? (ing.originalText ?? (name || null)) : (name || null),
    section: ing.section ?? null,
    isRatioBase: ing.isRatioBase ?? false,
    order: index + 1,
  };
}

/**
 * 读取菜谱食材 → 算营养 → upsert recipe_nutrition，并把逐行比例一并返回。
 * 返回结构直接喂给接口的 `nutrition` / `recomputedNutrition` 字段。
 */
export async function computeAndSaveNutrition(recipeId: bigint) {
  const { prisma } = await import('@ash/db');

  const recipe = await prisma.recipe.findUniqueOrThrow({
    where: { id: recipeId },
    include: { ingredients: { include: { unit: true }, orderBy: { order: 'asc' } } },
  });

  const lines = await buildIngredientLines(prisma, recipe.ingredients);
  const result = computeRecipeNutrition({ ingredients: lines, servings: recipe.servings });

  const data = {
    perServingKcal: result.perServing.calories,
    protein: result.perServing.proteinContent,
    fat: result.perServing.fatContent,
    carbs: result.perServing.carbohydrateContent,
    fiber: result.perServing.fiberContent,
    sugar: result.perServing.sugarContent,
    sodium: result.perServing.sodiumContent,
    totalWeightG: result.totalWeightG,
    missingFoodIds: recipe.ingredients.filter((ing) => !ing.foodId).map((ing) => ing.id),
    computedAt: new Date(),
  };

  await prisma.recipeNutrition.upsert({
    where: { recipeId },
    update: data,
    create: { recipeId, ...data },
  });

  return {
    perServing: result.perServing,
    total: result.total,
    per100g: result.per100g,
    totalWeightG: result.totalWeightG,
    perIngredient: result.perIngredient,
    complete: result.complete,
    missing: result.missing,
    unconvertible: result.unconvertible,
  };
}
