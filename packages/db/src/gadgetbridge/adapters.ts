/**
 * Gadgetbridge 表结构适配器：把导出的 SQLite 行转成项目的 `health_sample` 形状。
 *
 * ## 表名与列名的来源
 * 全部来自 `Gadgetbridge/GBDaoGenerator/src/nodomain/freeyourgadget/gadgetbridge/daogenerator/GBDaoGenerator.java`
 * 的实体定义（`addXxx` 方法），列名由 `Property` 名 → 大写蛇形（**仅在小写→大写边界插 `_`**）。
 * 详见 `小米手环11数据接入-Gadgetbridge方案.md` §5.1。
 *
 * ## 为什么先 `assertExpectedTables` 再读
 * 表名是按生成器规则**推**出来的（文档 §5.5 明说没跑过生成器）。
 * 一旦上游改列名/表名，导入器必须**明确报错**，而不是安静地导入 0 行。
 */

import type { GbDb } from './sqlite.ts';

/* ------------------------------------------------------------------ */
/* 统一输出形状                                                        */
/* ------------------------------------------------------------------ */

export interface GbHealthSample {
  deviceId: string;
  metric: string;
  ts: Date;
  value: Record<string, unknown>;
}

export interface GbReadResult<T> {
  totalRows: number;
  samples: T[];
  /** 被过滤掉的行数与原因（过滤规则见文件头「坑清单」） */
  dropped: Record<string, number>;
}

export type GbSleepSession = GbHealthSample;
export type GbWorkout = Record<string, unknown>;

const DEVICE_ID = 'xiaomi-band-11';

/* ------------------------------------------------------------------ */
/* 表名常量（GBDaoGenerator 推出来的，见文档 §5.1）                      */
/* ------------------------------------------------------------------ */

/**
 * 表名与列名**已用生成的 Dao 代码核对过**（2026-10-19，master @ 965c0df）。
 *
 * 权威来源不是文档、不是推导，而是构建产物里的 greenDAO 生成代码：
 *   `app/build/generated/sources/gbdao/.../entities/XiaomiSleepTimeSampleDao.java`
 * 里面的 `TABLENAME` 常量与 `createTable()` 的 SQL 就是 SQLite 里真实存在的表和列。
 *
 * 核对结果（表名全大写蛇形，列名同）：
 *   XIAOMI_ACTIVITY_SAMPLE      TIMESTAMP / DEVICE_ID / USER_ID / RAW_INTENSITY / STEPS
 *                               / RAW_KIND / HEART_RATE / STRESS / SPO2 / DISTANCE_CM
 *                               / ACTIVE_CALORIES / ENERGY
 *   XIAOMI_SLEEP_TIME_SAMPLE    TIMESTAMP / DEVICE_ID / USER_ID / WAKEUP_TIME / IS_AWAKE
 *                               / TOTAL_DURATION / DEEP_SLEEP_DURATION
 *                               / LIGHT_SLEEP_DURATION / REM_SLEEP_DURATION / AWAKE_DURATION
 *   XIAOMI_DAILY_SUMMARY_SAMPLE TIMESTAMP / DEVICE_ID / USER_ID / TIMEZONE / STEPS
 *                               / HR_RESTING / HR_MAX / HR_MAX_TS / HR_MIN / HR_MIN_TS / HR_AVG
 *                               / STRESS_AVG / STRESS_MAX / STRESS_MIN / STANDING / CALORIES
 *                               / SPO2_MAX / SPO2_MAX_TS / SPO2_MIN / SPO2_MIN_TS / SPO2_AVG
 *                               / TRAINING_LOAD_DAY / TRAINING_LOAD_WEEK / TRAINING_LOAD_LEVEL
 *                               / VITALITY_* / ACTIVE_CALORIES / RECOVERY_HOURS
 *   XIAOMI_SLEEP_STAGE_SAMPLE   TIMESTAMP / DEVICE_ID / USER_ID / STAGE
 */
