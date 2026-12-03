/**
 * /api/recipes —— 菜谱库（规格 §8.7 / §3.3 C1 / C3）
 *
 * GET  ?q&category&tag&page&pageSize&sort
 * POST 新建菜谱（含 ingredients + steps）；保存后**立刻**用 computeRecipeNutrition
 *      算出营养并物化写入 recipe_nutrition（C3）。
 *
 * 营养公式一律调用 @ash/core，route 内不重写计算逻辑。
 */

import { z } from 'zod';
import type { Prisma, PrismaClient } from '@ash/db';
import {
  checkIdempotency,
  fail,
  guarded,
  okList,
  readJson,
  readPagination,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';
import { autoIngestFoods } from '@/lib/foods/auto-ingest';
import { computeAndSaveNutrition, linkRecipeSteps, mapIngredientCreate } from '@/lib/recipes/persist';

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim();
    const category = url.searchParams.get('category')?.trim() || null;
    const tag = url.searchParams.get('tag')?.trim() || null;
    const sort = url.searchParams.get('sort')?.trim() || 'updated';
    const { page, pageSize, skip } = readPagination(url);

    if (currentDataSource() === 'demo') {
      return okList([], { total: 0, page, pageSize });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const and: Prisma.RecipeWhereInput[] = [{ householdId: BigInt(householdId), deletedAt: null }];

    // pg_trgm 相关度排序；扩展未安装时 rankedRecipeIds 返回 null，退化为 contains
    const rankedIds = q ? await rankedRecipeIds(prisma, q, BigInt(householdId)) : null;
    if (rankedIds && rankedIds.length > 0) {
      and.push({ id: { in: rankedIds.map((id) => BigInt(id)) } });
    } else if (q) {
      and.push({
        OR: [{ name: { contains: q } }, { aliases: { has: q } }, { tags: { some: { name: { contains: q } } } }],
      });
    }

    if (category) and.push({ categories: { some: { name: category } } });
    if (tag) and.push({ tags: { some: { name: tag } } });

    const where = { AND: and };

    const total = await prisma.recipe.count({ where });
    const rows = await prisma.recipe.findMany({
      where,
      include: { tags: true, categories: true, nutrition: true },
      orderBy: recipeOrder(sort),
      skip,
      take: pageSize,
    });

    // 有关键词时按 pg_trgm 给出的相关度重排（Prisma 的 orderBy 不支持"按 IN 列表保序"，
    // 所以在内存里排；候选集已被 rankedIds 限制在 200 条以内，开销可忽略）。
    // 用户显式传了 sort 就尊重用户的排序选择，不做相关度覆盖。
    const ordered =
      rankedIds && rankedIds.length > 0 && !sort
        ? [...rows].sort(
            (a, b) => rankedIds.indexOf(Number(a.id)) - rankedIds.indexOf(Number(b.id)),
          )
        : rows;

    return okList(ordered.map(mapRecipeSummary), { total, page, pageSize });
  });
}

/* ----------------------------- POST ----------------------------- */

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
  /** 比例基准（烘焙比例法）：该行是 100%，其余行按它的克数取百分比 */
  isRatioBase: z.boolean().optional(),
});

/**
 * 每行食材必须能拿到名字：要么匹配到食材库（foodId），要么带名字。
 * 否则详情页只能渲染成一个占位符，营养也无从算起 —— 直接拒绝比静默塞占位符好。
 */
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
    /** 关联食材（按本次提交的 ingredients 数组序号，从 1 起）——菜谱表里步骤就落在这一行右侧 */
    linkedIngredientOrders: z.array(z.number().int().positive()).max(50).optional(),
  }),
]);

/** 菜谱脚注（表尾「⑨ 表示占…总重量的百分比」） */
const footnoteSchema = z.object({
  marker: z.string().trim().min(1).max(8),
  text: z.string().trim().min(1).max(500),
});

