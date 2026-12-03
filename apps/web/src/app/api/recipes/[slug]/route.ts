/**
 * /api/recipes/[slug] —— 菜谱详情 / 修改 / 软删除（规格 §8.7 / §3.3 C1、C3）
 *
 * GET    详情：含 ingredients→food/unit、steps、nutrition（物化结果）
 * PUT    修改（可整体替换 ingredients / steps，改完重算营养）
 * DELETE 软删除（写 deleted_at）
 */

import { z } from 'zod';
import type { PrismaClient } from '@ash/db';
import { computeRecipeNutrition } from '@ash/core/nutrition/index';
import type { IngredientRatio } from '@ash/core/domain/index';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
  readJson,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';
import { autoIngestFoods } from '@/lib/foods/auto-ingest';
import {
  buildIngredientLines,
  computeAndSaveNutrition,
  linkRecipeSteps,
  mapIngredientCreate,
} from '@/lib/recipes/persist';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ slug: string }> };

/* ----------------------------- GET ----------------------------- */

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('not_found', '当前为演示模式（未连接数据库），无法读取菜谱详情', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { slug } = await context.params;
    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const row = await prisma.recipe.findFirst({
      where: { householdId: BigInt(householdId), slug, deletedAt: null },
      include: {
        tags: true,
        categories: true,
        tools: true,
        nutrition: true,
        ingredients: { include: { unit: true }, orderBy: { order: 'asc' } },
        steps: { orderBy: { idx: 'asc' } },
      },
    });
    if (!row) return fail('not_found', '找不到这道菜谱，可能已被删除', 404);

    const detail = await attachFoodNames(prisma, row);

    // 「比例」列：与营养物化走同一套 @ash/core 口径（烘焙比例法：基准行 = 100%）
    const lines = await buildIngredientLines(prisma, detail.ingredients);
    const computed = computeRecipeNutrition({ ingredients: lines, servings: detail.servings });
    const ratioById = new Map(computed.perIngredient.map((r) => [r.id, r]));

    return ok(mapRecipeDetail(detail, ratioById));
  });
}

/* ----------------------------- PUT ----------------------------- */

const ingredientSchema = z.object({
  foodId: z.number().int().positive().optional().nullable(),
  /** 食材名（未匹配食材库时靠它显示，并作为自动补录的依据） */
  foodName: z.string().trim().max(200).optional().nullable(),
  quantity: z.number().finite().optional().nullable(),
  unitId: z.number().int().positive().optional().nullable(),
  /** 自由用量文本（「依需要」「依口味」），与 quantity 二选一 */
  amountText: z.string().trim().max(50).optional().nullable(),
  note: z.string().trim().max(200).optional().nullable(),
  originalText: z.string().trim().max(300).optional().nullable(),
  section: z.string().trim().max(50).optional().nullable(),
  /** 比例基准（烘焙比例法）：该行是 100% */
  isRatioBase: z.boolean().optional(),
});

/** 每行食材必须能拿到名字（同 POST：没有名字就渲染不出、也算不出营养） */
const ingredientListSchema = z
  .array(ingredientSchema)
  .max(100)
  .refine(
    (list) =>
      list.every(
        (ing) => ing.foodId != null || Boolean((ing.foodName ?? '').trim()) || Boolean((ing.originalText ?? '').trim()),
      ),
    { message: '每行食材都要有名称（foodName）或已匹配食材库（foodId），否则无法显示与计算营养' },
  );

const stepSchema = z.union([
  z.string().trim().min(1),
  z.object({
    text: z.string().trim().min(1),
    title: z.string().trim().max(50).optional().nullable(),
    /** 关联食材（按本次提交的 ingredients 数组序号，从 1 起） */
    linkedIngredientOrders: z.array(z.number().int().positive()).max(50).optional(),
  }),
]);

const footnoteSchema = z.object({
  marker: z.string().trim().min(1).max(8),
  text: z.string().trim().min(1).max(500),
});

const recipeUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  servings: z.number().positive().max(100).optional(),
  prepMin: z.number().int().min(0).max(1440).optional().nullable(),
  cookMin: z.number().int().min(0).max(1440).optional().nullable(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional().nullable(),
  cuisine: z.string().trim().max(50).optional().nullable(),
  tasteTags: z.array(z.string().trim().min(1)).max(20).optional(),
  aliases: z.array(z.string().trim().min(1)).max(20).optional(),
  description: z.string().trim().max(5000).optional().nullable(),
  isFavorite: z.boolean().optional(),
  wantToCook: z.boolean().optional(),
  rating: z.number().min(0).max(5).optional().nullable(),
  tags: z.array(z.string().trim().min(1)).max(30).optional(),
  categories: z.array(z.string().trim().min(1)).max(20).optional(),
  attribution: z.string().trim().max(200).optional().nullable(),
  yieldWeightG: z.number().finite().positive().max(1_000_000).optional().nullable(),
  edition: z.string().trim().max(200).optional().nullable(),
  footnotes: z.array(footnoteSchema).max(30).optional(),
  ingredients: ingredientListSchema.optional(),
  steps: z.array(stepSchema).max(100).optional(),
});

export async function PUT(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改菜谱', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { slug } = await context.params;
    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(recipeUpdateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const existing = await prisma.recipe.findFirst({
      where: { householdId: BigInt(householdId), slug, deletedAt: null },
      select: { id: true },
    });
    if (!existing) return fail('not_found', '找不到这道菜谱，可能已被删除', 404);

    const steps = (input.steps ?? []).map((s) =>
      typeof s === 'string'
        ? { text: s, title: null as string | null, linkedIngredientOrders: [] as number[] }
        : { text: s.text, title: s.title ?? null, linkedIngredientOrders: s.linkedIngredientOrders ?? [] },
    );

    // 与 POST 同一套自动补录：未匹配食材先查库、查不到再让 AI 估算入库
    const autoIngest = input.ingredients
      ? await autoIngestFoods(
          prisma,
          input.ingredients.filter((ing) => ing.foodId == null).map((ing) => ing.foodName ?? ing.originalText ?? ''),
          { householdId },
        )
      : null;
    const foodIdByName = new Map<string, number>();
    for (const item of [...(autoIngest?.linked ?? []), ...(autoIngest?.created ?? [])]) {
      foodIdByName.set(item.name, item.foodId);
    }

    await prisma.$transaction(async (tx) => {
      if (input.ingredients) {
        await tx.recipeIngredient.deleteMany({ where: { recipeId: existing.id } });
      }
      if (input.steps) {
        await tx.recipeStep.deleteMany({ where: { recipeId: existing.id } });
      }
      if (input.tags) {
        await tx.recipe.update({ where: { id: existing.id }, data: { tags: { set: [] } } });
      }
      if (input.categories) {
        await tx.recipe.update({ where: { id: existing.id }, data: { categories: { set: [] } } });
      }

      await tx.recipe.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.servings !== undefined ? { servings: input.servings } : {}),
          ...(input.prepMin !== undefined ? { prepMin: input.prepMin } : {}),
          ...(input.cookMin !== undefined ? { cookMin: input.cookMin } : {}),
          ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
          ...(input.cuisine !== undefined ? { cuisine: input.cuisine } : {}),
          ...(input.tasteTags !== undefined ? { tasteTags: input.tasteTags } : {}),
          ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.isFavorite !== undefined ? { isFavorite: input.isFavorite } : {}),
          ...(input.wantToCook !== undefined ? { wantToCook: input.wantToCook } : {}),
          ...(input.rating !== undefined ? { rating: input.rating } : {}),
          ...(input.attribution !== undefined ? { attribution: input.attribution } : {}),
          ...(input.yieldWeightG !== undefined ? { yieldWeightG: input.yieldWeightG } : {}),
          ...(input.edition !== undefined ? { edition: input.edition } : {}),
          ...(input.footnotes !== undefined ? { footnotes: input.footnotes } : {}),
          ...(input.ingredients
            ? { ingredients: { create: input.ingredients.map((ing, index) => mapIngredientCreate(ing, index, foodIdByName)) } }
            : {}),
          ...(input.steps
            ? { steps: { create: steps.map((s, index) => ({ idx: index + 1, text: s.text, title: s.title })) } }
            : {}),
        },
      });

      // 食材重建后才知道新 id，步骤关联只能在之后回填
      await linkRecipeSteps(tx, existing.id, steps);

      if (input.tags) {
        for (const name of [...new Set(input.tags)]) {
          const tag = await tx.recipeTag.upsert({ where: { name }, update: {}, create: { name } });
          await tx.recipe.update({ where: { id: existing.id }, data: { tags: { connect: { id: tag.id } } } });
        }
      }
      if (input.categories) {
        for (const name of [...new Set(input.categories)]) {
          const category = await tx.recipeCategory.upsert({ where: { name }, update: {}, create: { name } });
          await tx.recipe.update({ where: { id: existing.id }, data: { categories: { connect: { id: category.id } } } });
        }
      }
    });

    const nutrition = await computeAndSaveNutrition(existing.id);

    const row = await prisma.recipe.findUniqueOrThrow({
      where: { id: existing.id },
      include: {
        tags: true,
        categories: true,
        tools: true,
        nutrition: true,
        ingredients: { include: { unit: true }, orderBy: { order: 'asc' } },
        steps: { orderBy: { idx: 'asc' } },
      },
    });

    const detail = await attachFoodNames(prisma, row);
    const ratioById = new Map(nutrition.perIngredient.map((r) => [r.id, r]));
    const body = JSON.stringify({
      data: { ...mapRecipeDetail(detail, ratioById), recomputedNutrition: nutrition, autoIngest },
    });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ---------------------------- DELETE ---------------------------- */

