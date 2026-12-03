/**
 * 检索增强（RAG）（规格 §8.1 知识层 / §6 决策 #2：pgvector 而非独立向量库）
 *
 * 分工：
 *  - 结构化查询（精确/模糊匹配）交给 pg_trgm 与普通 SQL —— search_foods / search_recipes 工具
 *  - 语义检索（"想吃点清淡的高蛋白的"）交给 pgvector
 *  - 两者结果合并去重后再喂给模型（混合检索）
 */

export interface EmbeddingRecord {
  /**
   * 向量索引里这条记录属于谁。
   *
   * `note` = **私人常识/物件条目**（没有对应的数据表，纯文本知识），
   * 比如"我的玻璃饭盒 20.3×14.7×6.2cm、1040ml"，用来给 AI 做参考。
   * 这类条目 `ownerId` 由调用方自己发号（同一 ownerType 下唯一即可）。
   */
  ownerType: 'recipe' | 'food' | 'workout' | 'note';
  ownerId: number;
  contentText: string;
}

/** 余弦相似度（纯函数，便于单测；pgvector 侧用 `<=>` 算子） */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 混合检索的融合打分（简单的加权和，权重可调） */
export interface HybridScoreInput {
  /** 结构化检索的相关度（0~1，来自 pg_trgm similarity） */
  structuredScore: number;
  /** 语义相似度（0~1） */
  semanticScore: number;
  structuredWeight?: number;
}

export function hybridScore(input: HybridScoreInput): number {
  const w = input.structuredWeight ?? 0.6;
  const score = w * input.structuredScore + (1 - w) * input.semanticScore;
  return Math.round(score * 1000) / 1000;
}

/** 按融合分数排序并去重（同一 owner 只保留最高分） */
export function mergeAndRank<T extends { ownerType: string; ownerId: number }>(
  items: Array<T & { score: number }>,
  limit = 5,
): Array<T & { score: number }> {
  const best = new Map<string, T & { score: number }>();
  for (const item of items) {
    const key = `${item.ownerType}:${item.ownerId}`;
    const current = best.get(key);
    if (!current || item.score > current.score) best.set(key, item);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 待向量化的文本构造                                                  */
/* ------------------------------------------------------------------ */

/** 菜谱 → 用于 embedding 的文本（把关键语义都放进去） */
export function buildRecipeEmbeddingText(recipe: {
  name: string;
  aliases?: string[];
  cuisine?: string | null;
  tasteTags?: string[];
  categories?: string[];
  ingredientNames?: string[];
  description?: string | null;
}): string {
  return [
    `菜名：${recipe.name}`,
    recipe.aliases?.length ? `别名：${recipe.aliases.join('、')}` : '',
    recipe.cuisine ? `菜系：${recipe.cuisine}` : '',
    recipe.tasteTags?.length ? `口味：${recipe.tasteTags.join('、')}` : '',
    recipe.categories?.length ? `分类：${recipe.categories.join('、')}` : '',
    recipe.ingredientNames?.length ? `食材：${recipe.ingredientNames.join('、')}` : '',
    recipe.description ? `简介：${recipe.description}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 食材 → 用于 embedding 的文本 */
export function buildFoodEmbeddingText(food: {
  name: string;
  aliases?: string[];
  category?: string | null;
  brand?: string | null;
}): string {
  return [
    `食材：${food.name}`,
    food.aliases?.length ? `别名：${food.aliases.join('、')}` : '',
    food.category ? `分类：${food.category}` : '',
    food.brand ? `品牌：${food.brand}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 运动记录 → 用于 embedding 的文本（"上周三那场很累的腿部训练"这类模糊回忆） */
export function buildWorkoutEmbeddingText(workout: {
  sportType: string;
  sportLabel: string;
  date: string;
  notes?: string | null;
  tags?: string[];
  exerciseNames?: string[];
}): string {
  return [
    `${workout.date} ${workout.sportLabel}`,
    workout.exerciseNames?.length ? `动作：${workout.exerciseNames.join('、')}` : '',
    workout.tags?.length ? `标签：${workout.tags.join('、')}` : '',
    workout.notes ? `备注：${workout.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 向量检索端口（由 apps/web 用 Prisma `$queryRaw` 实现，
 * 对应 sql/003_indexes.sql 建的 ivfflat 索引）。
 */
export interface VectorSearchPort {
  /** 写入/更新一条向量（embedding 维度需与建表一致，默认 1536） */
  upsert(record: EmbeddingRecord, embedding: number[]): Promise<void>;
  /** 近邻检索，返回按相似度降序的结果 */
  search(
    queryEmbedding: number[],
    ownerType: EmbeddingRecord['ownerType'],
    limit: number,
  ): Promise<Array<EmbeddingRecord & { similarity: number }>>;
  /** 删除某条记录（菜谱/食材被删时） */
  remove(ownerType: EmbeddingRecord['ownerType'], ownerId: number): Promise<void>;
}

/**
 * 向量维度。
 *
 * 默认 1536（与 OpenAI `text-embedding-3-small` 一致，也是 sql/003 建列时的默认值）。
 * 本地模型维度不同（例如 Ollama `bge-m3` = 1024），用环境变量 `EMBEDDING_DIMENSIONS` 覆盖；
 * 改这个值时必须同步把 `embedding_record.embedding` 列改成同样的维度（见 packages/db/sql/003_indexes.sql）。
 */
export const EMBEDDING_DIMENSIONS = readEmbeddingDimensions();

function readEmbeddingDimensions(): number {
  const raw = typeof process !== 'undefined' ? Number(process.env?.EMBEDDING_DIMENSIONS) : NaN;
  return Number.isInteger(raw) && raw > 0 ? raw : 1536;
}
