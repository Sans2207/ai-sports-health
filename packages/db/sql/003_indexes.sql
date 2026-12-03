-- ============================================================================
-- 003_indexes.sql · 检索与向量索引
-- 规格 §4.10.3：名称全文检索（含别名，按相关度排序）用 pg_trgm
--
-- 说明：这类索引用到 GIN + 操作符类，放在原生 SQL 里而不是 Prisma schema，
--       避免引入 Prisma 的 postgresqlExtensions 预览特性。
-- ============================================================================

-- ---------- 食材名 / 别名（规格 D1、8.2 search_foods）----------
CREATE INDEX IF NOT EXISTS food_name_trgm_idx
  ON food USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS food_alias_alias_trgm_idx
  ON food_alias USING GIN (alias gin_trgm_ops);

-- ---------- 动作名 / 别名（规格 4.10.3）----------
CREATE INDEX IF NOT EXISTS exercise_name_trgm_idx
  ON exercise USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS exercise_name_en_trgm_idx
  ON exercise USING GIN (name_en gin_trgm_ops);

CREATE INDEX IF NOT EXISTS exercise_alias_alias_trgm_idx
  ON exercise_alias USING GIN (alias gin_trgm_ops);

-- ---------- 菜谱名 / 别名（规格 8.2 search_recipes）----------
CREATE INDEX IF NOT EXISTS recipe_name_trgm_idx
  ON recipe USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS recipe_aliases_trgm_idx
  ON recipe USING GIN (aliases);

-- ---------- 标量数组检索：按肌肉 / 器械筛动作（规格 4.10.3 hasSome）----------
CREATE INDEX IF NOT EXISTS exercise_primary_muscles_gin_idx
  ON exercise USING GIN (primary_muscles);

CREATE INDEX IF NOT EXISTS exercise_equipment_gin_idx
  ON exercise USING GIN (equipment);

CREATE INDEX IF NOT EXISTS workout_session_tags_gin_idx
  ON workout_session USING GIN (tags);

-- ---------- pgvector：embedding 列 + 近邻索引 ----------
-- Prisma 只登记元信息，向量列在原生 SQL 里加（规格 7.2 注释）
--
-- ⚠️ 维度需与所用嵌入模型一致：默认 1536（OpenAI text-embedding-3-small）。
--    用本地 Ollama `bge-m3` 时是 1024 —— 此时把下面的 1536 改成 1024，
--    并在已有库上执行：ALTER TABLE embedding_record ALTER COLUMN embedding TYPE vector(1024);
--    同时 .env 里设置 EMBEDDING_DIMENSIONS=1024（代码按该环境变量校验维度）。
ALTER TABLE embedding_record
  ADD COLUMN IF NOT EXISTS embedding vector(1536);

-- ivfflat：数据量小（两人自用），lists=100 足够；cosine 距离配合归一化向量
CREATE INDEX IF NOT EXISTS embedding_record_vector_idx
  ON embedding_record USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);
