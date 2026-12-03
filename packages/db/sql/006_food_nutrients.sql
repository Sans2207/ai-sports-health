-- 006_food_nutrients.sql
--
-- Food 表补两列，支撑"食材库"的完整营养面板与可重复导入：
--   1. nutrients  —— 超出 10 个"计算用"列之外的其余营养项目，存 JSONB。
--                    中国食物成分表有 36 项（含维生素、钙铁锌硒、脂肪酸），
--                    且以后从营养标签/AI 补录还会带新项目，JSON 免迁移。
--                    键名与单位字典在 packages/core 的 FoodNutrientPanel。
--   2. source_ref —— 外部数据源主键（如 'nlc:371'），导入器据此幂等 upsert。
--                    手工录入 / AI 补录的食材为 NULL。
--
-- 幂等：可重复执行。

ALTER TABLE food ADD COLUMN IF NOT EXISTS nutrients JSONB;
ALTER TABLE food ADD COLUMN IF NOT EXISTS source_ref TEXT;

-- 唯一约束：同名要与 Prisma `@unique` 生成的索引名一致，避免 db push 时重复建索引。
-- Postgres 的唯一索引允许多个 NULL，所以手工/AI 录入的食材不受影响。
CREATE UNIQUE INDEX IF NOT EXISTS food_source_ref_key ON food (source_ref);

-- 按来源筛选（source='china_table' 等）时走索引
CREATE INDEX IF NOT EXISTS food_source_idx ON food (source);