export async function DELETE(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法删除菜谱', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { slug } = await context.params;
    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const existing = await prisma.recipe.findFirst({
      where: { householdId: BigInt(householdId), slug, deletedAt: null },
      select: { id: true },
    });
    if (!existing) return fail('not_found', '找不到这道菜谱，可能已被删除', 404);

    await prisma.recipe.update({ where: { id: existing.id }, data: { deletedAt: new Date() } });

    return ok({ slug, message: '已删除（软删除，历史饮食快照不受影响）' });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** 给已 include 的 ingredients 补上 food 名称（schema 无关联，需单独查食材表） */
async function attachFoodNames(
  prisma: PrismaClient,
  row: Omit<RecipeDetailRow, 'ingredients'> & {
    ingredients: Array<Omit<RecipeDetailRow['ingredients'][number], 'food'>>;
  },
): Promise<RecipeDetailRow> {
  const foodIds = [...new Set(row.ingredients.map((i) => i.foodId).filter((x): x is bigint => x != null))];
  const foods = foodIds.length
    ? await prisma.food.findMany({ where: { id: { in: foodIds } }, select: { id: true, name: true } })
    : [];
  const map = new Map(foods.map((f) => [Number(f.id), f]));

  return {
    ...row,
    ingredients: row.ingredients.map((ing) => ({
      ...ing,
      food: ing.foodId ? (map.get(Number(ing.foodId)) ?? null) : null,
    })),
  };
}

interface RecipeDetailRow {
  id: bigint;
  slug: string;
  name: string;
  aliases: string[];
  coverImage: string | null;
  images: string[];
  servings: number;
  prepMin: number | null;
  cookMin: number | null;
  difficulty: string | null;
  cuisine: string | null;
  tasteTags: string[];
  description: string | null;
  rating: number | null;
  isFavorite: boolean;
  wantToCook: boolean;
  lastMadeAt: Date | null;
  source: string;
  sourceUrl: string | null;
  attribution: string | null;
  yieldWeightG: number | null;
  edition: string | null;
  footnotes: unknown;
  tags: Array<{ name: string }>;
  categories: Array<{ name: string }>;
  tools: Array<{ name: string }>;
  nutrition: {
    perServingKcal: number | null;
    protein: number | null;
    fat: number | null;
    carbs: number | null;
    fiber: number | null;
    sugar: number | null;
    sodium: number | null;
    totalWeightG: number | null;
    computedAt: Date;
    missingFoodIds: bigint[];
  } | null;
  ingredients: Array<{
    id: bigint;
    foodId: bigint | null;
    unitId: bigint | null;
    quantity: number | null;
    amountText: string | null;
    note: string | null;
    originalText: string | null;
    section: string | null;
    isRatioBase: boolean;
    order: number;
    isSubRecipe: boolean;
    subRecipeId: bigint | null;
    food: { id: bigint; name: string } | null;
    unit: { id: bigint; name: string; abbreviation: string | null } | null;
  }>;
  steps: Array<{
    id: bigint;
    idx: number;
    title: string | null;
    text: string;
    image: string | null;
    linkedIngredientIds: bigint[];
  }>;
}

/** 脚注在库里是 Json；读取时归一化成数组，脏数据直接丢掉而不是让页面崩 */
function normalizeFootnotes(raw: unknown): Array<{ marker: string; text: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is { marker: string; text: string } => {
      if (typeof x !== 'object' || x == null) return false;
      const item = x as { marker?: unknown; text?: unknown };
      return typeof item.marker === 'string' && typeof item.text === 'string';
    })
    .map((x) => ({ marker: x.marker, text: x.text }));
}

