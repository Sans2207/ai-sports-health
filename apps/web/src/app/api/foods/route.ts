/**
 * /api/foods —— 自有食材库（规格 §8.7 / §3.4 D1）
 *
 * GET  ?q（名称与别名模糊检索）&category&page&pageSize
 * POST 新建食材（可带别名 aliases 与单位换算 conversions）
 *
 * 检索优先用 pg_trgm 的 similarity() 排序（D1 建议），扩展未安装时退化为 contains。
 */

import { z } from 'zod';
import type { Prisma, PrismaClient } from '@ash/db';
import { isFoodNutrientPanel, sanitizePanelValues } from '@ash/core/nutrition/index';
import type { FoodNutrientPanel } from '@ash/core/nutrition/index';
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

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim();
    const category = url.searchParams.get('category')?.trim() || null;
    const { page, pageSize, skip } = readPagination(url);

    if (currentDataSource() === 'demo') {
      return okList([], { total: 0, page, pageSize });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    // pg_trgm 排序检索；扩展缺失时返回 null，走 contains 兜底
    const rankedIds = q ? await rankedFoodIds(prisma, q) : null;

    const and: Prisma.FoodWhereInput[] = [
      { deletedAt: null },
      { OR: [{ householdId: null }, { householdId: BigInt(householdId) }] },
    ];
    if (category) and.push({ category });
    if (rankedIds && rankedIds.length > 0) {
      and.push({ id: { in: rankedIds.map((id) => BigInt(id)) } });
    } else if (q) {
      and.push({
        OR: [{ name: { contains: q } }, { aliases: { some: { alias: { contains: q } } } }],
      });
    }

    const where = { AND: and };

    const total = await prisma.food.count({ where });
    const rows = await prisma.food.findMany({
      where,
      include: { aliases: true, conversions: true },
      orderBy: { id: 'asc' },
      skip,
      take: pageSize,
    });

    // 命中 trgm 排序时，以相关度顺序返回
    const items =
      rankedIds && rankedIds.length > 0
        ? rankedIds
            .map((id) => rows.find((row) => Number(row.id) === id))
            .filter((row): row is (typeof rows)[number] => Boolean(row))
        : rows;

    return okList(items.map(mapFood), { total, page, pageSize });
  });
}

/* ----------------------------- POST ----------------------------- */