export const GB_TABLES = {
  activitySample: 'XIAOMI_ACTIVITY_SAMPLE',
  sleepTime: 'XIAOMI_SLEEP_TIME_SAMPLE',
  dailySummary: 'XIAOMI_DAILY_SUMMARY_SAMPLE',
  baseActivitySummary: 'BASE_ACTIVITY_SUMMARY',
  sleepStagesSample: 'XIAOMI_SLEEP_STAGE_SAMPLE',
} as const;

/** 至少要有这些表才谈得上导入；缺一张就报错（带实际表名清单，方便对表） */
const REQUIRED_TABLES: string[] = [GB_TABLES.activitySample, GB_TABLES.sleepTime, GB_TABLES.dailySummary];

export function assertExpectedTables(db: GbDb): void {
  const missing = REQUIRED_TABLES.filter((t) => !db.hasTable(t));
  if (missing.length > 0) {
    const actual = db.tableNames();
    throw new Error(
      `Gadgetbridge 导出库缺少预期表：${missing.join(', ')}\n` +
        `  实际表（${actual.length} 张）：${actual.slice(0, 40).join(', ')}${actual.length > 40 ? ' …' : ''}\n` +
        '  → 可能是 Gadgetbridge 版本不同导致表名变化。把上面这行发回，按实际表名改 GB_TABLES 即可。',
    );
  }
}

/* ------------------------------------------------------------------ */
/* 单位与时间戳                                                         */
/* ------------------------------------------------------------------ */

/**
 * 这些表的时间戳单位是**按表家族固定**的，不能靠猜（文档 §5.2）：
 *  - ACTIVITY_SAMPLE.TIMESTAMP        = **秒**
 *  - SLEEP_TIME_SAMPLE.TIMESTAMP      = **毫秒**
 *  - DAILY_SUMMARY_SAMPLE.TIMESTAMP   = **毫秒**
 */
export function secondsToDate(v: unknown): Date | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  // 小于 1e11 视为秒（1e11 秒 ≈ 5138 年；1e11 毫秒 ≈ 1973 年，两者不会误判）
  return new Date(n < 1e11 ? n * 1000 : n);
}

export function millisToDate(v: unknown): Date | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e11 ? n * 1000 : n);
}

/** 心率合法范围 */
const HR_MIN = 1;
const HR_MAX = 300;
/**
 * 心率校验。
 *
 * **255 必须显式排除**：它落在 1..300 里，但它不是心率 —— 而是 Gadgetbridge/小米固件
 * 表示「本次没有测量」的哨兵值（文档坑 4）。只按范围过滤会把 255 当成 255 次/分写进库，
 * 直接把心率曲线拉爆。
 */
const HR_INVALID_SENTINEL = 255;
function validHr(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (n === HR_INVALID_SENTINEL) return null;
  return n >= HR_MIN && n <= HR_MAX ? n : null;
}

/** 卡路里：未测量是 -1 / -1000（文档坑 6） */
function validCalories(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/** 厘米 → 分米（与项目既定口径一致，文档坑 5） */
function cmToDm(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n / 10);
}

/* ------------------------------------------------------------------ */
/* 1. 逐分钟活动样本                                                    */
/* ------------------------------------------------------------------ */

/**
 * 读 XIAOMI_ACTIVITY_SAMPLE（逐分钟）。
 *
 * **真实列名已用生成代码核对**（GBDaoGenerator::addXiaomiActivitySample）：
 *   TIMESTAMP(秒) / DEVICE_ID / USER_ID / RAW_INTENSITY / STEPS / RAW_KIND
 *   / HEART_RATE / STRESS / SPO2 / DISTANCE_CM / ACTIVE_CALORIES / ENERGY
 *
 * 注意：卡路里列叫 **ACTIVE_CALORIES**，不是 CALORIES（这是第一版代码写错的地方）。
 * ENERGY 是另一回事（身体能量/Body Energy），不要混。
 *
 * 一行可能同时有多个指标（心率+步数），所以**每行最多产出 4 条 sample**
 * （heart_rate / steps / calories / distance），各自独立幂等。
 *
 * 时间戳单位 = **秒**，证据：`XiaomiSampleProvider.java:148` 有 `sample.getTimestamp() * 1000L`。
 */
