/**
 * 向量检索落地（规格 §6 关键架构决策 #2：pgvector 而非独立向量库）
 *
 * 实现 `@ash/ai` 的 `VectorSearchPort`：
 *  - 向量列 `embedding vector(1536)` 由 `sql/003_indexes.sql` 用原生 SQL 添加
 *  - 近邻检索用 `<=>`（cosine distance），配合 ivfflat 索引
 *  - 只有当配置了 purpose='embedding' 的模型时才可用；没配就返回"不可用"，
 *    让上层退回结构化检索（**不做假的语义检索**）
 */

import {
  EMBEDDING_DIMENSIONS,
  type EmbeddingRecord,
  type VectorSearchPort,
} from '@ash/ai';
import { loadProviderConfig } from './runtime';

/* ------------------------------------------------------------------ */
/* 向量化                                                              */
/* ------------------------------------------------------------------ */

export interface EmbedResult {
  ok: boolean;
  embedding?: number[];
  model?: string;
  error?: string;
}

/**
 * 调 embedding 模型。
 * 兼容 OpenAI 协议的 `/embeddings` 端点（OpenAI / 通义 / 智谱 / Ollama 都支持）。
 */
export async function embedText(text: string): Promise<EmbedResult> {
  const config = await loadProviderConfig('embedding');
  if (!config) {
    return {
      ok: false,
      error: '未配置用于「文本嵌入」的模型，语义检索暂不可用（结构化检索与关键词匹配不受影响）',
    };
  }

  try {
    const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: config.model, input: text.slice(0, 8000) }),
      // 本地 Ollama 首次调用要把模型读进内存（bge-m3 实测冷启动约 21s），
      // 20s 会误判超时；云端端点则远低于此值，不会因此变慢。
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return { ok: false, error: `嵌入模型调用失败（${response.status}）：${detail.slice(0, 160)}` };
    }

    const json = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    const embedding = json.data?.[0]?.embedding;
    if (!embedding || embedding.length === 0) {
      return { ok: false, error: '嵌入模型返回了空向量' };
    }

    // 维度不一致时明确报错，而不是让 pgvector 在写入时抛难懂的错
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      return {
        ok: false,
        error: `向量维度不匹配：当前模型输出 ${embedding.length} 维，表结构是 ${EMBEDDING_DIMENSIONS} 维。` +
          `请改用 1536 维的嵌入模型，或同步调整 sql/003_indexes.sql 里的维度。`,
      };
    }

    return { ok: true, embedding, model: config.model };
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';
    return {
      ok: false,
      error: message.includes('timeout') ? '嵌入模型调用超时' : `嵌入模型调用失败：${message}`,
    };
  }
}

/* ------------------------------------------------------------------ */
/* 向量库                                                              */
/* ------------------------------------------------------------------ */

/** pgvector 要求把向量写成 `[1,2,3]` 这样的字符串字面量 */
function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.map((v) => (Number.isFinite(v) ? v.toFixed(6) : '0')).join(',')}]`;
}

export async function getVectorStore(): Promise<VectorSearchPort> {
  const { prisma } = await import('@ash/db');

  return {
    async upsert(record: EmbeddingRecord, embedding: number[]): Promise<void> {
      const literal = toVectorLiteral(embedding);

      // Prisma 不支持 vector 类型，用参数化原生 SQL（literal 作为参数传入，安全）
      await prisma.$executeRaw`
        INSERT INTO embedding_record (owner_type, owner_id, content_text, embedding, updated_at)
        VALUES (${record.ownerType}, ${BigInt(record.ownerId)}, ${record.contentText},
                ${literal}::vector, now())
        ON CONFLICT (owner_type, owner_id)
        DO UPDATE SET content_text = EXCLUDED.content_text,
                      embedding    = EXCLUDED.embedding,
                      updated_at   = now()
      `;
    },

    async search(queryEmbedding, ownerType, limit) {
      const literal = toVectorLiteral(queryEmbedding);

      const rows = await prisma.$queryRaw<
        Array<{ owner_type: string; owner_id: bigint; content_text: string; similarity: number }>
      >`
        SELECT owner_type,
               owner_id,
               content_text,
               1 - (embedding <=> ${literal}::vector) AS similarity
          FROM embedding_record
         WHERE owner_type = ${ownerType}
           AND embedding IS NOT NULL
         ORDER BY embedding <=> ${literal}::vector
         LIMIT ${limit}
      `;

      return rows.map((row) => ({
        ownerType: row.owner_type as EmbeddingRecord['ownerType'],
        ownerId: Number(row.owner_id),
        contentText: row.content_text,
        similarity: Number(row.similarity),
      }));
    },

    async remove(ownerType, ownerId): Promise<void> {
      await prisma.$executeRaw`
        DELETE FROM embedding_record
         WHERE owner_type = ${ownerType} AND owner_id = ${BigInt(ownerId)}
      `;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 全量重建                                                            */
/* ------------------------------------------------------------------ */

export interface ReindexSummary {
  indexed: number;
  failed: number;
  skipped: string[];
  model: string | null;
}

/**
 * 重建全部菜谱与食材的向量。
 *
 * 两人自用场景数据量很小（几十道菜 / 几百个食材），直接顺序跑即可，
 * 不需要引入队列（规格 §6 决策 #5 用 pg-boss 是为了抓取这类长任务）。
 */
export async function reindexAll(options: { limit?: number } = {}): Promise<ReindexSummary> {
  const { buildFoodEmbeddingText, buildRecipeEmbeddingText } = await import('@ash/ai');
  const { prisma } = await import('@ash/db');

  const summary: ReindexSummary = { indexed: 0, failed: 0, skipped: [], model: null };

  const limit = options.limit ?? 500;

  const recipes = await prisma.recipe.findMany({
    where: { deletedAt: null },
    include: { tags: true, categories: true, ingredients: true },
    take: limit,
  });

  const foods = await prisma.food.findMany({ where: { deletedAt: null }, take: limit * 2 });

  const store = await getVectorStore();

  for (const recipe of recipes) {
    const text = buildRecipeEmbeddingText({
      name: recipe.name,
      aliases: recipe.aliases,
      cuisine: recipe.cuisine,
      tasteTags: recipe.tasteTags,
      categories: recipe.categories.map((c) => c.name),
      ingredientNames: recipe.ingredients.map((i) => i.originalText ?? '').filter(Boolean),
      description: recipe.description,
    });

    const result = await embedText(text);
    if (!result.ok) {
      summary.failed += 1;
      if (summary.skipped.length < 3) summary.skipped.push(`菜谱「${recipe.name}」：${result.error}`);
      continue;
    }

    await store.upsert({ ownerType: 'recipe', ownerId: Number(recipe.id), contentText: text }, result.embedding!);
    summary.model = result.model ?? summary.model;
    summary.indexed += 1;
  }

  for (const food of foods) {
    const text = buildFoodEmbeddingText({
      name: food.name,
      aliases: [],
      category: food.category,
      brand: food.brand,
    });

    const result = await embedText(text);
    if (!result.ok) {
      summary.failed += 1;
      continue;
    }

    await store.upsert({ ownerType: 'food', ownerId: Number(food.id), contentText: text }, result.embedding!);
    summary.model = result.model ?? summary.model;
    summary.indexed += 1;
  }

  return summary;
}
