-- ============================================================================
-- 004_functions.sql · 辅助函数（审计回滚 / 日聚合物化 / 连续打卡）
--
-- 规格依据：
--   §7.3  软删除 + 审计：AI 会改数据，audit_log 必须能回滚
--   §8.2  护栏②：全部变更写 audit_log（before/after 快照），支持"撤销上一步"
--   §9.3  daily_summary 由原始数据【物化生成】而非替代
--   §F4   连续打卡 streak
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. 审计回滚：把某条 audit_log 对应的变更撤销掉
--    返回 TRUE 表示回滚成功。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_audit_rollback(p_audit_id BIGINT, p_user_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
DECLARE
  rec        audit_log%ROWTYPE;
  tbl        TEXT;
BEGIN
  SELECT * INTO rec FROM audit_log WHERE id = p_audit_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION '审计记录不存在或不属于该用户: %', p_audit_id;
  END IF;

  IF rec.undone THEN
    RAISE EXCEPTION '审计记录 % 已回滚过，不能重复回滚', p_audit_id;
  END IF;

  tbl := rec.table_name;

  IF rec.action = 'insert' THEN
    -- 撤销插入 = 删除
    EXECUTE format('DELETE FROM %I WHERE id = $1', tbl) USING rec.record_id;

  ELSIF rec.action = 'delete' THEN
    -- 撤销删除 = 按 before_data 还原
    EXECUTE format(
      'INSERT INTO %I SELECT * FROM jsonb_populate_record(NULL::%I, $1)',
      tbl, tbl
    ) USING rec.before_data;

  ELSIF rec.action = 'update' THEN
    -- ⚠️ 整行回写必须有 before_data 快照。
    --    没有快照就回写会把所有列写成 NULL——那是**数据破坏**，必须拒绝而不是硬着头皮回滚。
    IF rec.before_data IS NULL THEN
      RAISE EXCEPTION '审计记录 % 的 before_data 缺失，无法安全回滚（这行变更只能手动修正）', p_audit_id;
    END IF;

    EXECUTE format(
      'UPDATE %I t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%I, $1)) WHERE t.id = $2',
      tbl,
      (SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
         FROM information_schema.columns
        WHERE table_name = tbl AND column_name <> 'id'),
      (SELECT string_agg('r.' || quote_ident(column_name), ', ' ORDER BY ordinal_position)
         FROM information_schema.columns
        WHERE table_name = tbl AND column_name <> 'id'),
      tbl
    ) USING rec.before_data, rec.record_id;
  ELSE
    RAISE EXCEPTION '未知的审计动作: %', rec.action;
  END IF;

  UPDATE audit_log
     SET undone = TRUE
   WHERE id = p_audit_id;

  RETURN TRUE;
END
$$;

-- ---------------------------------------------------------------------------
-- 2. 日聚合物化：把 health_sample 汇总进 daily_summary（规格 §9.3）
--    幂等：按 (user_id, date) upsert；不删除原始数据。
-- ---------------------------------------------------------------------------

-- 🔴 必须先 DROP 旧的两参数版本。
--
-- `CREATE OR REPLACE FUNCTION` 只能替换**参数列表完全相同**的函数；
-- 下面新版多了一个 `p_timezone TEXT DEFAULT ...`，参数个数变了，
-- 于是 CREATE OR REPLACE 会变成"新建一个重载"，
-- 库里同时存在 (bigint,date) 和 (bigint,date,text) 两个版本。
-- 结果就是调用方报错：
--   `function fn_materialize_daily_summary(bigint, date) is not unique`
--
-- 这个坑只在**已升级过的库**上出现（新库没有旧版本，一切正常），
-- 所以特别容易漏 —— 本机就是踩了之后才补上这句。
DROP FUNCTION IF EXISTS fn_materialize_daily_summary(BIGINT, DATE);

CREATE OR REPLACE FUNCTION fn_materialize_daily_summary(
  p_user_id BIGINT,
  p_date DATE,
  -- 用户所在时区。默认 Asia/Shanghai（本项目用户基准）。
  --
  -- 🔴 这个参数是 2026-10-22 补的，修的是一类**静默错位**：
  -- 原来所有区间都写成 `p_date::TIMESTAMPTZ`，而数据库跑在 UTC
  -- （实测 `show timezone` = Etc/UTC）。于是"日期"被当成 UTC 午夜，
  -- 而真实数据是北京时间 —— 每天**最后 8 小时**（北京 08:00-24:00）
  -- 被算进了前一天。
  --
  -- 这个 bug 极其隐蔽：`_verify-daily-match.cjs` 一直显示"0 不一致"，
  -- 因为它拿同一套错误区间去对比两边，自己和自己当然一致。
  -- 只有拿"实际时间戳"去核对边界才会暴露。
  --
  -- 正确写法：把本地日 → 该时区的绝对时间区间。
  --   `p_date::TIMESTAMP AT TIME ZONE p_timezone` 得到当天 00:00 的时刻
  -- 这与本文件 L235 触发器的写法一致（那里早就用 AT TIME ZONE 了）。
  p_timezone TEXT DEFAULT 'Asia/Shanghai'
)
RETURNS daily_summary
LANGUAGE plpgsql
AS $$
DECLARE
  v_steps      INT;
  v_active     NUMERIC;
  v_total      NUMERIC;
  v_sleep      INT;
  v_spo2       NUMERIC;
  v_stress     INT;
  v_resting_hr INT;
  v_pai        INT;
  v_stand      INT;
  v_result     daily_summary%ROWTYPE;
  -- 当天 [起, 止) 的绝对时刻
  v_from       TIMESTAMPTZ;
  v_to         TIMESTAMPTZ;
BEGIN
  /*
   * 先把"本地日"翻译成绝对时间区间，后面所有查询都用这两个变量。
   *
   * 为什么用变量而不是内联表达式：一个函数里有 5 处区间条件，
   * 内联就得改 5 遍、以后加第 6 处还会漏。集中算一次最不容易错。
   */
  v_from := (p_date::TIMESTAMP) AT TIME ZONE p_timezone;
  v_to   := ((p_date + 1)::TIMESTAMP) AT TIME ZONE p_timezone;

  -- 优先取小米已按当地日聚合好的 daily.* 行（由应用层按 MiFitness timezone
  -- 字段换算后写入，规格 §9.4；这里不再做时区推断，避免整体偏移）
  SELECT MAX((value->>'steps')::INT)              FILTER (WHERE metric = 'daily.steps'),
         MAX((value->>'active_calories')::NUMERIC) FILTER (WHERE metric = 'daily.active_calories'),
         MAX((value->>'calories')::NUMERIC)        FILTER (WHERE metric = 'daily.calories'),
         MAX((value->>'sleep_min')::INT)           FILTER (WHERE metric = 'daily.sleep'),
         MAX((value->>'spo2')::NUMERIC)            FILTER (WHERE metric = 'daily.spo2'),
         MAX((value->>'stress')::INT)              FILTER (WHERE metric = 'daily.stress'),
         MAX((value->>'resting_hr')::INT)          FILTER (WHERE metric = 'daily.resting_hr'),
         MAX((value->>'pai')::INT)                 FILTER (WHERE metric = 'daily.pai'),
         MAX((value->>'stand_count')::INT)         FILTER (WHERE metric = 'daily.valid_stand')
    INTO v_steps, v_active, v_total, v_sleep, v_spo2, v_stress, v_resting_hr, v_pai, v_stand
    FROM health_sample
   WHERE user_id = p_user_id
     AND metric LIKE 'daily.%'
     AND ts >= v_from
     AND ts <  v_to;

  -- 兜底 1：没有 daily.* 行时，用原始采样聚合步数
  -- 兜底 1：没有 daily.* 行时，用原始采样聚合步数。
  --
  -- 键名要兼容两种形状（2026-10-21 实测）：
  --   mifitness  → `{ "steps": N }`（98104 行全是这个）
  --   gb_huami   → `{ "count": N }`（手环 7 导入，284 行全是这个）
  -- 原来只读 `value->>'steps'`，手环那部分会被静默算成 0。
  -- 用 COALESCE 同时认两个键；采集是"每分钟增量"，所以当日步数是 SUM 而不是 MAX
  -- （MAX 只会得到单分钟的最大值，那是错的）。
  IF v_steps IS NULL THEN
    SELECT COALESCE(SUM(COALESCE((value->>'steps')::NUMERIC, (value->>'count')::NUMERIC)), 0)::INT
      INTO v_steps
      FROM health_sample
     WHERE user_id = p_user_id
       AND metric = 'steps'
       AND ts >= v_from
       AND ts <  v_to;
  END IF;

  -- 兜底 2：静息心率缺失时用当日最低心率近似。
  --
  -- 同样要兼容两种键（2026-10-21 实测）：
  --   mifitness / gb_huami → `{ "bpm": N }`
  --   band_live（实时通道） → `{ "v": N }`
  --
  -- 上限写 250 而不是 300：手环用 **255** 表示"未测量"，
  -- 若把上限定成 300，255 会被当成合法心率混进静息心率（实测踩到）。
  -- 250 以上的人体心率本身也不可信，一起排除。
  IF v_resting_hr IS NULL THEN
    SELECT MIN(COALESCE((value->>'bpm')::NUMERIC, (value->>'v')::NUMERIC))::INT
      INTO v_resting_hr
      FROM health_sample
     WHERE user_id = p_user_id
       AND metric = 'heart_rate'
       AND ts >= v_from
       AND ts <  v_to
       AND COALESCE((value->>'bpm')::NUMERIC, (value->>'v')::NUMERIC) BETWEEN 1 AND 249;
  END IF;

  -- 兜底 3：血氧缺失时用当日**平均**血氧。
  --
  -- 为什么是 AVG 而不是 MIN/MAX：
  --   血氧是"当下状态"，不是越极端越有意义。取 MIN 会被一次测量失误
  --   （手环没贴紧 → 80%）拉低整天的数字；取 AVG 更贴近"今天血氧大概多少"。
  --
  -- 为什么必须有这一条：
  --   原来 spo2 只从 `daily.spo2` 聚合行读。而直连链路（band-direct）和
  --   手环导入写的是**逐条 `metric='spo2'`**，永远不会有 `daily.spo2` 行 ——
  --   于是这些血氧数据在日报里恒为 NULL（明细页却能看到），
  --   属于"改了代码、日报还是空"的静默不一致。
  --
  -- 键名兼容：`{ "spo2": N }`（直连/导入）、`{ "v": N }`（实时通道）。
  -- 合理区间 50~100：低于 50 基本是测量失败或没贴紧，不该污染日均。
  IF v_spo2 IS NULL THEN
    SELECT ROUND(AVG(COALESCE((value->>'spo2')::NUMERIC, (value->>'v')::NUMERIC)), 1)
      INTO v_spo2
      FROM health_sample
     WHERE user_id = p_user_id
       AND metric = 'spo2'
       AND ts >= v_from
       AND ts <  v_to
       AND COALESCE((value->>'spo2')::NUMERIC, (value->>'v')::NUMERIC) BETWEEN 50 AND 100;
  END IF;

  -- 兜底 4：压力缺失时用当日**平均**压力。
  --
  -- 压力取值范围 1~100（手环定义）。同样用 AVG：压力是全天波动的量，
  -- 取 MAX 会让"下午紧张了一会儿"变成"整天高压"。
  --
  -- 与血氧同理：原来只认 `daily.stress`，逐条 `metric='stress'` 进不了日报。
  -- 键名兼容 `{ "stress": N }` / `{ "v": N }`。
  IF v_stress IS NULL THEN
    SELECT ROUND(AVG(COALESCE((value->>'stress')::NUMERIC, (value->>'v')::NUMERIC)))::INT
      INTO v_stress
      FROM health_sample
     WHERE user_id = p_user_id
       AND metric = 'stress'
       AND ts >= v_from
       AND ts <  v_to
       AND COALESCE((value->>'stress')::NUMERIC, (value->>'v')::NUMERIC) BETWEEN 1 AND 100;
  END IF;

  INSERT INTO daily_summary (
    user_id, "date", steps, calories_burned, active_calories,
    sleep_min, resting_hr, spo2, stress, pai, stand_count, source, computed_at
  ) VALUES (
    p_user_id, p_date, v_steps, v_total, v_active,
    v_sleep, v_resting_hr, v_spo2, v_stress, v_pai, v_stand, 'materialized', now()
  )
  ON CONFLICT (user_id, "date") DO UPDATE
     SET steps           = EXCLUDED.steps,
         calories_burned = EXCLUDED.calories_burned,
         active_calories = EXCLUDED.active_calories,
         sleep_min       = EXCLUDED.sleep_min,
         resting_hr      = EXCLUDED.resting_hr,
         spo2            = EXCLUDED.spo2,
         stress          = EXCLUDED.stress,
         pai             = EXCLUDED.pai,
         stand_count     = EXCLUDED.stand_count,
         source          = 'materialized',
         computed_at     = now()
  RETURNING * INTO v_result;

  RETURN v_result;
END
$$;

-- ---------------------------------------------------------------------------
-- 3. 连续打卡 streak：训练记录写入后自动维护（规格 §F4）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_touch_streak()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_day      DATE;
  v_last     DATE;
  v_current  INT;
  v_longest  INT;
BEGIN
  -- 用记录的当地自然日（应用层已按 timezone 存好 start_at）
  v_day := (NEW.start_at AT TIME ZONE COALESCE(NEW.timezone, 'UTC'))::DATE;

  SELECT last_date, current_days, longest_days
    INTO v_last, v_current, v_longest
    FROM streak
   WHERE user_id = NEW.user_id;

  IF NOT FOUND THEN
    INSERT INTO streak (user_id, type, current_days, longest_days, last_date)
    VALUES (NEW.user_id, 'any_activity', 1, 1, v_day);
    RETURN NEW;
  END IF;

  IF v_last = v_day THEN
    RETURN NEW;                                  -- 同一天多次训练不重复计数
  ELSIF v_last = v_day - 1 THEN
    v_current := v_current + 1;                  -- 连续
  ELSE
    v_current := 1;                              -- 断档重来
  END IF;

  v_longest := GREATEST(v_longest, v_current);

  UPDATE streak
     SET current_days = v_current,
         longest_days = v_longest,
         last_date    = v_day
   WHERE user_id = NEW.user_id;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_workout_session_streak ON workout_session;
CREATE TRIGGER trg_workout_session_streak
AFTER INSERT ON workout_session
FOR EACH ROW
WHEN (NEW.deleted_at IS NULL)
EXECUTE FUNCTION fn_touch_streak();

-- ---------------------------------------------------------------------------
-- 5. 按 JSON 快照恢复训练计划的槽位
--
-- 为什么单独一个函数：`update_plan` 一次可能新增/删除/修改**多个** plan_slot，
-- 通用回滚（按单行 id 更新/删除）表达不了"多行图"，
-- 所以写入端把变更前后���计划槽位都序列化进 audit_log，这里按快照整体还原。
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_restore_plan_slots(p_plan_id BIGINT, p_snapshot JSONB)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  removed INT;
  restored INT := 0;
  item    JSONB;
BEGIN
  IF p_snapshot IS NULL THEN
    RAISE EXCEPTION '缺少计划槽位快照，拒绝回滚';
  END IF;

  -- 先删掉**不在快照里**的槽位（= 变更过程中新增的那些）
  DELETE FROM plan_slot
   WHERE day_id IN (SELECT id FROM plan_day WHERE plan_id = p_plan_id)
     AND id NOT IN (
       SELECT (value->>'id')::BIGINT
         FROM jsonb_array_elements(COALESCE(p_snapshot, '[]'::jsonb)) AS value
        WHERE (value->>'id') IS NOT NULL
     );

  -- 再按快照重建（保留原有 id，让"更新"也一并回滚）
  FOR item IN SELECT value FROM jsonb_array_elements(p_snapshot) AS value LOOP
    INSERT INTO plan_slot (id, day_id, exercise_id, "order", target_sets, progression)
    VALUES (
      (item->>'id')::BIGINT,
      (item->>'dayId')::BIGINT,
      (item->>'exerciseId')::BIGINT,
      (item->>'order')::INT,
      (item->>'targetSets')::INT,
      COALESCE(item->'progression', '{}'::jsonb)
    )
    ON CONFLICT (id) DO UPDATE
       SET target_sets = EXCLUDED.target_sets,
           progression  = EXCLUDED.progression,
           "order"      = EXCLUDED."order";
    restored := restored + 1;
  END LOOP;

  -- 清掉不在快照里的计划日
  DELETE FROM plan_day d
   WHERE d.plan_id = p_plan_id
     AND NOT EXISTS (SELECT 1 FROM plan_slot s WHERE s.day_id = d.id);

  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN restored;
END
$$;