export function readActivitySamples(db: GbDb, limit?: number): GbReadResult<GbHealthSample> {
  const cols = db.columnNames(GB_TABLES.activitySample);
  const has = (c: string): boolean => cols.includes(c);

  // 只选存在的列，缺列不炸（不同版本可能有增减）
  const pick = ['TIMESTAMP', 'HEART_RATE', 'STEPS', 'ACTIVE_CALORIES', 'DISTANCE_CM'].filter(has);
  if (!has('TIMESTAMP')) {
    throw new Error(`${GB_TABLES.activitySample} 缺少 TIMESTAMP 列（实际列：${cols.join(', ')}）`);
  }

  const sql =
    `SELECT ${pick.join(', ')} FROM ${GB_TABLES.activitySample} ` +
    'ORDER BY TIMESTAMP ASC' +
    (limit != null ? ` LIMIT ${Math.max(1, Math.floor(limit))}` : '');

  const rows = db.all<Record<string, unknown>>(sql);
  const samples: GbHealthSample[] = [];
  const dropped: Record<string, number> = {};
  const drop = (reason: string): void => {
    dropped[reason] = (dropped[reason] ?? 0) + 1;
  };

  for (const row of rows) {
    const ts = secondsToDate(row.TIMESTAMP);
    if (!ts) {
      drop('timestamp_invalid');
      continue;
    }

    const hr = validHr(row.HEART_RATE);
    if (hr != null) {
      samples.push({ deviceId: DEVICE_ID, metric: 'heart_rate', ts, value: { bpm: hr } });
    }

    const steps = Number(row.STEPS);
    if (Number.isFinite(steps) && steps > 0) {
      samples.push({ deviceId: DEVICE_ID, metric: 'steps', ts, value: { count: steps } });
    }

    const cal = validCalories(row.ACTIVE_CALORIES);
    if (cal != null) {
      samples.push({ deviceId: DEVICE_ID, metric: 'calories', ts, value: { kcal: cal } });
    }

    const dist = cmToDm(row.DISTANCE_CM);
    if (dist != null) {
      samples.push({ deviceId: DEVICE_ID, metric: 'distance', ts, value: { dm: dist } });
    }
  }

  return { totalRows: rows.length, samples, dropped };
}

/* ------------------------------------------------------------------ */
/* 2. 日汇总                                                           */
/* ------------------------------------------------------------------ */

/**
 * 读 XIAOMI_DAILY_SUMMARY_SAMPLE（按天一行，含当天所有汇总量）。
 *
 * ## 为什么拆成多条 sample 而不是整行塞一条
 *
 * `health_sample` 的语义是「(时间点, 指标) → 值」，查询/画图都按 metric 取。
 * 整行塞一条 `gb_daily.summary` 会让上层没法用统一方式取「当天步数」，
 * 得先拿到这一行再自己拆 JSON —— 与 mifitness 导入器已经建立的 `daily.*` 口径也不一致。
 *
 * 所以按**同族指标分组**拆开，metric 命名与 mifitness 的 `daily.*` 保持对称：
 *   gb_daily.steps      { steps }
 *   gb_daily.calories   { activeCalories }
 *   gb_daily.heart_rate { resting, max, maxTs, min, minTs, avg }
 *   gb_daily.stress     { avg, max, min }
 *   gb_daily.spo2       { max, maxTs, min, minTs, avg }
 *   gb_daily.standing   { standing }
 *   gb_daily.training_load { day, week, level }
 *   gb_daily.vitality   { increaseLight, increaseModerate, increaseHigh, current }
 *   gb_daily.other      { ...其余未归类字段，保证不丢数据 }
 *
 * **注意（文档坑 3）**：日汇总与逐分钟样本**不能相加**，会翻倍。
 * 上层做日维度统计时只取 `gb_daily.*`，做曲线时只取逐分钟样本。
 *
 * 时间戳单位 = 毫秒（`XiaomiHeartRateRestingSampleProvider` 等按毫秒查询这张表）。
 */
