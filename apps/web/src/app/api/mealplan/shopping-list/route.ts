/**
 * /api/mealplan/shopping-list —— 按周生成购物清单（规格 §8.7 / §3.3 C4、C6）
 *
 * POST { week=YYYY-Www } 或 { from, to }：汇总该周备餐计划里所有菜谱的食材用量，
 * **合并同类项**（同食材同单位相加），再按**货架分组**（蔬果/肉蛋/乳制品/调味/冷冻/日用品）
 * 写入 shopping_list + shopping_item。
 */

import { z } from 'zod';
import { SHELF_GROUPS } from '@ash/core/domain/index';
import type { ShelfGroup } from '@ash/core/domain/index';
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

const bodySchema = z.object({
  week: z.string().trim().optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  listName: z.string().trim().max(60).optional(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法生成购物清单', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(bodySchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const range = resolveRange(input);
    if (!range) return fail('invalid_args', '请提供合法的 week=YYYY-Www 或 from/to 日期', 400);

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const plan = await prisma.mealPlan.findFirst({ where: { householdId: BigInt(householdId) } });
    if (!plan) return fail('not_found', '该时间段没有备餐计划，无法生成购物清单', 404);

    const entries = await prisma.mealPlanEntry.findMany({
      where: { planId: plan.id, date: { gte: range.start, lt: range.endExclusive }, recipeId: { not: null } },
    });
    const recipeIds = [...new Set(entries.map((e) => e.recipeId!).map((id) => id))];
    if (recipeIds.length === 0) {
      return fail('not_found', '该时间段的备餐计划里没有安排菜谱，无法生成购物清单', 404);
    }

    // 同一菜谱可能被安排多次 → 按出现次数累计份数
    const servingsMultiplier = new Map<string, number>();
    for (const entry of entries) {
      const key = String(entry.recipeId);
      const servings = entry.servings && entry.servings > 0 ? entry.servings : 1;
      servingsMultiplier.set(key, (servingsMultiplier.get(key) ?? 0) + servings);
    }

    const recipes = await prisma.recipe.findMany({
      where: { id: { in: recipeIds }, deletedAt: null },
      include: { ingredients: { include: { unit: true } } },
    });

    // schema 里 RecipeIngredient 无 food 关联，食材名/分类单独查
    const foodIds = [
      ...new Set(
        recipes
          .flatMap((r) => r.ingredients.map((i) => i.foodId))
          .filter((x): x is bigint => x != null),
      ),
    ];
    const foods = foodIds.length
      ? await prisma.food.findMany({ where: { id: { in: foodIds } }, select: { id: true, name: true, category: true } })
      : [];
    const foodMap = new Map(foods.map((f) => [Number(f.id), f]));

    // 合并同类项：(foodId 或 标签+单位) → 累计用量
    interface AggItem {
      foodId: bigint | null;
      unitId: bigint | null;
      label: string;
      category: string | null;
      quantity: number;
      hasQuantity: boolean;
      sourceRecipeIds: Set<number>;
    }
    const merged = new Map<string, AggItem>();

    for (const recipe of recipes) {
      const times = servingsMultiplier.get(String(recipe.id)) ?? 1;
      const perServingScale = times / (recipe.servings > 0 ? recipe.servings : 1);
      for (const ing of recipe.ingredients) {
        const food = ing.foodId ? foodMap.get(Number(ing.foodId)) : undefined;
        const name = food?.name ?? ing.originalText ?? '未命名食材';
        const key = ing.foodId ? `f:${ing.foodId}:${ing.unitId ?? 0}` : `n:${name}:${ing.unitId ?? 0}`;
        const existing = merged.get(key);
        const scaledQty = ing.quantity != null ? ing.quantity * perServingScale : null;

        if (existing) {
          if (scaledQty != null) {
            existing.quantity += scaledQty;
            existing.hasQuantity = true;
          }
          existing.sourceRecipeIds.add(Number(recipe.id));
        } else {
          merged.set(key, {
            foodId: ing.foodId,
            unitId: ing.unitId,
            label: name,
            category: food?.category ?? null,
            quantity: scaledQty ?? 0,
            hasQuantity: scaledQty != null,
            sourceRecipeIds: new Set([Number(recipe.id)]),
          });
        }
      }
    }

    const items = [...merged.values()].map((item) => ({
      ...item,
      shelfGroup: shelfGroupFor(item.category, item.label),
    }));

    // 按货架分组顺序排序写库
    items.sort((a, b) => SHELF_GROUPS.indexOf(a.shelfGroup) - SHELF_GROUPS.indexOf(b.shelfGroup) || a.label.localeCompare(b.label));

    const listName = input.listName ?? `购物清单（${range.label}）`;

    const listId = await prisma.$transaction(async (tx) => {
      const list = await tx.shoppingList.create({ data: { householdId: BigInt(householdId), name: listName } });
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        await tx.shoppingItem.create({
          data: {
            listId: list.id,
            foodId: item.foodId,
            unitId: item.unitId,
            label: item.label,
            quantity: item.hasQuantity ? round2(item.quantity) : null,
            shelfGroup: item.shelfGroup,
            order: i + 1,
            sourceRecipeIds: [...item.sourceRecipeIds].map((id) => BigInt(id)),
          },
        });
      }
      return list.id;
    });

    const grouped: Record<string, Array<{ label: string; quantity: number | null; unitId: number | null }>> = {};
    for (const group of SHELF_GROUPS) grouped[group] = [];
    for (const item of items) {
      grouped[item.shelfGroup]!.push({
        label: item.label,
        quantity: item.hasQuantity ? round2(item.quantity) : null,
        unitId: item.unitId ? Number(item.unitId) : null,
      });
    }

    const data = {
      listId: Number(listId),
      name: listName,
      totalItems: items.length,
      grouped,
      notice: '已按货架分组写入购物清单；同食材同单位已合并。数量空白的表示原菜谱记为「适量」。',
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}

function resolveRange(input: { week?: string; from?: string; to?: string }): {
  start: Date;
  endExclusive: Date;
  label: string;
} | null {
  if (input.week) {
    const range = isoWeekRange(input.week);
    return range ? { ...range, label: input.week } : null;
  }
  if (input.from && input.to) {
    const start = new Date(input.from);
    const to = new Date(input.to);
    if (Number.isNaN(start.getTime()) || Number.isNaN(to.getTime())) return null;
    const endExclusive = new Date(to);
    endExclusive.setDate(endExclusive.getDate() + 1);
    return { start, endExclusive, label: `${input.from}~${input.to}` };
  }
  const current = isoWeekRange(toIsoWeek(new Date()));
  return current ? { ...current, label: toIsoWeek(new Date()) } : null;
}

/** 货架分组推断：优先食材分类，其次名称关键词，最后归入日用品 */
function shelfGroupFor(category: string | null, name: string): ShelfGroup {
  const cat = (category ?? '').toLowerCase();
  const text = `${cat} ${name}`;

  const rules: Array<{ group: ShelfGroup; keywords: string[] }> = [
    { group: '冷冻', keywords: ['冷冻', '速冻', '冰淇淋', '雪糕'] },
    { group: '乳制品', keywords: ['乳', '奶', '芝士', '奶酪', '黄油', '酸奶'] },
    {
      group: '肉蛋',
      keywords: ['肉', '鸡', '牛', '猪', '羊', '鱼', '虾', '蟹', '蛋', '贝', '海鲜', '水产', '培根', '香肠'],
    },
    {
      group: '调味',
      keywords: ['盐', '糖', '油', '酱', '醋', '料酒', '胡椒', '味精', '生抽', '老抽', '香料', '蚝油', '调味'],
    },
    {
      group: '蔬果',
      keywords: ['菜', '瓜', '果', '葱', '姜', '蒜', '椒', '薯', '芽', '菌', '菇', '薯', '菜', '豆腐', '水果', '蔬菜'],
    },
  ];

  for (const rule of rules) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) return rule.group;
  }
  return '日用品';
}

function isoWeekRange(week: string): { start: Date; endExclusive: Date } | null {
  const match = /^(\d{4})-W(\d{1,2})$/.exec(week);
  if (!match) return null;
  const year = Number(match[1]);
  const weekNo = Number(match[2]);
  if (weekNo < 1 || weekNo > 53) return null;

  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() || 7;
  const week1Monday = new Date(year, 0, 4 - jan4Day + 1);
  week1Monday.setHours(0, 0, 0, 0);

  const start = new Date(week1Monday);
  start.setDate(week1Monday.getDate() + (weekNo - 1) * 7);
  const endExclusive = new Date(start);
  endExclusive.setDate(start.getDate() + 7);
  return { start, endExclusive };
}

function toIsoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
