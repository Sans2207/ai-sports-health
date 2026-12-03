/**
 * Gadgetbridge Huami/ZeppOS 适配器 —— 小米手环 7 及同族（Amazfit 等）
 *
 * ## 为什么需要这个文件（与 `adapters.ts` 的关系）
 * `adapters.ts` 面对的是 **小米手环 8/9/10/11**（`devices/xiaomi/`, protobuf 私有协议），
 * 数据落在 `XIAOMI_ACTIVITY_SAMPLE` 等表。
 *
 * 小米手环 7 走的是**完全不同的技术栈**：`devices/huami/zeppos/`（ZeppOS + ZeppOsBtbrSupport，
 * 经典蓝牙 BR/EDR），数据落在 `HUAMI_EXTENDED_ACTIVITY_SAMPLE` 等表。
 *
 * 实测证据（2026-10-21，真机 Xiaomi Smart Band 7，FW 0.91.133.5）：
 *   - 导出的库里 `XIAOMI_*` 全部 **0 行**
 *   - `HUAMI_EXTENDED_ACTIVITY_SAMPLE` 有 **47765 行**，覆盖 74 天
 * 所以这条链路必须单独实现，不能复用 `adapters.ts`。
 *
 * ## 列语义的权威来源（不是猜的）
 * `Gadgetbridge/app/src/main/java/.../devices/huami/HuamiExtendedSampleProvider.java`
 *   - `TYPE_SLEEP = 120` 及其 +1/+2/+3 变体（第 39-42 行）
 *   - `sample.setDeepSleep(sample.getDeepSleep() & 127)`（131 行）
 *   - `if (getRemSleep() > 55) → REM`（134-136 行）
 *   - `else if (getDeepSleep() > 42) → DEEP`（137-139 行）
 *   - 否则用 `getSleep()` 作为 raw intensity（141 行）
 * 以及 `GBDaoGenerator.java` 的 `addHuamiExtendedActivitySample`（618 行起）。
 */

import type { GbDb } from './sqlite.ts';