export function readDailySummaries(db: GbDb, limit?: number): GbReadResult<GbHealthSample> {
  const cols = db.columnNames(GB_TABLES.dailySummary);
  if (!cols.includes('TIMESTAMP')) {
    throw new Error(`${GB_TABLES.dailySummary} 缺少 TIMESTAMP 列（实际列：${cols.join(', ')}）`);
  }

  const sql =
    `SELECT * FROM ${GB_TABLES.dailySummary} ORDER BY TIMESTAMP ASC` +
    (limit != null ? ` LIMIT ${Math.max(1, Math.floor(limit))}` : '');

  const rows = db.all<Record<string, unknown>>(sql);
  const samples: GbHealthSample[] = [];
  const dropped: Record<string, number> = {};

  /** 字段 → 所属指标分组（未列出的进 gb_daily.other，保证零丢失） */
  const GROUPS: Array<{ metric: string; fields: string[] }> = [
    { metric: 'gb_daily.steps', fields: ['STEPS'] },
    { metric: 'gb_daily.calories', fields: ['CALORIES', 'ACTIVE_CALORIES'] },
    {
      metric: 'gb_daily.heart_rate',
      fields: ['HR_RESTING', 'HR_MAX', 'HR_MAX_TS', 'HR_MIN', 'HR_MIN_TS', 'HR_AVG'],
    },
    { metric: 'gb_daily.stress', fields: ['STRESS_AVG', 'STRESS_MAX', 'STRESS_MIN'] },
    {
      metric: 'gb_daily.spo2',
      fields: ['SPO2_MAX', 'SPO2_MAX_TS', 'SPO2_MIN', 'SPO2_MIN_TS', 'SPO2_AVG'],
    },
    { metric: 'gb_daily.standing', fields: ['STANDING', 'RECOVERY_HOURS'] },
    {
      metric: 'gb_daily.training_load',
      fields: ['TRAINING_LOAD_DAY', 'TRAINING_LOAD_WEEK', 'TRAINING_LOAD_LEVEL'],
    },
    {
      metric: 'gb_daily.vitality',
      fields: [
        'VITALITY_INCREASE_LIGHT',
        'VITALITY_INCREASE_MODERATE',
        'VITALITY_INCREASE_HIGH',
        'VITALITY_CURRENT',
      ],
    },
  ];

  const META_COLS = new Set(['TIMESTAMP', 'DEVICE_ID', 'USER_ID', 'TIMEZONE']);
  const claimed = new Set<string>(GROUPS.flatMap((g) => g.fields));

  for (const row of rows) {
    const ts = millisToDate(row.TIMESTAMP);
    if (!ts) {
      dropped.timestamp_invalid = (dropped.timestamp_invalid ?? 0) + 1;
      continue;
    }

    let emitted = 0;
    for (const g of GROUPS) {
      const value: Record<string, unknown> = {};
      for (const f of g.fields) {
        if (f in row && row[f] != null) value[f.toLowerCase()] = row[f];
      }
      if (Object.keys(value).length > 0) {
        samples.push({ deviceId: DEVICE_ID, metric: g.metric, ts, value });
        emitted++;
      }
    }

    // 兜底：真实列里出现未归类字段（上游加字段时）也不能丢
    const other: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (META_COLS.has(k) || claimed.has(k)) continue;
      if (v != null) other[k.toLowerCase()] = v;
    }
    if (Object.keys(other).length > 0) {
      // 保留 TIMEZONE 信息（日汇总的时区口径），便于上层做本地日切分
      if (row.TIMEZONE != null) other.timezone = row.TIMEZONE;
      samples.push({ deviceId: DEVICE_ID, metric: 'gb_daily.other', ts, value: other });
      emitted++;
    }

    if (emitted === 0) {
      dropped.all_fields_null = (dropped.all_fields_null ?? 0) + 1;
    }
  }

  return { totalRows: rows.length, samples, dropped };
}

