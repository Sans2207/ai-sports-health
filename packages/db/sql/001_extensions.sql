-- ============================================================================
-- 001_extensions.sql · 扩展
-- 规格 §5.2：PostgreSQL 16 + pg_trgm + pgvector
-- 执行：pnpm --filter @ash/db sql   （在 prisma migrate deploy 之后）
-- ============================================================================

-- 中文菜名/食材名的模糊检索（规格 4.10.3：名称全文检索含别名，按相关度排序）
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 向量检索：不另起向量库（规格 6 关键架构决策 #2）
CREATE EXTENSION IF NOT EXISTS vector;

-- 生成随机 UUID（partial unique、分享令牌等场景备用）
CREATE EXTENSION IF NOT EXISTS pgcrypto;