const recipeCreateSchema = z.object({
  name: z.string().trim().min(1, '请填写菜谱名称'),
  servings: z.number().positive().max(100).optional(),
  prepMin: z.number().int().min(0).max(1440).optional().nullable(),
  cookMin: z.number().int().min(0).max(1440).optional().nullable(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional().nullable(),
  cuisine: z.string().trim().max(50).optional().nullable(),
  tasteTags: z.array(z.string().trim().min(1)).max(20).optional(),
  aliases: z.array(z.string().trim().min(1)).max(20).optional(),
  description: z.string().trim().max(5000).optional().nullable(),
  tags: z.array(z.string().trim().min(1)).max(30).optional(),
  categories: z.array(z.string().trim().min(1)).max(20).optional(),
  source: z.string().trim().max(30).optional(),
  sourceUrl: z.string().trim().max(1000).optional().nullable(),
  /** 灵感来源（表头「灵感源自…」） */
  attribution: z.string().trim().max(200).optional().nullable(),
  /** 成品量（克）——与配料总重不同（蒸发/滤渣），所以单独填 */
  yieldWeightG: z.number().finite().positive().max(1_000_000).optional().nullable(),
  /** 版本历史 */
  edition: z.string().trim().max(200).optional().nullable(),
  footnotes: z.array(footnoteSchema).max(30).optional(),
  ingredients: ingredientListSchema.optional(),
  steps: z.array(stepSchema).max(100).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存菜谱', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(recipeCreateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);
    const slug = await makeSlug(prisma, householdId, input.name);

    const ingredients = input.ingredients ?? [];
    // 统一成对象形态：步骤自带的「关联食材序号」用于把步骤落到菜谱表对应的食材行
    const steps = (input.steps ?? []).map((s) =>
      typeof s === 'string'
        ? { text: s, title: null as string | null, linkedIngredientOrders: [] as number[] }
        : { text: s.text, title: s.title ?? null, linkedIngredientOrders: s.linkedIngredientOrders ?? [] },
    );

    // 没匹配到食材库的先自动补录：库里已有就复用，没有就让 AI 估算后入库
    // （拿不到就记进 skipped，交给界面标黄；绝不因为补录失败而让保存失败）
    const autoIngest = await autoIngestFoods(
      prisma,
      ingredients.filter((ing) => ing.foodId == null).map((ing) => ing.foodName ?? ing.originalText ?? ''),
      { householdId },
    );
    const foodIdByName = new Map<string, number>();
    for (const item of [...autoIngest.linked, ...autoIngest.created]) foodIdByName.set(item.name, item.foodId);

    const recipeId = await prisma.$transaction(async (tx) => {
      const row = await tx.recipe.create({
        data: {
          householdId: BigInt(householdId),
          authorId: BigInt(auth.userId),
          name: input.name,
          slug,
          aliases: input.aliases ?? [],
          servings: input.servings ?? 1,
          prepMin: input.prepMin ?? null,
          cookMin: input.cookMin ?? null,
          difficulty: input.difficulty ?? null,
          cuisine: input.cuisine ?? null,
          tasteTags: input.tasteTags ?? [],
          description: input.description ?? null,
          source: input.source ?? 'manual',
          sourceUrl: input.sourceUrl ?? null,
          attribution: input.attribution ?? null,
          yieldWeightG: input.yieldWeightG ?? null,
          edition: input.edition ?? null,
          footnotes: input.footnotes ?? [],
          ingredients: ingredients.length
            ? { create: ingredients.map((ing, index) => mapIngredientCreate(ing, index, foodIdByName)) }
            : undefined,
          steps: steps.length
            ? { create: steps.map((s, index) => ({ idx: index + 1, text: s.text, title: s.title })) }
            : undefined,
        },
      });

      // 食材先建出来才知道 id，步骤的关联只能在之后回填
      await linkRecipeSteps(tx, row.id, steps);

      if (input.tags?.length) {
        for (const name of [...new Set(input.tags)]) {
          const tag = await tx.recipeTag.upsert({ where: { name }, update: {}, create: { name } });
          await tx.recipe.update({ where: { id: row.id }, data: { tags: { connect: { id: tag.id } } } });
        }
      }
      if (input.categories?.length) {
        for (const name of [...new Set(input.categories)]) {
          const category = await tx.recipeCategory.upsert({ where: { name }, update: {}, create: { name } });
          await tx.recipe.update({ where: { id: row.id }, data: { categories: { connect: { id: category.id } } } });
        }
      }

      return row.id;
    });

    // 保存后立刻物化营养（规格 C3）
    const nutrition = await computeAndSaveNutrition(recipeId);

    const detail = await prisma.recipe.findUniqueOrThrow({
      where: { id: recipeId },
      include: { tags: true, categories: true, nutrition: true },
    });

    const body = JSON.stringify({ data: { ...mapRecipeSummary(detail), nutrition, autoIngest } });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

function recipeOrder(sort: string): Prisma.RecipeOrderByWithRelationInput[] {
  switch (sort) {
    case 'created':
      return [{ createdAt: 'desc' }];
    case 'name':
      return [{ name: 'asc' }];
    case 'rating':
      return [{ rating: 'desc' }];
    case 'cooked':
      return [{ lastMadeAt: 'desc' }];
    default:
      return [{ updatedAt: 'desc' }];
  }
}

function mapRecipeSummary(row: {
  id: bigint;
  slug: string;
  name: string;
  aliases: string[];
  servings: number;
  prepMin: number | null;
  cookMin: number | null;
  difficulty: string | null;
  cuisine: string | null;
  tasteTags: string[];
  rating: number | null;
  isFavorite: boolean;
  source: string;
  lastMadeAt: Date | null;
  tags: Array<{ name: string }>;
  categories: Array<{ name: string }>;
  nutrition: { perServingKcal: number | null; protein: number | null; fat: number | null; carbs: number | null } | null;
}) {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    aliases: row.aliases,
    servings: row.servings,
    prepMin: row.prepMin,
    cookMin: row.cookMin,
    difficulty: row.difficulty,
    cuisine: row.cuisine,
    tasteTags: row.tasteTags,
    rating: row.rating,
    isFavorite: row.isFavorite,
    source: row.source,
    lastMadeAt: row.lastMadeAt ? row.lastMadeAt.toISOString() : null,
    tags: row.tags.map((t) => t.name),
    categories: row.categories.map((c) => c.name),
    perServingKcal: row.nutrition?.perServingKcal ?? null,
    macros: row.nutrition
      ? { protein: row.nutrition.protein, fat: row.nutrition.fat, carbs: row.nutrition.carbs }
      : null,
  };
}

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}

/** 生成 household 内唯一 slug：名称转写 + 短随机后缀 */
async function makeSlug(prisma: PrismaClient, householdId: number, name: string): Promise<string> {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'recipe';

  for (let i = 0; i < 5; i++) {
    const candidate = `${base}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const exists = await prisma.recipe.findFirst({
      where: { householdId: BigInt(householdId), slug: candidate },
      select: { id: true },
    });
    if (!exists) return candidate;
  }
  return `${base}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * pg_trgm 相关度检索（规格 §4.10.3）。
 *
 * 与 /api/foods、/api/exercises 同一套做法：
 *  - `similarity()` 打分并降序排序（比 ILIKE 更贴近"相关性"）
 *  - 名称、别名、口味标签都参与打分
 *  - 扩展没装（返回值不是数组）时返回 null，由上层退化为 contains
 */
async function rankedRecipeIds(
  prisma: PrismaClient,
  q: string,
  householdId: bigint,
): Promise<number[] | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT r.id
      FROM recipe r
      WHERE r.household_id = ${householdId}
        AND r.deleted_at IS NULL
        AND (
          r.name % ${q}
          OR r.name ILIKE ${'%' + q + '%'}
          OR ${q} = ANY (COALESCE(r.aliases, ARRAY[]::text[]))
          OR EXISTS (
            SELECT 1 FROM recipe_tag rt
            WHERE rt.recipe_id = r.id
              AND (rt.name % ${q} OR rt.name ILIKE ${'%' + q + '%'})
          )
        )
      ORDER BY GREATEST(
        similarity(r.name, ${q}),
        similarity(COALESCE(array_to_string(r.aliases, ' '), ''), ${q}),
        COALESCE((
          SELECT MAX(similarity(rt.name, ${q}))
            FROM recipe_tag rt
            WHERE rt.recipe_id = r.id
        ), 0)
      ) DESC
      LIMIT 200
    `;
    return rows.map((r) => Number(r.id));
  } catch {
    // pg_trgm 没装：退化为 contains
    return null;
  }
}