/* ------------------------------------------------------------------ */
/* 3. 睡眠                                                             */
/* ------------------------------------------------------------------ */

/**
 * 读 XIAOMI_SLEEP_TIME_SAMPLE（睡眠会话）。
 *
 * ## ⚠️ 过滤条件是 `WAKEUP_TIME IS NOT NULL`，不是 `TOTAL_DURATION`
 *
 * 这里改过一次（第一版写错了），证据来自 Gadgetbridge 自己的睡眠聚合逻辑：
 *
 * ```kotlin
 * // XiaomiSleepSessionProvider.kt:31 —— 官方读这张表时的过滤方式
 * for (sessionSample in sleepTimeSamples) {
 *     val wakeupTime = sessionSample.wakeupTime ?: continue   // ← 没有 wakeupTime 就跳过
 *     val stageSamples = sleepStagesSampleProvider.getAllSamples(sessionSample.timestamp, wakeupTime)
 *     ...
 * }
 * ```
 *
 * 也就是说：**Gadgetbridge 认为「没有 WAKEUP_TIME 的行不是一条完整睡眠会话」**。
 * 用 `TOTAL_DURATION` 过滤会漏掉「有起止但没有时长汇总」的合法会话
 * （Gadgetbridge 自己的 `sanitizeStages()` 能靠起止时间兜底算出分期）。
 *
 * 另有上游提交 `e511696 "Sleep: Skip sleep records without duration"`（2026-10-17），
 * 它把判据放在 `sanitizeStages()` 里：`endTime <= startTime` 才丢弃。
 * 那是对**内存对象**的判断，不是 SQL 过滤条件，不要照搬到 SQL 上。
 *
 * ## 时间戳单位 = 毫秒
 * 证据：`XiaomiSleepSessionProvider.kt:18-23` 用 `(tsFrom - LOOK_BACK) * 1000L`
 * 构造 fromMillis/toMillis 去查这张表 → 表里存的必须是毫秒。
 */
export function readSleepSessions(db: GbDb, limit?: number): GbReadResult<GbSleepSession> {
  const cols = db.columnNames(GB_TABLES.sleepTime);
  if (!cols.includes('TIMESTAMP')) {
    throw new Error(`${GB_TABLES.sleepTime} 缺少 TIMESTAMP 列（实际列：${cols.join(', ')}）`);
  }

  // 与 Gadgetbridge 官方口径一致：没有 WAKEUP_TIME 的行不是完整会话
  const where = cols.includes('WAKEUP_TIME') ? 'WHERE WAKEUP_TIME IS NOT NULL' : '';
  const sql =
    `SELECT * FROM ${GB_TABLES.sleepTime} ${where} ORDER BY TIMESTAMP ASC` +
    (limit != null ? ` LIMIT ${Math.max(1, Math.floor(limit))}` : '');

  const rows = db.all<Record<string, unknown>>(sql);
  const samples: GbSleepSession[] = [];
  const dropped: Record<string, number> = {};

  for (const row of rows) {
    const ts = millisToDate(row.TIMESTAMP);
    if (!ts) {
      dropped.timestamp_invalid = (dropped.timestamp_invalid ?? 0) + 1;
      continue;
    }
    const { TIMESTAMP: _ts, ...rest } = row;
    void _ts;
    samples.push({ deviceId: DEVICE_ID, metric: 'gb_sleep.session', ts, value: rest });
  }

  return { totalRows: rows.length, samples, dropped };
}

/**
 * Xiaomi 睡眠分期编码 → 语义名。
 *
 * 权威来源：`XiaomiSampleProvider.java:174-182`
 * ```java
 * public static ActivityKind getActivityKindForSample(final XiaomiSleepStageSample sample) {
 *     return switch (sample.getStage()) {
 *         case 2 -> ActivityKind.DEEP_SLEEP;
 *         case 3 -> ActivityKind.LIGHT_SLEEP;
 *         case 4 -> ActivityKind.REM_SLEEP;
 *         case 5 -> ActivityKind.AWAKE_SLEEP;
 *         default -> ActivityKind.UNKNOWN;
 *     };
 * }
 * ```
 * 注意 **1 没有定义**（上游默认落到 UNKNOWN），所以这里也照实标 unknown，不猜。
 */