const foodCreateSchema = z.object({
  name: z.string().trim().min(1, '请填写食材名称'),
  category: z.string().trim().max(50).optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  barcode: z.string().trim().max(64).optional().nullable(),
  kcal100g: z.number().finite(),
  protein100g: z.number().finite(),
  fat100g: z.number().finite(),
  carbs100g: z.number().finite(),
  saturatedFat100g: z.number().finite().optional().nullable(),
  sugar100g: z.number().finite().optional().nullable(),
  fiber100g: z.number().finite().optional().nullable(),
  sodium100g: z.number().finite().optional().nullable(),
  cholesterol100g: z.number().finite().optional().nullable(),
  isVegan: z.boolean().optional(),
  isVegetarian: z.boolean().optional(),
  source: z.string().trim().max(30).optional(),
  confidence: z.enum(['confirmed', 'ai_estimated']).optional(),
  aliases: z.array(z.string().trim().min(1)).max(20).optional(),
  conversions: z
    .array(z.object({ unitId: z.number().int().positive(), grams: z.number().positive() }))
    .max(50)
    .optional(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存食材；请在 .env 设置 DATA_SOURCE=database 后重试', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;

    const parsed = validate(foodCreateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    // 单位必须存在，否则给出人话错误（而不是外键报错）
    if (input.conversions?.length) {
      const unitIds = [...new Set(input.conversions.map((c) => c.unitId))];
      const found = await prisma.unit.count({ where: { id: { in: unitIds.map((id) => BigInt(id)) } } });
      if (found !== unitIds.length) {
        return fail('invalid_args', '换算里包含不存在的单位，请先在设置里补录单位', 400);
      }
    }

    if (input.barcode) {
      const dup = await prisma.food.findFirst({ where: { barcode: input.barcode, deletedAt: null } });
      if (dup) {
        return fail('conflict', '该条码已存在对应食材，请直接使用或改用其他条码', 409);
      }
    }

    const row = await prisma.food.create({
      data: {
        name: input.name,
        category: input.category ?? null,
        brand: input.brand ?? null,
        barcode: input.barcode ?? null,
        kcal100g: input.kcal100g,
        protein100g: input.protein100g,
        fat100g: input.fat100g,
        carbs100g: input.carbs100g,
        saturatedFat100g: input.saturatedFat100g ?? null,
        sugar100g: input.sugar100g ?? null,
        fiber100g: input.fiber100g ?? null,
        sodium100g: input.sodium100g ?? null,
        cholesterol100g: input.cholesterol100g ?? null,
        isVegan: input.isVegan ?? false,
        isVegetarian: input.isVegetarian ?? false,
        source: input.source ?? 'manual',
        confidence: input.confidence ?? 'confirmed',
        householdId: BigInt(householdId),
        aliases: input.aliases?.length
          ? { create: [...new Set(input.aliases)].map((alias) => ({ alias })) }
          : undefined,
        conversions: input.conversions?.length
          ? { create: input.conversions.map((c) => ({ unitId: BigInt(c.unitId), grams: c.grams })) }
          : undefined,
      },
      include: { aliases: true, conversions: true },
    });

    const body = JSON.stringify({ data: mapFood(row) });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, {
      status: 201,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

interface FoodRow {
  id: bigint;
  name: string;
  category: string | null;
  brand: string | null;
  barcode: string | null;
  kcal100g: number | null;
  protein100g: number | null;
  fat100g: number | null;
  saturatedFat100g: number | null;
  carbs100g: number | null;
  fiber100g: number | null;
  sugar100g: number | null;
  sodium100g: number | null;
  cholesterol100g: number | null;
  /** 完整营养面板（中国食物成分表 36 项里超出上面那些列的部分），见 core 的 FoodNutrientPanel */
  nutrients: unknown;
  sourceRef: string | null;
  confidence: string;
  source: string;
  aliases: Array<{ alias: string }>;
  conversions: Array<{ unitId: bigint; grams: number }>;
}

function mapFood(row: FoodRow) {
  return {
    id: Number(row.id),
    name: row.name,
    category: row.category,
    brand: row.brand,
    barcode: row.barcode,
    nutrition: {
      kcal100g: row.kcal100g,
      protein100g: row.protein100g,
      fat100g: row.fat100g,
      saturatedFat100g: row.saturatedFat100g,
      carbs100g: row.carbs100g,
      fiber100g: row.fiber100g,
      sugar100g: row.sugar100g,
      sodium100g: row.sodium100g,
      cholesterol100g: row.cholesterol100g,
    },
    nutrients: mapNutrientPanel(row.nutrients),
    sourceRef: row.sourceRef,
    confidence: row.confidence,
    source: row.source,
    aliases: row.aliases.map((a) => a.alias),
    conversions: row.conversions.map((c) => ({ unitId: Number(c.unitId), grams: c.grams })),
  };
}

/** Prisma 的 Json 列读出来是 unknown；只保留字典认识的键，脏数据不进前端 */
function mapNutrientPanel(input: unknown): FoodNutrientPanel | null {
  if (!isFoodNutrientPanel(input)) return null;
  return {
    source: input.source,
    nameEn: input.nameEn,
    categorySub: input.categorySub,
    values: sanitizePanelValues(input.values),
  };
}

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}

/** pg_trgm 相关度检索；扩展未安装时返回 null 交由上层退化 */
async function rankedFoodIds(prisma: PrismaClient, q: string): Promise<number[] | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id
      FROM food
      WHERE deleted_at IS NULL
        AND (
          name % ${q} OR name ILIKE ${'%' + q + '%'}
          OR EXISTS (
            SELECT 1 FROM food_alias fa
            WHERE fa.food_id = food.id AND (fa.alias % ${q} OR fa.alias ILIKE ${'%' + q + '%'})
          )
        )
      ORDER BY GREATEST(
        similarity(name, ${q}),
        COALESCE((SELECT MAX(similarity(alias, ${q})) FROM food_alias fa WHERE fa.food_id = food.id), 0)
      ) DESC
      LIMIT 200
    `;
    return rows.map((r) => Number(r.id));
  } catch {
    return null;
  }
}
