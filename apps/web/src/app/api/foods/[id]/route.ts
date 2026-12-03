/**
 * /api/foods/[id] —— 单个食材：修改 / 软删除（规格 §8.7 / §3.4 D1）
 *
 * PUT    修改字段（可整体替换别名 aliases 与单位换算 conversions）
 * DELETE 软删除（写 deleted_at，历史引用不受影响）
 */

import { z } from 'zod';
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

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

/* ----------------------------- PUT ----------------------------- */

const foodUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  category: z.string().trim().max(50).optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  barcode: z.string().trim().max(64).optional().nullable(),
  kcal100g: z.number().finite().optional(),
  protein100g: z.number().finite().optional(),
  fat100g: z.number().finite().optional(),
  carbs100g: z.number().finite().optional(),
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

export async function PUT(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改食材', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const foodId = Number(id);
    if (!Number.isInteger(foodId) || foodId <= 0) {
      return fail('invalid_args', '食材编号不合法', 400);
    }

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(foodUpdateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const existing = await prisma.food.findFirst({ where: { id: BigInt(foodId), deletedAt: null } });
    if (!existing) return fail('not_found', '找不到这个食材，可能已被删除', 404);

    if (input.conversions?.length) {
      const unitIds = [...new Set(input.conversions.map((c) => c.unitId))];
      const found = await prisma.unit.count({ where: { id: { in: unitIds.map((u) => BigInt(u)) } } });
      if (found !== unitIds.length) {
        return fail('invalid_args', '换算里包含不存在的单位，请先在设置里补录单位', 400);
      }
    }

    const row = await prisma.$transaction(async (tx) => {
      if (input.aliases) {
        await tx.foodAlias.deleteMany({ where: { foodId: BigInt(foodId) } });
      }
      if (input.conversions) {
        await tx.foodUnitConversion.deleteMany({ where: { foodId: BigInt(foodId) } });
      }

      return tx.food.update({
        where: { id: BigInt(foodId) },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.brand !== undefined ? { brand: input.brand } : {}),
          ...(input.barcode !== undefined ? { barcode: input.barcode } : {}),
          ...(input.kcal100g !== undefined ? { kcal100g: input.kcal100g } : {}),
          ...(input.protein100g !== undefined ? { protein100g: input.protein100g } : {}),
          ...(input.fat100g !== undefined ? { fat100g: input.fat100g } : {}),
          ...(input.carbs100g !== undefined ? { carbs100g: input.carbs100g } : {}),
          ...(input.saturatedFat100g !== undefined ? { saturatedFat100g: input.saturatedFat100g } : {}),
          ...(input.sugar100g !== undefined ? { sugar100g: input.sugar100g } : {}),
          ...(input.fiber100g !== undefined ? { fiber100g: input.fiber100g } : {}),
          ...(input.sodium100g !== undefined ? { sodium100g: input.sodium100g } : {}),
          ...(input.cholesterol100g !== undefined ? { cholesterol100g: input.cholesterol100g } : {}),
          ...(input.isVegan !== undefined ? { isVegan: input.isVegan } : {}),
          ...(input.isVegetarian !== undefined ? { isVegetarian: input.isVegetarian } : {}),
          ...(input.source !== undefined ? { source: input.source } : {}),
          ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
          ...(input.aliases?.length
            ? { aliases: { create: [...new Set(input.aliases)].map((alias) => ({ alias })) } }
            : {}),
          ...(input.conversions?.length
            ? { conversions: { create: input.conversions.map((c) => ({ unitId: BigInt(c.unitId), grams: c.grams })) } }
            : {}),
        },
        include: { aliases: true, conversions: true },
      });
    });

    const body = JSON.stringify({ data: mapFood(row) });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ---------------------------- DELETE ---------------------------- */

export async function DELETE(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法删除食材', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const foodId = Number(id);
    if (!Number.isInteger(foodId) || foodId <= 0) {
      return fail('invalid_args', '食材编号不合法', 400);
    }

    const { prisma } = await import('@ash/db');
    const existing = await prisma.food.findFirst({ where: { id: BigInt(foodId), deletedAt: null } });
    if (!existing) return fail('not_found', '找不到这个食材，可能已被删除', 404);

    await prisma.food.update({ where: { id: BigInt(foodId) }, data: { deletedAt: new Date() } });

    return ok({ id: foodId, message: '已删除（软删除，历史记录不受影响）' });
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
  carbs100g: number | null;
  fiber100g: number | null;
  sugar100g: number | null;
  sodium100g: number | null;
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
      carbs100g: row.carbs100g,
      fiber100g: row.fiber100g,
      sugar100g: row.sugar100g,
      sodium100g: row.sodium100g,
    },
    confidence: row.confidence,
    source: row.source,
    aliases: row.aliases.map((a) => a.alias),
    conversions: row.conversions.map((c) => ({ unitId: Number(c.unitId), grams: c.grams })),
  };
}