function mapRecipeDetail(row: RecipeDetailRow, ratioById: Map<number | undefined, IngredientRatio> = new Map()) {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    aliases: row.aliases,
    coverImage: row.coverImage,
    images: row.images,
    servings: row.servings,
    prepMin: row.prepMin,
    cookMin: row.cookMin,
    difficulty: row.difficulty,
    cuisine: row.cuisine,
    tasteTags: row.tasteTags,
    description: row.description,
    rating: row.rating,
    isFavorite: row.isFavorite,
    wantToCook: row.wantToCook,
    lastMadeAt: row.lastMadeAt ? row.lastMadeAt.toISOString() : null,
    source: row.source,
    sourceUrl: row.sourceUrl,
    attribution: row.attribution,
    yieldWeightG: row.yieldWeightG,
    edition: row.edition,
    footnotes: normalizeFootnotes(row.footnotes),
    tags: row.tags.map((t) => t.name),
    categories: row.categories.map((c) => c.name),
    tools: row.tools.map((t) => t.name),
    ingredients: row.ingredients.map((ing) => {
      const ratio = ratioById.get(Number(ing.id));
      return {
        id: Number(ing.id),
        foodId: ing.foodId ? Number(ing.foodId) : null,
        foodName: ing.food?.name ?? null,
        unitId: ing.unitId ? Number(ing.unitId) : null,
        unitName: ing.unit?.name ?? null,
        quantity: ing.quantity,
        amountText: ing.amountText,
        note: ing.note,
        originalText: ing.originalText,
        section: ing.section,
        order: ing.order,
        isSubRecipe: ing.isSubRecipe,
        subRecipeId: ing.subRecipeId ? Number(ing.subRecipeId) : null,
        /** 换算出的克数（「用量」列的旁注） */
        grams: ratio?.grams ?? null,
        /** 「比例」列：基准行 = 100% */
        ratioPercent: ratio?.ratioPercent ?? null,
        isRatioBase: ratio?.isBase ?? ing.isRatioBase,
      };
    }),
    steps: row.steps.map((s) => ({
      idx: s.idx,
      title: s.title,
      text: s.text,
      image: s.image,
      linkedIngredientIds: s.linkedIngredientIds.map((id) => Number(id)),
    })),
    nutrition: row.nutrition
      ? {
          perServingKcal: row.nutrition.perServingKcal,
          protein: row.nutrition.protein,
          fat: row.nutrition.fat,
          carbs: row.nutrition.carbs,
          fiber: row.nutrition.fiber,
          sugar: row.nutrition.sugar,
          sodium: row.nutrition.sodium,
          totalWeightG: row.nutrition.totalWeightG,
          computedAt: row.nutrition.computedAt.toISOString(),
          missingFoodIds: row.nutrition.missingFoodIds.map((id) => Number(id)),
        }
      : null,
  };
}

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}
