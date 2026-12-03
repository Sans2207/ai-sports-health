/**
 * /api/ai/embeddings —— 语义检索与向量化（规格 §8.1 知识层、§6 决策 #2）
 *
 * GET  ?q=清淡的高蛋白菜   → 语义检索菜谱（没配 embedding 模型时返回 available:false + 原因）
 * POST { action: 'index', ownerType, ownerId, text }          单条向量化
 * POST { action: 'index', ownerType, ownerId }                单条重建（文本从库里拼）
 * POST { action: 'reindex' }                                  全量重建（菜谱 + 食材）
 * POST { action: 'search', query, ownerType, limit }          语义检索（等价于 GET，便于长查询）
 */

import { z } from 'zod';
import { buildFoodEmbeddingText, buildRecipeEmbeddingText } from '@ash/ai';
import { guarded, ok, fail, readJson, validate, requireUser } from '@/lib/api';
import { embedText, getVectorStore, reindexAll } from '@/lib/ai/vector-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 向量索引的条目类型。
 * `note` = 私人常识/物件条目（无对应数据表，纯文本），例如"我的玻璃饭盒尺寸/容量"；
 * 它只走 `index`（必须显式传 text），不参与全量 reindex（`vector-store.reindexAll` 只扫 recipe/food），
 * 所以重建索引不会把它清掉。
 */
const ownerTypeSchema = z.enum(['recipe', 'food', 'workout', 'note']);

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const query = url.searchParams.get('q')?.trim() ?? '';
    const ownerType = ownerTypeSchema.catch('recipe').parse(url.searchParams.get('ownerType') ?? 'recipe');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 10) || 10, 1), 50);

    if (!query) return fail('invalid_args', '请提供检索内容（?q=）', 400);

    const embedded = await embedText(query);
    if (!embedded.ok) {
      // 没配模型不算错误：明确告诉前端"语义检索不可用"，让它退回结构化检索
      return ok({
        available: false,
        reason: embedded.error,
        hint: '语义检索需要单独配置一个「文本嵌入」用途的模型；关键词检索与菜谱/食材库功能不受影响。',
        results: [],
      });
    }

    const store = await getVectorStore();
    const results = await store.search(embedded.embedding!, ownerType, limit);

    return ok({
      available: true,
      model: embedded.model,
      ownerType,
      query,
      results,
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('search'),
    query: z.string().min(1).max(500),
    ownerType: ownerTypeSchema.default('recipe'),
    limit: z.number().int().min(1).max(50).default(10),
  }),
  z.object({
    action: z.literal('index'),
    ownerType: ownerTypeSchema,
    ownerId: z.number().int().positive(),
    /** 不传则从库里现拼文本 */
    text: z.string().min(1).max(8000).optional(),
  }),
  z.object({
    action: z.literal('reindex'),
    limit: z.number().int().min(1).max(2000).default(500),
  }),
  z.object({
    action: z.literal('remove'),
    ownerType: ownerTypeSchema,
    ownerId: z.number().int().positive(),
  }),
]);

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = validate(bodySchema, body.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    switch (input.action) {
      case 'search': {
        const embedded = await embedText(input.query);
        if (!embedded.ok) {
          return ok({ available: false, reason: embedded.error, results: [] });
        }
        const store = await getVectorStore();
        const results = await store.search(embedded.embedding!, input.ownerType, input.limit);
        return ok({ available: true, model: embedded.model, results });
      }

      case 'index': {
        const text = input.text ?? (await buildTextFromDb(input.ownerType, input.ownerId));
        if (!text) return fail('not_found', '找不到对应的记录，无法生成向量文本', 404);

        const embedded = await embedText(text);
        if (!embedded.ok) return fail('upstream_failed', embedded.error ?? '向量化失败', 502);

        const store = await getVectorStore();
        await store.upsert(
          { ownerType: input.ownerType, ownerId: input.ownerId, contentText: text },
          embedded.embedding!,
        );

        return ok({
          ownerType: input.ownerType,
          ownerId: input.ownerId,
          model: embedded.model,
          textPreview: text.slice(0, 120),
          message: '已写入向量索引',
        });
      }

      case 'reindex': {
        const summary = await reindexAll({ limit: input.limit });
        if (summary.indexed === 0 && summary.failed > 0) {
          return fail('upstream_failed', summary.skipped[0] ?? '全量向量化失败', 502);
        }
        return ok({
          ...summary,
          message: `已重建 ${summary.indexed} 条向量索引${summary.failed > 0 ? `，${summary.failed} 条失败` : ''}`,
        });
      }

      case 'remove': {
        const store = await getVectorStore();
        await store.remove(input.ownerType, input.ownerId);
        return ok({ message: '已删除该条向量索引' });
      }
    }
  });
}

/** 从库里现拼 embedding 文本（保证与检索侧的文本构造逻辑一致） */
async function buildTextFromDb(ownerType: 'recipe' | 'food' | 'workout' | 'note', ownerId: number): Promise<string | null> {
  const { prisma } = await import('@ash/db');

  if (ownerType === 'recipe') {
    const recipe = await prisma.recipe.findUnique({
      where: { id: BigInt(ownerId) },
      include: { tags: true, categories: true, ingredients: true },
    });
    if (!recipe) return null;
    return buildRecipeEmbeddingText({
      name: recipe.name,
      aliases: recipe.aliases,
      cuisine: recipe.cuisine,
      tasteTags: recipe.tasteTags,
      categories: recipe.categories.map((c) => c.name),
      ingredientNames: recipe.ingredients.map((i) => i.originalText ?? '').filter(Boolean),
      description: recipe.description,
    });
  }

  if (ownerType === 'food') {
    const food = await prisma.food.findUnique({ where: { id: BigInt(ownerId) }, include: { aliases: true } });
    if (!food) return null;
    return buildFoodEmbeddingText({
      name: food.name,
      aliases: food.aliases.map((a) => a.alias),
      category: food.category,
      brand: food.brand,
    });
  }

  // workout：用运动类型 + 备注拼一段便于"回忆式"检索的文本
  const workout = await prisma.workoutSession.findUnique({ where: { id: BigInt(ownerId) } });
  if (!workout) return null;
  return [
    `${workout.startAt.toISOString().slice(0, 10)} ${workout.sportType}`,
    workout.notes ? `备注：${workout.notes}` : '',
    workout.tags.length ? `标签：${workout.tags.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
