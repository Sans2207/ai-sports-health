-- ============================================================================
-- 005_metabolic_snapshot.sql · 自适应代谢引擎（AME）配套
--
-- 1) fn_metabolic_inputs —— 一次性取出标定窗口内的每日输入
-- 2) metabolic_snapshot 表注释
--
-- 为什么聚合成 SQL 函数，而不是在应用层逐表查：
--   标定窗口默认 28 天，逐天查四张表就是 112 次往返；这里一次算完。
--   更关键的是「**没有记录**」与「**记录为 0**」的语义必须分得清：
--   把没记饮食当成 0 会把平均摄入拉低，直接推出一个偏低的 TDEE，
--   而偏低的 TDEE 会让用户越吃越少却越不掉秤。用 NULL 表达"无记录"
--   是这条链路正确性的前提。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 标定窗口的每日输入
--
-- 返回每个自然日一行的：
--   intake_kcal            当日饮食摄入；NULL = 当天没有饮食记录（≠ 0）
--   weight_kg              当日体重；NULL = 当天没称
--   exercise_net_kcal      当日运动净消耗合计（来自 workout_session.calories 主动消耗）
--   sessions_missing_calories  当天有多少场运动没记消耗（应用层据此用模型补算）
--   steps                     当日步数
--
-- 口径说明：workout_session.calories 在 MiFitness 里就是「主动消耗」，
-- 已扣除同时段基础代谢，与引擎的「净消耗」口径一致，可直接相加。
-- total_calories 是含 BMR 的总消耗，**不能**直接用作净消耗。
--
-- ⚠️ 时区：workout_session.start_at 是 timestamptz，`::date` 会按**数据库会话
--    时区**解释。数据库跑在 UTC 而应用在东八区时，傍晚的运动会被算到第二天，
--    直接污染能量平衡标定。所以必须由调用方显式传 IANA 时区；
--    不传则退回会话时区（本地开发两者通常一致，但生产上别赌这个）。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_metabolic_inputs(
  p_user_id BIGINT,
  p_from    DATE,
  p_to      DATE,
  p_tz      TEXT DEFAULT NULL
)
RETURNS TABLE (
  day                        DATE,
  intake_kcal                DOUBLE PRECISION,
  weight_kg                  DOUBLE PRECISION,
  exercise_net_kcal          DOUBLE PRECISION,
  sessions_missing_calories  INTEGER,
  steps                      INTEGER
)
LANGUAGE sql
STABLE
AS $$
  WITH span AS (
    SELECT generate_series(p_from, p_to, INTERVAL '1 day')::DATE AS d
  ),
  -- 「哪一天」按显式传入的时区算；为空则退回会话时区（与 ::date 等价）
  day_of AS (
    SELECT coalesce(p_tz, current_setting('TimeZone')) AS zone
  ),
  intake AS (
    -- 只统计未软删除的记录；当天一条都没有时整体为 NULL
    SELECT
      m.date AS d,
      SUM(COALESCE(m.kcal, 0))::DOUBLE PRECISION AS kcal
    FROM meal_log m
    WHERE m.user_id = p_user_id
      AND m.date BETWEEN p_from AND p_to
      AND m.deleted_at IS NULL
    GROUP BY m.date
  ),
  weight AS (
    SELECT
      b.date AS d,
      b.weight_kg::DOUBLE PRECISION AS kg
    FROM body_measurement b
    WHERE b.user_id = p_user_id
      AND b.date BETWEEN p_from AND p_to
      AND b.weight_kg IS NOT NULL
  ),
  exercise AS (
    SELECT
      (w.start_at AT TIME ZONE day_of.zone)::DATE AS d,
      SUM(COALESCE(w.calories, 0))::DOUBLE PRECISION AS net_kcal,
      COUNT(*) FILTER (WHERE w.calories IS NULL)::INTEGER AS missing
    FROM workout_session w, day_of
    WHERE w.user_id = p_user_id
      AND w.deleted_at IS NULL
      AND (w.start_at AT TIME ZONE day_of.zone)::DATE BETWEEN p_from AND p_to
    GROUP BY (w.start_at AT TIME ZONE day_of.zone)::DATE
  ),
  summary AS (
    SELECT
      s.date AS d,
      s.steps
    FROM daily_summary s
    WHERE s.user_id = p_user_id
      AND s.date BETWEEN p_from AND p_to
  )
  SELECT
    span.d                                   AS day,
    intake.kcal                              AS intake_kcal,
    weight.kg                                AS weight_kg,
    COALESCE(exercise.net_kcal, 0)           AS exercise_net_kcal,
    COALESCE(exercise.missing, 0)            AS sessions_missing_calories,
    summary.steps                            AS steps
  FROM span
  LEFT JOIN intake   ON intake.d  = span.d
  LEFT JOIN weight   ON weight.d  = span.d
  LEFT JOIN exercise ON exercise.d = span.d
  LEFT JOIN summary  ON summary.d = span.d
  ORDER BY span.d;
$$;

COMMENT ON FUNCTION fn_metabolic_inputs(BIGINT, DATE, DATE, TEXT) IS
  '自适应代谢引擎的标定输入：按日返回摄入/体重/运动净消耗/步数。'
  '摄入与体重用 NULL 表示「无记录」，调用方不得当作 0 处理。'
  '第四个参数是 IANA 时区，决定 timestamptz 的运动记录归到哪一天。';

-- ---------------------------------------------------------------------------
-- 表注释
-- ---------------------------------------------------------------------------
COMMENT ON TABLE metabolic_snapshot IS
  '每日代谢快照：自适应代谢引擎（AME）标定结果与明日预测。'
  '按 (user_id, date) 幂等，每天一行；payload 存完整结论，其余列供查询与排序。';

COMMENT ON COLUMN metabolic_snapshot.calibrated IS
  '是否完成自适应标定。false 时 adapted_bmr_kcal 只是公式值（可能带力量先验修正），'
  '不得当作实测结果向用户陈述。';

COMMENT ON COLUMN metabolic_snapshot.measured_expenditure_kcal IS
  '实测每日总消耗，由「平均摄入 − 体重趋势 × 7700」反推；未标定时为 NULL。';

COMMENT ON COLUMN metabolic_snapshot.adaptation_factor IS
  '代谢适应系数 = 个性化BMR / 公式BMR。长期热量缺口下该值会持续下移，'
  '是解释「平台期」的关键时间序列信号。';

COMMENT ON COLUMN metabolic_snapshot.exercise_personal_factor IS
  '运动热量的个人校正系数（设备报告值 ÷ 模型估算值 的中位数）。'
  'NULL 表示对照样本不足，此时模型按人群均值估算。';
