/**
 * /api/meal-logs/copy —— 「和昨天一样」快捷复制（规格 §8.7 / §3.3 C5）
 *
 * POST { fromDate, toDate }：把 fromDate 的全部饮食日志整批复制到 toDate。
 * 快照一并复制，保证 toDate 的历史独立于源记录。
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

const copySchema = z.object({
  fromDate: z.string().trim().min(1, '请提供来源日期'),
  toDate: z.string().trim().min(1, '请提供目标日期'),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法复制饮食日志', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(copySchema, json.body);
    if (!parsed.ok) return parsed.response;
    const { fromDate, toDate } = parsed.data;

    if (fromDate === toDate) {
      return fail('invalid_args', '来源日期和目标日期相同，无需复制', 400);
    }

    const from = new Date(fromDate);
    const to = new Date(toDate);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return fail('invalid_args', '日期格式不正确', 400);
    }

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');

    const source = await prisma.mealLog.findMany({
      where: { userId: BigInt(auth.userId), date: from, deletedAt: null },
      orderBy: { id: 'asc' },
    });

    if (source.length === 0) {
      return fail('not_found', '来源日期没有可复制的饮食记录', 404);
    }

    const created = await prisma.$transaction(
      source.map((row) =>
        prisma.mealLog.create({
          data: {
            userId: BigInt(auth.userId),
            date: to,
            mealType: row.mealType,
            recipeId: row.recipeId,
            servings: row.servings,
            foodId: row.foodId,
            grams: row.grams,
            // 快照照抄，保持历史独立
            kcal: row.kcal,
            protein: row.protein,
            fat: row.fat,
            carbs: row.carbs,
            note: row.note,
            source: row.source === 'ai' || row.source === 'photo' ? row.source : 'manual',
          },
        }),
      ),
    );

    const data = {
      fromDate,
      toDate,
      copied: created.length,
      items: created.map((row) => ({ id: Number(row.id), mealType: row.mealType })),
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}
