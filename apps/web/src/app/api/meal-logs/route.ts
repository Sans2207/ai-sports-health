/**
 * /api/meal-logs —— 饮食日志（规格 §8.7 / §3.3 C5）
 *
 * GET  ?date=YYYY-MM-DD：按餐次分组返回，含当日合计
 * POST 记一餐：按菜谱（servings）或按食材克重（grams）
 *
 * ⚠️ 必须写**营养快照**（kcal/protein/fat/carbs）：删菜谱 / 改食材不能影响历史记录（规格 §7.3）。
 */

import { z } from 'zod';
import { nutritionForGrams } from '@ash/core/nutrition/index';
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

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const date = url.searchParams.get('date')?.trim() || todayIso();

    if (currentDataSource() === 'demo') {
      return ok({ date, meals: [], summary: { kcal: 0, protein: 0, fat: 0, carbs: 0 } });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const day = new Date(date);
    if (Number.isNaN(day.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    const rows = await prisma.mealLog.findMany({
      where: { userId: BigInt(auth.userId), date: day, deletedAt: null },
      orderBy: { id: 'asc' },
    });

    const meals = rows.map((row) => ({
      id: Number(row.id),
      date,
      mealType: row.mealType,
      recipeId: row.recipeId ? Number(row.recipeId) : null,
      servings: row.servings,
      foodId: row.foodId ? Number(row.foodId) : null,
      grams: row.grams,
      snapshot: {
        kcal: row.kcal,
        protein: row.protein,
        fat: row.fat,
        carbs: row.carbs,
      },
      note: row.note,
      source: row.source,
    }));

    const summary = meals.reduce(
      (acc, m) => ({
        kcal: acc.kcal + (m.snapshot.kcal ?? 0),
        protein: acc.protein + (m.snapshot.protein ?? 0),
        fat: acc.fat + (m.snapshot.fat ?? 0),
        carbs: acc.carbs + (m.snapshot.carbs ?? 0),
      }),
      { kcal: 0, protein: 0, fat: 0, carbs: 0 },
    );

    const byMealType = MEAL_TYPES.map((type) => ({
      mealType: type,
      items: meals.filter((m) => m.mealType === type),
    }));

    return ok({
      date,
      meals,
      byMealType,
      summary: {
        kcal: Math.round(summary.kcal),
        protein: round1(summary.protein),
        fat: round1(summary.fat),
        carbs: round1(summary.carbs),
      },
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const mealLogCreateSchema = z
  .object({
    date: z.string().trim().optional(),
    mealType: z.enum(MEAL_TYPES),
    recipeId: z.number().int().positive().optional().nullable(),
    servings: z.number().positive().max(50).optional().nullable(),
    foodId: z.number().int().positive().optional().nullable(),
    grams: z.number().positive().max(10000).optional().nullable(),
    note: z.string().trim().max(200).optional().nullable(),
    source: z.enum(['manual', 'voice', 'photo', 'ai']).optional(),
  })
  .refine((v) => (v.recipeId != null) !== (v.foodId != null), {
    message: '请二选一：按菜谱（recipeId）或按食材克重（foodId）',
  });

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法记录饮食', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(mealLogCreateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const date = input.date ? new Date(input.date) : new Date(todayIso());
    if (Number.isNaN(date.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    let snapshot = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    let servings: number | null = null;
    let grams: number | null = null;

    if (input.recipeId != null) {
      servings = input.servings ?? 1;
      const nutrition = await prisma.recipeNutrition.findUnique({ where: { recipeId: BigInt(input.recipeId) } });
      if (!nutrition || nutrition.perServingKcal == null) {
        return fail('invalid_args', '这道菜谱还没有营养数据，请先在菜谱里补全食材并保存', 400);
      }
      snapshot = {
        kcal: (nutrition.perServingKcal ?? 0) * servings,
        protein: (nutrition.protein ?? 0) * servings,
        fat: (nutrition.fat ?? 0) * servings,
        carbs: (nutrition.carbs ?? 0) * servings,
      };
    } else {
      grams = input.grams ?? 100;
      const food = await prisma.food.findFirst({ where: { id: BigInt(input.foodId!), deletedAt: null } });
      if (!food) return fail('not_found', '找不到这个食材', 404);
      if (food.kcal100g == null) {
        return fail('invalid_args', '这个食材没有营养数据，请先补录后再记录', 400);
      }
      const n = nutritionForGrams(
        {
          calories: food.kcal100g,
          proteinContent: food.protein100g,
          fatContent: food.fat100g,
          carbohydrateContent: food.carbs100g,
        },
        grams,
      );
      snapshot = {
        kcal: n.calories,
        protein: n.proteinContent,
        fat: n.fatContent,
        carbs: n.carbohydrateContent,
      };
    }

    const row = await prisma.mealLog.create({
      data: {
        userId: BigInt(auth.userId),
        date,
        mealType: input.mealType,
        recipeId: input.recipeId ? BigInt(input.recipeId) : null,
        servings,
        foodId: input.foodId ? BigInt(input.foodId) : null,
        grams,
        // 快照（历史不可变，规格 §7.3）
        kcal: Math.round(snapshot.kcal),
        protein: round1(snapshot.protein),
        fat: round1(snapshot.fat),
        carbs: round1(snapshot.carbs),
        note: input.note ?? null,
        source: input.source ?? 'manual',
      },
    });

    const data = {
      id: Number(row.id),
      date: input.date ?? todayIso(),
      mealType: row.mealType,
      recipeId: row.recipeId ? Number(row.recipeId) : null,
      servings: row.servings,
      foodId: row.foodId ? Number(row.foodId) : null,
      grams: row.grams,
      snapshot: { kcal: row.kcal, protein: row.protein, fat: row.fat, carbs: row.carbs },
      note: row.note,
      source: row.source,
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