export const SLEEP_STAGE_NAMES: Record<number, string> = {
  2: 'deep',
  3: 'light',
  4: 'rem',
  5: 'awake',
};

/** 把 STAGE 数字转成语义名（未知值原样返回 `unknown-<n>`，不丢信息） */
export function decodeSleepStage(v: unknown): string {
  // ⚠️ 不能直接 Number(v)：Number(null) === 0、Number('') === 0、Number([]) === 0，
  // 这些都会被 isFinite 判为合法数字，最后输出误导性的 "unknown-0"。
  // 必须先挡掉 null/undefined/空串，再转数字。
  if (v == null || v === '') return 'unknown';
  const n = Number(v);
  if (!Number.isFinite(n)) return 'unknown';
  return SLEEP_STAGE_NAMES[n] ?? `unknown-${n}`;
}

/**
 * 读睡眠分期表 `XIAOMI_SLEEP_STAGE_SAMPLE`（真实存在，列：TIMESTAMP / STAGE / DEVICE_ID / USER_ID）。
 *
 * 表不存在时**安静返回空**（老版本 Gadgetbridge 可能没有这张表），不让整个导入失败。
 *
 * value 形状：`{ stage: 3, stageName: 'light' }` —— 原始值与语义名都留，便于排查。
 */
export function readSleepStages(db: GbDb, limit?: number): GbReadResult<GbSleepSession> {
  if (!db.hasTable(GB_TABLES.sleepStagesSample)) {
    return { totalRows: 0, samples: [], dropped: { table_absent: 1 } };
  }
  const cols = db.columnNames(GB_TABLES.sleepStagesSample);
  if (!cols.includes('TIMESTAMP')) {
    return { totalRows: 0, samples: [], dropped: { timestamp_column_absent: 1 } };
  }

  const sql =
    `SELECT * FROM ${GB_TABLES.sleepStagesSample} ORDER BY TIMESTAMP ASC` +
    (limit != null ? ` LIMIT ${Math.max(1, Math.floor(limit))}` : '');

  const rows = db.all<Record<string, unknown>>(sql);
  const samples: GbSleepSession[] = [];
  const dropped: Record<string, number> = {};
  for (const row of rows) {
    const ts = millisToDate(row.TIMESTAMP);
    if (!ts) {
      dropped.timestamp_invalid = (dropped.timestamp_invalid ?? 0) + 1;
      continue;
    }
    // STAGE 是数字编码（2=深睡 3=浅睡 4=REM 5=清醒），原始值和语义名都保留
    const stage = row.STAGE;
    if (stage == null) {
      dropped.stage_null = (dropped.stage_null ?? 0) + 1;
      continue;
    }
    samples.push({
      deviceId: DEVICE_ID,
      metric: 'gb_sleep.stage',
      ts,
      value: { stage: Number(stage), stageName: decodeSleepStage(stage) },
    });
  }
  return { totalRows: rows.length, samples, dropped };
}

/* ------------------------------------------------------------------ */
/* 4. 运动记录（只统计，不入库）                                        */
/* ------------------------------------------------------------------ */

export function readWorkouts(db: GbDb, limit?: number): GbReadResult<GbWorkout> {
  if (!db.hasTable(GB_TABLES.baseActivitySummary)) {
    return { totalRows: 0, samples: [], dropped: { table_absent: 1 } };
  }
  const sql =
    `SELECT * FROM ${GB_TABLES.baseActivitySummary} ORDER BY START_TIME ASC` +
    (limit != null ? ` LIMIT ${Math.max(1, Math.floor(limit))}` : '');
  const rows = db.all<GbWorkout>(sql);
  return { totalRows: rows.length, samples: rows, dropped: {} };
}
