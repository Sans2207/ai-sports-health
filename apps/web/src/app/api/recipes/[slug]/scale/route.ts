/**
 * /api/recipes/[slug]/scale —— 份量缩放重算（规格 §8.7 / §4.9.1 use-scaled-amount）
 *
 * GET ?servings=N：按目标份数重算食材用量与整份营养，**不写库**。
 * 计算全部调用 @ash/core 的 scaleIngredientQuantity / scaleServingNutrition。
 */

import { scaleIngredientQuantity, scaleServingNutrition } from '@ash/core/nutrition/index';
import type { NutrientKey } from '@ash/core/domain/index';
import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ slug: string }> };

export async function GET(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('not_found', '当前为演示模式（未连接数据库），无法读取菜谱', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { slug } = await context.params;
    const url = new URL(request.url);
    const targetServings = Number(url.searchParams.get('servings') ?? '');
    if (!Number.isFinite(targetServings) || targetServings <= 0 || targetServings > 100) {
      return fail('invalid_args', '请提供合法的目标份数（大于 0，且不超过 100）', 400);
    }

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const recipe = await prisma.recipe.findFirst({
      where: { householdId: BigInt(householdId), slug, deletedAt: null },
      include: {
        nutrition: true,
        ingredients: { include: { unit: true }, orderBy: { order: 'asc' } },
      },
    });
    if (!recipe) return fail('not_found', '找不到这道菜谱，可能已被删除', 404);

    const fromServings = recipe.servings > 0 ? recipe.servings : 1;

    // schema 里 RecipeIngredient 无 food 关联，食材名单独查
    const foodIds = [...new Set(recipe.ingredients.map((i) => i.foodId).filter((x): x is bigint => x != null))];
    const foods = foodIds.length
      ? await prisma.food.findMany({ where: { id: { in: foodIds } }, select: { id: true, name: true } })
      : [];
    const foodMap = new Map(foods.map((f) => [Number(f.id), f.name]));

    const scaledIngredients = recipe.ingredients.map((ing) => ({
      id: Number(ing.id),
      foodId: ing.foodId ? Number(ing.foodId) : null,
      foodName: (ing.foodId ? foodMap.get(Number(ing.foodId)) : null) ?? ing.originalText ?? null,
      unitName: ing.unit?.name ?? null,
      originalQuantity: ing.quantity,
      originalText: ing.originalText,
      // 「适量」类没有数值用量的行返回 null，前端原样展示原文
      scaledQuantity: scaleIngredientQuantity(ing.quantity, fromServings, targetServings),
    }));

    // 每份营养 → 按目标份数放大；没有营养数据时返回 null（不假装有值）
    const perServing = nutritionToPerServing(recipe.nutrition);
    const scaledNutrition = perServing ? scaleServingNutrition(perServing, targetServings) : null;

    return ok({
      slug: recipe.slug,
      name: recipe.name,
      fromServings,
      toServings: targetServings,
      factor: targetServings / fromServings,
      ingredients: scaledIngredients,
      perServingNutrition: perServing,
      scaledNutrition,
      totalWeightGOriginal: recipe.nutrition?.totalWeightG ?? null,
      totalWeightGScaled: recipe.nutrition?.totalWeightG
        ? Math.round((recipe.nutrition.totalWeightG * targetServings) / fromServings)
        : null,
      notice: perServing ? undefined : '该菜谱尚无营养数据，请先补全食材并保存以计算营养',
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** RecipeNutrition 行 → NutrientKey 记录（缺项补 0） */
function nutritionToPerServing(
  row: {
    perServingKcal: number | null;
    protein: number | null;
    fat: number | null;
    carbs: number | null;
    fiber: number | null;
    sugar: number | null;
    sodium: number | null;
  } | null,
): Record<NutrientKey, number> | null {
  if (!row || row.perServingKcal == null) return null;

  return {
    calories: row.perServingKcal,
    proteinContent: row.protein ?? 0,
    fatContent: row.fat ?? 0,
    carbohydrateContent: row.carbs ?? 0,
    fiberContent: row.fiber ?? 0,
    sugarContent: row.sugar ?? 0,
    sodiumContent: row.sodium ?? 0,
    saturatedFatContent: 0,
    transFatContent: 0,
    unsaturatedFatContent: 0,
    cholesterolContent: 0,
  };
}

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}