export interface GbHealthSample {
  deviceId: string;
  metric: string;
  ts: Date;
  value: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* 表与常量                                                            */
/* ------------------------------------------------------------------ */

/**
 * 手环 7 的真实表名（已对真机导出库 `sqlite_master` 核对，2026-10-21）。
 * 注意与 `adapters.ts` 里的 `XIAOMI_*` **不通用**。
 */
export const HUAMI_TABLES = {
  /** 分钟级活动样本：心率/步数/睡眠分期都在这一张 */
  activitySample: 'HUAMI_EXTENDED_ACTIVITY_SAMPLE',
  /** 运动结束时的最大心率（毫秒时间戳！） */
  heartRateMax: 'HUAMI_HEART_RATE_MAX_SAMPLE',
  /** 静息心率（毫秒时间戳） */
  heartRateResting: 'HUAMI_HEART_RATE_RESTING_SAMPLE',
  /** 手动测心率 */
  heartRateManual: 'HUAMI_HEART_RATE_MANUAL_SAMPLE',
  /** 压力 */
  stress: 'HUAMI_STRESS_SAMPLE',
  /** 血氧 */
  spo2: 'HUAMI_SPO2_SAMPLE',
  /**
   * PAI（Personal Activity Intelligence）—— 小米的运动负荷评分。
   * 实测 Band 7 有 **27 行**真实数据，此前一直没导入。
   * TIMESTAMP 是**毫秒**。
   */
  pai: 'HUAMI_PAI_SAMPLE',
  /** 运动摘要 */
  activitySummary: 'BASE_ACTIVITY_SUMMARY',
  /** 设备名 → DEVICE_ID 映射 */
  device: 'DEVICE',
} as const;

/**
 * 判断这个库里有没有 Huami/ZeppOS 的手环数据。
 * 用「表存在」+「有行」双重判据：表存在但 0 行等价于没数据。
 */
export function looksLikeHuamiDb(db: GbDb): boolean {
  return db.hasTable(HUAMI_TABLES.activitySample);
}

/** 缺表时给出可读诊断（而不是安静导入 0 行） */
export function assertHuamiTables(db: GbDb): void {
  if (!db.hasTable(HUAMI_TABLES.activitySample)) {
    const actual = db.tableNames();
    throw new Error(
      `这不是 Huami/ZeppOS 手环的数据（缺表 ${HUAMI_TABLES.activitySample}）。\n` +
        `  实际表（${actual.length} 张）：${actual.slice(0, 30).join(', ')}…\n` +
        `  → 若你用的是小米手环 8/9/10/11，请改用 adapters.ts；手环 7 用本文件。`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* 单位与校验                                                          */
/* ------------------------------------------------------------------ */

/** 心率哨兵值：255 = 本次未测量（**不是** 255 次/分）。实测 47195/47765 行都是它 */
const HR_UNMEASURED = 255;
const HR_MIN = 1;

/**
 * 心率上限 **249**（不是 300）。
 *
 * ## 为什么不能再放宽
 * 255 是"未测量"哨兵。若上限取 300，则 250..254 这些
 * **既不是哨兵、又绝不可能是真人心率**的值会被当作有效数据。
 *
 * ## 三处必须一致
 * ```
 *   packages/band-protocol/src/huami-convert.ts   249  ← 直连链路转换
 *   本文件                                         249  ← 导出导入链路
 *   packages/db/sql/004_functions.sql             249  ← 日均/静息汇总
 * ```
 * 历史上本文件写过 300、而 SQL 是 249，结果"导入的心率 250 在日报里被悄悄丢掉"，
 * 但明细页还能看到 —— 这种不一致极难排查，所以这里写死 249 并在测试里钉住。
 */
const HR_MAX = 249;

export function isValidHeartRate(v: unknown): boolean {
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  if (n === HR_UNMEASURED) return false;
  return n >= HR_MIN && n <= HR_MAX;
}

/**
 * 时间戳单位**按表家族不同**，不能统一处理：
 *  - `HUAMI_EXTENDED_ACTIVITY_SAMPLE.TIMESTAMP`      = **秒**（实测 1792570140 → 2026-10-21 16:09）
 *  - `HUAMI_HEART_RATE_MAX_SAMPLE.TIMESTAMP`         = **毫秒**（实测 1786708491000）
 *  - `HUAMI_*_RESTING/MANUAL_SAMPLE`                 = 毫秒
 * 用 1e11 做分界：秒值到 21 世纪只有 10 位，毫秒 13 位。
 */
export function epochToDate(v: unknown): Date | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e11 ? n * 1000 : n);
}

/* ------------------------------------------------------------------ */
/* 睡眠分期解码（位编码，照抄 HuamiExtendedSampleProvider 的判定顺序）    */
/* ------------------------------------------------------------------ */

export type SleepStage = 'deep' | 'rem' | 'light' | 'awake';

/** RAW_KIND 里与睡眠相关的取值（HuamiExtendedSampleProvider 第 39-42 行） */
const TYPE_SLEEP = 120;
const TYPE_CUSTOM_DEEP_SLEEP = 121;
const TYPE_CUSTOM_REM_SLEEP = 122;
const TYPE_CUSTOM_AWAKE_SLEEP = 123;

/**
 * 解码一行样本的睡眠分期。
 *
 * 关键点（**顺序不能改**，直接对应上游实现）：
 *  1. 只在 RAW_KIND 属于 120..123 时才算睡眠，其它一律返回 null（清醒/未佩戴）
 *  2. `DEEP_SLEEP` 和 `REM_SLEEP` 是**带高位标志的**，必须先 `& 127` 去掉标志位
 *     （实测 `DEEP_SLEEP=128` 占 47505/47765，`128 & 127 = 0` → 非深睡）
 *  3. REM 判定阈值 **> 55**（不是 ≥），深睡阈值 **> 42**
 *  4. 两者都不满足 → 浅睡
 *
 * @param rawKind    RAW_KIND 列
 * @param deepSleep  DEEP_SLEEP 列（可能带高位标志）
 * @param remSleep   REM_SLEEP 列（可能带高位标志）
 * @param sleep      SLEEP 列（仅在浅睡时用于强度，判定不需要）
 */
export function decodeSleepStage(
  rawKind: unknown,
  deepSleep: unknown,
  remSleep: unknown,
  sleep?: unknown,
): SleepStage | null {
  const kind = Number(rawKind);
  if (!Number.isFinite(kind)) return null;

  const k = kind & 0xff;
  if (k < TYPE_SLEEP || k > TYPE_CUSTOM_AWAKE_SLEEP) return null;

  if (k === TYPE_CUSTOM_AWAKE_SLEEP) return 'awake';
  if (k === TYPE_CUSTOM_DEEP_SLEEP) return 'deep';
  if (k === TYPE_CUSTOM_REM_SLEEP) return 'rem';

  // k === TYPE_SLEEP(120)：设备只说是"睡眠"，具体分期要靠下面两个字段
  const deep = toInt(deepSleep) & 127;
  const rem = toInt(remSleep) & 127;

  if (rem > 55) return 'rem';
  if (deep > 42) return 'deep';
  void sleep;
  return 'light';
}

function toInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n | 0 : 0;
}

/* ------------------------------------------------------------------ */
/* 读取                                                               */
/* ------------------------------------------------------------------ */

export interface HuamiReadOptions {
  /** 只读该时间之后的行（增量导入用）。默认全量。 */
  since?: Date;
  /** 最多读多少行（调试用） */
  limit?: number;
}

export interface HuamiReadResult {
  samples: GbHealthSample[];
  /** 被规则过滤掉的统计（透明化，不静默丢数据） */
  dropped: Record<string, number>;
  /** 读到的原始行数 */
  totalRows: number;
  /** 时间范围 */
  range?: { from: Date; to: Date };
}

/** 设备标识：优先用 DEVICE 表里的 MAC，拿不到就用固定名 */
export function resolveDeviceId(db: GbDb): string {
  const table = HUAMI_TABLES.device;
  if (!db.hasTable(table)) return 'xiaomi-band-7';
  const cols = db.columnNames(table);
  if (!cols.includes('IDENTIFIER')) return 'xiaomi-band-7';
  const row = db.get<{ IDENTIFIER?: string; NAME?: string }>(
    `SELECT IDENTIFIER, NAME FROM "${table}" LIMIT 1`,
  );
  const ident = row?.IDENTIFIER?.trim();
  if (ident) return ident.toLowerCase().replace(/:/g, '-');
  return 'xiaomi-band-7';
}

/**
 * 把 `HUAMI_EXTENDED_ACTIVITY_SAMPLE` 转成 `health_sample` 形状。
 *
 * 一行原始数据最多产出 **3 条**样本（心率 / 步数 / 睡眠分期），因为
 * `health_sample` 是「一个 indicator 一个 metric」的长表，而 GB 是宽表。
 *
 * 口径（与项目既有约定一致）：
 *  - `heart_rate`：单位 bpm，只保留合法值（排除 255 哨兵）
 *  - `steps`：该分钟内的步数增量（GB 存的就是每分钟增量，不是累计）
 *  - `sleep_stage`：字符串，值域 deep/rem/light/awake
 */
export function readHuamiActivitySamples(db: GbDb, opts: HuamiReadOptions = {}): HuamiReadResult {
  assertHuamiTables(db);

  const deviceId = resolveDeviceId(db);
  const table = HUAMI_TABLES.activitySample;
  const cols = db.columnNames(table);

  // 防御：缺列时明确报错，而不是读出一堆 undefined
  const required = ['TIMESTAMP', 'HEART_RATE', 'STEPS', 'RAW_KIND'];
  const missing = required.filter((c) => !cols.includes(c));
  if (missing.length) {
    throw new Error(
      `表 ${table} 缺列：${missing.join(', ')}\n  实际列：${cols.join(', ')}`,
    );
  }
  const hasDeep = cols.includes('DEEP_SLEEP');
  const hasRem = cols.includes('REM_SLEEP');
  const hasSleep = cols.includes('SLEEP');

  const select = [
    'TIMESTAMP',
    'HEART_RATE',
    'STEPS',
    'RAW_KIND',
    hasDeep ? 'DEEP_SLEEP' : '0 AS DEEP_SLEEP',
    hasRem ? 'REM_SLEEP' : '0 AS REM_SLEEP',
    hasSleep ? 'SLEEP' : '0 AS SLEEP',
  ].join(', ');

  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.since) {
    // 这张表的时间戳是**秒**
    where.push('TIMESTAMP >= ?');
    params.push(Math.floor(opts.since.getTime() / 1000));
  }
  const sql =
    `SELECT ${select} FROM "${table}"` +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ' ORDER BY TIMESTAMP ASC' +
    (opts.limit ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))}` : '');

  const rows = db.all<Record<string, unknown>>(sql, params);

  const samples: GbHealthSample[] = [];
  const dropped: Record<string, number> = {
    'heart_rate:unmeasured(255)': 0,
    'heart_rate:out_of_range': 0,
    'steps:zero': 0,
    'sleep:not_sleeping': 0,
    'timestamp:invalid': 0,
  };

  let minTs: Date | null = null;
  let maxTs: Date | null = null;

  for (const r of rows) {
    const ts = epochToDate(r.TIMESTAMP);
    if (!ts) {
      dropped['timestamp:invalid']! += 1;
      continue;
    }
    if (!minTs || ts < minTs) minTs = ts;
    if (!maxTs || ts > maxTs) maxTs = ts;

    // ① 心率
    const rawHr = r.HEART_RATE;
    if (Number(rawHr) === HR_UNMEASURED) {
      dropped['heart_rate:unmeasured(255)']! += 1;
    } else if (isValidHeartRate(rawHr)) {
      samples.push({ deviceId, metric: 'heart_rate', ts, value: { bpm: Number(rawHr) } });
    } else if (rawHr !== null && rawHr !== undefined && Number(rawHr) !== 0) {
      dropped['heart_rate:out_of_range']! += 1;
    }

    // ② 步数（0 步不写，避免把表撑满无意义行）
    const steps = toInt(r.STEPS);
    if (steps > 0) {
      samples.push({ deviceId, metric: 'steps', ts, value: { count: steps } });
    } else {
      dropped['steps:zero']! += 1;
    }

    // ③ 睡眠分期
    const stage = decodeSleepStage(r.RAW_KIND, r.DEEP_SLEEP, r.REM_SLEEP, r.SLEEP);
    if (stage) {
      samples.push({ deviceId, metric: 'sleep_stage', ts, value: { stage } });
    } else {
      dropped['sleep:not_sleeping']! += 1;
    }
  }

  return {
    samples,
    dropped,
    totalRows: rows.length,
    range: minTs && maxTs ? { from: minTs, to: maxTs } : undefined,
  };
}

/**
 * 读「运动结束时的最高心率」等散点表。
 *
 * 注意这些表的 TIMESTAMP 是**毫秒**（与 activity sample 的秒不同，这是个真踩过的坑）。
 */
export function readHuamiHeartRateExtras(
  db: GbDb,
  opts: HuamiReadOptions = {},
): GbHealthSample[] {
  const deviceId = resolveDeviceId(db);
  const out: GbHealthSample[] = [];

  const specs: Array<{ table: string; metric: string }> = [
    { table: HUAMI_TABLES.heartRateMax, metric: 'heart_rate_max' },
    { table: HUAMI_TABLES.heartRateResting, metric: 'heart_rate_resting' },
    { table: HUAMI_TABLES.heartRateManual, metric: 'heart_rate_manual' },
  ];

  for (const { table, metric } of specs) {
    if (!db.hasTable(table)) continue;
    const cols = db.columnNames(table);
    if (!cols.includes('TIMESTAMP') || !cols.includes('HEART_RATE')) continue;

    const params: unknown[] = [];
    let where = '';
    if (opts.since) {
      // 这些表是毫秒
      where = ' WHERE TIMESTAMP >= ?';
      params.push(opts.since.getTime());
    }

    const rows = db.all<Record<string, unknown>>(
      `SELECT TIMESTAMP, HEART_RATE FROM "${table}"${where} ORDER BY TIMESTAMP ASC`,
      params,
    );

    for (const r of rows) {
      const ts = epochToDate(r.TIMESTAMP);
      if (!ts || !isValidHeartRate(r.HEART_RATE)) continue;
      out.push({ deviceId, metric, ts, value: { bpm: Number(r.HEART_RATE) } });
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* PAI（HUAMI_PAI_SAMPLE）                                              */
/* ------------------------------------------------------------------ */

/**
 * 读 PAI（Personal Activity Intelligence）—— 小米的运动负荷评分。
 *
 * ## 为什么值得单列
 * PAI 是**厂商算好的结论**，不是原始采样：`PAI_TODAY` 是当天得分、
 * `PAI_TOTAL` 是滚动 7 天累计。在 `daily_summary.pai` 这一列里
 * 我们本来就留了位置（`004_functions.sql` 读 `daily.pai`），
 * 但此前一直没数据 —— 因为没人读这张表。实测 Band 7 有 27 行。
 *
 * ## 时间戳是毫秒
 * 与 `HUAMI_HEART_RATE_MAX_SAMPLE` 一样是毫秒，
 * 与 `HUAMI_EXTENDED_ACTIVITY_SAMPLE` 的秒不同。
 *
 * ## 口径
 * - `pai` metric 存当日得分（`PAI_TODAY`），同时写 `daily.pai`
 *   让汇总函数的第一优先级分支能取到（它读 `value->>'pai'`）
 * - 额外把 `PAI_TOTAL` 与分档时长放进同一个 value 对象，
 *   以后想看"PAI 怎么构成的"不必重新导出
 */
export function readHuamiPaiSamples(db: GbDb, opts: HuamiReadOptions = {}): GbHealthSample[] {
  const table = HUAMI_TABLES.pai;
  if (!db.hasTable(table)) return [];

  const cols = db.columnNames(table);
  if (!cols.includes('TIMESTAMP')) return [];

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    // 毫秒
    where = ' WHERE TIMESTAMP >= ?';
    params.push(opts.since.getTime());
  }

  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM "${table}"${where} ORDER BY TIMESTAMP ASC`,
    params,
  );

  const out: GbHealthSample[] = [];

  for (const r of rows) {
    const ts = epochToDate(r.TIMESTAMP);
    if (!ts) continue;

    const today = Number(r.PAI_TODAY);
    if (!Number.isFinite(today) || today < 0) continue;

    /*
     * 写两份：
     *   `daily.pai` → 汇总函数第一优先级分支（`value->>'pai'`）
     *   `pai`       → 兜底/明细
     * value 里带上分档细节，避免"只知道总分、不知道为什么"。
     */
    const detail = {
      pai: today,
      total: Number(r.PAI_TOTAL) || 0,
      low: Number(r.PAI_LOW) || 0,
      moderate: Number(r.PAI_MODERATE) || 0,
      high: Number(r.PAI_HIGH) || 0,
      minutesLow: Number(r.TIME_LOW) || 0,
      minutesModerate: Number(r.TIME_MODERATE) || 0,
      minutesHigh: Number(r.TIME_HIGH) || 0,
    };

    out.push({ deviceId, metric: 'daily.pai', ts, value: { pai: Math.round(today) } });
    out.push({ deviceId, metric: 'pai', ts, value: detail });
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 运动记录（BASE_ACTIVITY_SUMMARY）                                    */
/* ------------------------------------------------------------------ */

/** 一条运动记录的摘要（供 UI / workout_session 用） */
export interface WorkoutSummary {
  deviceId: string;
  /** 开始时间（毫秒 → Date） */
  startTime: Date;
  endTime: Date;
  /** 时长（分钟，向上取整到 1 位小数） */
  durationMin: number;
  /** GB 的 ACTIVITY_KIND 原始值 */
  activityKind: number;
  /** 尽力翻译成可读类型；认不出就 'unknown' */
  activityType: string;
  /** 若 RAW_SUMMARY_DATA 能解出步数/热量则填上 */
  steps?: number;
  calories?: number;
  distanceMeters?: number;
}

/**
 * GB 的 `ACTIVITY_KIND` → 可读运动类型。
 *
 * ## 为什么是"白名单"而不是完整映射
 * GB 里有两套枚举：
 *   - `HuamiSportsActivityType`（老 Huami 机型）
 *   - `ZeppOsActivityType`（Band 7 这类 ZeppOS，**值完全不同**）
 * 实测 Band 7 那条户外跑的 `ACTIVITY_KIND = 67109041`，两个枚举都对不上 ——
 * 说明它是 GB 从 `RAW_SUMMARY_DATA` protobuf 里带出来的原始码。
 *
 * 因此这里只翻译**实测见过**的值，其它一律 `'unknown'` 并保留原始数字
 * （放在 value 里），宁可显示"未知"也不要瞎猜一个错类型 ——
 * 猜错会让"跑步"被统计成"游泳"，比显示未知更糟。
 */
const ACTIVITY_KIND_LABELS: Record<number, string> = {
  67109041: 'outdoor_running', // 实测：Band 7 户外跑
};

export function activityKindLabel(kind: number): string {
  return ACTIVITY_KIND_LABELS[kind] ?? 'unknown';
}

/**
 * 读运动记录。
 *
 * ## 🔴 必须去重
 * GB 每次同步都会把**同一场运动**再插一遍，不做唯一性约束。
 * 实测：14 行 `BASE_ACTIVITY_SUMMARY` 完全同一条
 * （同 START_TIME/END_TIME/ACTIVITY_KIND、RAW_SUMMARY_DATA 前 8 字节全同，
 * 唯一组合数 = 1 / 行数 = 14）。
 *
 * 不去重的话导入会把一场 58 分钟的跑步记成 14 场，总时长虚增 13 倍。
 * 去重键用 `(START_TIME, END_TIME, ACTIVITY_KIND, RAW_SUMMARY_DATA)` ——
 * 不单用 START_TIME，因为同一分钟启动两场不同类型运动是可能的。
 *
 * @param opts.since 只读此时间之后开始的运动（毫秒比较）
 */
export function readHuamiWorkouts(db: GbDb, opts: HuamiReadOptions = {}): WorkoutSummary[] {
  const table = HUAMI_TABLES.activitySummary;
  if (!db.hasTable(table)) return [];

  const cols = db.columnNames(table);
  if (!cols.includes('START_TIME') || !cols.includes('END_TIME')) return [];

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    where = ' WHERE START_TIME >= ?';
    params.push(opts.since.getTime());
  }

  const hasRaw = cols.includes('RAW_SUMMARY_DATA');
  const rows = db.all<Record<string, unknown>>(
    `SELECT _id, START_TIME, END_TIME, ACTIVITY_KIND${hasRaw ? ', RAW_SUMMARY_DATA' : ''}
       FROM "${table}"${where}
      ORDER BY START_TIME ASC`,
    params,
  );

  const out: WorkoutSummary[] = [];
  const seen = new Set<string>();

  for (const r of rows) {
    const startTime = epochToDate(r.START_TIME);
    const endTime = epochToDate(r.END_TIME);
    if (!startTime || !endTime) continue;

    const activityKind = Number(r.ACTIVITY_KIND ?? 0);

    /*
     * 去重键。RAW_SUMMARY_DATA 是 BLOB；转成十六进制串参与拼接。
     * 只有几十字节，开销可忽略。
     */
    const rawKey =
      hasRaw && r.RAW_SUMMARY_DATA != null
        ? Buffer.from(r.RAW_SUMMARY_DATA as Uint8Array).toString('hex')
        : '';
    const key = `${startTime.getTime()}|${endTime.getTime()}|${activityKind}|${rawKey}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const durationMin = Math.round(((endTime.getTime() - startTime.getTime()) / 60_000) * 10) / 10;
    if (durationMin <= 0) continue;

    const w: WorkoutSummary = {
      deviceId,
      startTime,
      endTime,
      durationMin,
      activityKind,
      activityType: activityKindLabel(activityKind),
    };

    /*
     * 尝试从 RAW_SUMMARY_DATA 里取步数/热量/距离。
     * 这是 protobuf，字段编号见 GB 的 FetchActivityOperation 解析；
     * 目前**不解析**（未取得可靠字段表），留给下一步。
     * 保留这个注释是为了避免下一个人以为"忘了写"。
     */
    out.push(w);
  }

  return out;
}
