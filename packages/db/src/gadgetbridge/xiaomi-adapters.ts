/**
 * 小米 Band 8/9/10/11（`devices/xiaomi/`）→ `health_sample` 形状
 *
 * ## ⚠ 状态：预留能力，**当前不在交付范围**（2026-10-22 用户决定）
 * 用户明确：**先把 Band 7 弄好，Band 11 先不弄** ——
 * Gadgetbridge 对 Band 11 的支持（`devices/xiaomi/`）本身还在完善中，
 * 实测导出库里 `XIAOMI_*` 全是 0 行，GB 也没识别到 Band 11。
 *
 * 保留这份代码的原因：表结构与单位已经从 GB 源码确定，
 * 且用合成库验过（`scripts/_verify-xiaomi-synthetic.cjs`），
 * 以后 GB 支持成熟了可以直接用，不必重新研究一遍。
 * **但它现在不是交付路径**：`import-gadgetbridge-xiaomi.ts` 在真实库上
 * 会明确报告"没有 Band 8-11 数据"并退出 0，属于预期行为。
 *
 * → 当前**唯一交付路径**是 `huami-adapters.ts` + `import-gadgetbridge-huami.ts`（Band 7）。
 *
 * ## 与 `huami-adapters.ts` 的关系：两套完全不同的东西
 * ```
 * Band 7（HUAMI_*）    ZeppOS 前身，宽表：一分钟一行，心率/步数/睡眠同表
 * Band 8-11（XIAOMI_*）wear v2，分表：活动/睡眠分期/睡眠时长/日汇总/手动测量
 * ```
 * 不是"新版本"，是**两套独立的数据模型**。共用的是落库口径
 * （key 名、255 哨兵、249 上限），所以两个适配器必须给出一致的结论 ——
 * 由 `test/cross-package-consistency.test.ts` 盯着。
 *
 * ## 🔴 三种时间戳单位混在一起（最容易踩的坑）
 * 实测自 GB 源码的各 `setTimestamp()` 调用点：
 *
 * | 表 | GB 写入代码 | 单位 |
 * |---|---|---|
 * | `XIAOMI_ACTIVITY_SAMPLE` | `getTimeInMillis() / 1000` | **秒** |
 * | `XIAOMI_SLEEP_STAGE_SAMPLE` | `time * 1000L` | **毫秒** |
 * | `XIAOMI_SLEEP_TIME_SAMPLE` | `bedTime * 1000L` | **毫秒** |
 * | `XIAOMI_DAILY_SUMMARY_SAMPLE` | `fileId.getTimestamp().getTime()` | **毫秒** |
 * | `XIAOMI_MANUAL_SAMPLE` | `timestamp * 1000L` | **毫秒** |
 *
 * 混用会让时间整体偏移到 1970 或 5 万年以后。所以这里**每张表都显式声明单位**，
 * 不靠"看起来像秒还是毫秒"去猜 —— 一个 1e9 量级的数是秒，1e12 是毫秒，
 * 但真到了边界（比如 1970 附近的数据）猜错就会静默产出一个错时间。
 *
 * ## 为什么用 XIAOMI_DAILY_SUMMARY_SAMPLE 作为主入口
 * 它**一表带全**了步数/静息心率/压力/血氧/站立/热量/训练负荷，
 * 比 Band 7 那种"分散在多张表"友好得多。活动表则补分钟级明细。
 */

import {
  epochToDate,
  isValidHeartRate,
  type GbHealthSample,
  type HuamiReadOptions,
} from './huami-adapters.ts';
import type { GbDb } from './sqlite.ts';

/* ------------------------------------------------------------------ */
/* 表名                                                                */
/* ------------------------------------------------------------------ */

export const XIAOMI_TABLES = {
  /** 分钟级活动明细（TIMESTAMP 是**秒**） */
  activity: 'XIAOMI_ACTIVITY_SAMPLE',
  /** 睡眠分期（TIMESTAMP 是**毫秒**） */
  sleepStage: 'XIAOMI_SLEEP_STAGE_SAMPLE',
  /** 睡眠时长汇总（TIMESTAMP 是**毫秒**） */
  sleepTime: 'XIAOMI_SLEEP_TIME_SAMPLE',
  /** 日汇总，一表带全（TIMESTAMP 是**毫秒**） */
  dailySummary: 'XIAOMI_DAILY_SUMMARY_SAMPLE',
  /** 手动测量：心率/血氧/压力/体温（TIMESTAMP 是**毫秒**） */
  manual: 'XIAOMI_MANUAL_SAMPLE',
  /** 设备表 */
  device: 'DEVICE',
} as const;

/** `XIAOMI_MANUAL_SAMPLE.TYPE` 的取值（GB `XiaomiManualSampleProvider`） */
export const MANUAL_TYPE = {
  HR: 0x11,
  SPO2: 0x12,
  STRESS: 0x13,
  TEMPERATURE: 0x44,
} as const;

/** 睡眠分期字符串（与 Band 7 链路保持同一套值域） */
export type XiaomiSleepStage = 'deep' | 'rem' | 'light' | 'awake';

/** 判断库里有没有 Band 8-11 的数据（表存在 + 至少一张有行） */
export function looksLikeXiaomiDb(db: GbDb): boolean {
  if (!db.hasTable(XIAOMI_TABLES.activity)) {
    // 活动表可能不存在，但日汇总表有数据也算
    if (!db.hasTable(XIAOMI_TABLES.dailySummary)) return false;
  }
  for (const t of [
    XIAOMI_TABLES.activity,
    XIAOMI_TABLES.dailySummary,
    XIAOMI_TABLES.sleepStage,
    XIAOMI_TABLES.manual,
  ]) {
    if (!db.hasTable(t)) continue;
    const r = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t}"`);
    if (r && Number(r.n) > 0) return true;
  }
  return false;
}

/** 设备标识，复用与 Huami 适配器同一套规则（MAC → 小写连字符） */
function resolveDeviceId(db: GbDb): string {
  const t = XIAOMI_TABLES.device;
  if (!db.hasTable(t)) return 'xiaomi-band';
  const cols = db.columnNames(t);
  if (!cols.includes('IDENTIFIER')) return 'xiaomi-band';
  const row = db.get<{ IDENTIFIER?: string }>(`SELECT IDENTIFIER FROM "${t}" LIMIT 1`);
  const ident = row?.IDENTIFIER?.trim();
  if (ident) return ident.toLowerCase().replace(/:/g, '-');
  return 'xiaomi-band';
}

/* ------------------------------------------------------------------ */
/* 时间戳单位（显式，不猜）                                             */
/* ------------------------------------------------------------------ */

/** 把"秒"或"毫秒"转成 Date；单位由调用方显式给出 */
function tsToDate(v: unknown, unit: 's' | 'ms'): Date | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return epochToDate(unit === 's' ? n * 1000 : n);
}

/* ------------------------------------------------------------------ */
/* 日汇总（主入口，一表带全）                                            */
/* ------------------------------------------------------------------ */

/**
 * 读 `XIAOMI_DAILY_SUMMARY_SAMPLE`。
 *
 * 这张表的每一行是**一天**的汇总，所以：
 *   - 步数直接用（已经是当日总量）→ metric `daily.steps`
 *   - 静息/最大/最小/平均心率 → 各自单独一条
 *   - 血氧 平均/最大/最小 → 取平均作为当日血氧
 *   - 压力 平均 → 当日压力
 *   - 热量/站立 → 对应 metric
 *
 * ⚠ 写的是 `daily.*` metric 名（与 MiFitness 导入器一致），
 * 这样 `fn_materialize_daily_summary` 的第一优先级分支能直接取到；
 * 同时**也**写逐条 metric，保证两个分支都有数据。
 */
export function readXiaomiDailySummary(db: GbDb, opts: HuamiReadOptions = {}): GbHealthSample[] {
  const t = XIAOMI_TABLES.dailySummary;
  if (!db.hasTable(t)) return [];

  const cols = db.columnNames(t);
  if (!cols.includes('TIMESTAMP')) return [];

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    where = ' WHERE TIMESTAMP >= ?';
    // 毫秒单位
    params.push(opts.since.getTime());
  }

  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM "${t}"${where} ORDER BY TIMESTAMP ASC`,
    params,
  );

  const out: GbHealthSample[] = [];

  /** 只有值有效时才产出样本（-1 是 GB 的"没测到"哨兵） */
  const push = (
    ts: Date,
    metric: string,
    value: Record<string, unknown>,
  ): void => {
    out.push({ deviceId, metric, ts, value });
  };

  for (const r of rows) {
    const ts = tsToDate(r.TIMESTAMP, 'ms');
    if (!ts) continue;

    // --- 步数（当日总量，直接取） ---
    const steps = num(r.STEPS);
    if (steps !== null && steps >= 0) {
      // 同时写 daily.steps（汇总函数第一优先级）与 steps（兜底分支）
      push(ts, 'daily.steps', { steps });
      push(ts, 'steps', { steps });
    }

    // --- 静息心率 ---
    const resting = num(r.HR_RESTING);
    if (resting !== null && isValidHeartRate(resting)) {
      push(ts, 'daily.resting_hr', { resting_hr: resting });
      push(ts, 'heart_rate_resting', { bpm: resting });
    }

    // --- 最大/最小/平均心率 ---
    const maxHr = num(r.HR_MAX);
    if (maxHr !== null && isValidHeartRate(maxHr)) {
      push(ts, 'heart_rate_max', { bpm: maxHr });
      const tsMax = tsToDate(r.HR_MAX_TS, 'ms');
      if (tsMax) push(tsMax, 'heart_rate_max', { bpm: maxHr });
    }

    const minHr = num(r.HR_MIN);
    if (minHr !== null && isValidHeartRate(minHr)) {
      push(ts, 'heart_rate_min', { bpm: minHr });
    }

    const avgHr = num(r.HR_AVG);
    if (avgHr !== null && isValidHeartRate(avgHr)) {
      push(ts, 'heart_rate_avg', { bpm: avgHr });
    }

    // --- 血氧：优先 AVG，退化到 MAX/MIN ---
    const spo2Avg = num(r.SPO2_AVG) ?? num(r.SPO2_MAX) ?? num(r.SPO2_MIN);
    if (spo2Avg !== null && isPlausibleSpo2(spo2Avg)) {
      push(ts, 'daily.spo2', { spo2: spo2Avg });
      push(ts, 'spo2', { spo2: spo2Avg });
    }

    // --- 压力：取 AVG（全天水平），退化到 MAX ---
    const stress = num(r.STRESS_AVG) ?? num(r.STRESS_MAX);
    if (stress !== null && isPlausibleStress(stress)) {
      push(ts, 'daily.stress', { stress });
      push(ts, 'stress', { stress });
    }

    // --- 热量 ---
    const active = num(r.ACTIVE_CALORIES);
    if (active !== null && active >= 0) {
      push(ts, 'daily.active_calories', { active_calories: active });
      push(ts, 'calories', { calories: active, kind: 'active' });
    }
    const total = num(r.CALORIES);
    if (total !== null && total >= 0) {
      push(ts, 'daily.calories', { calories: total });
    }

    // --- 站立 ---
    const standing = num(r.STANDING);
    if (standing !== null && standing >= 0) {
      push(ts, 'daily.valid_stand', { stand_count: standing });
      push(ts, 'valid_stand', { count: standing });
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 分钟级活动明细                                                       */
/* ------------------------------------------------------------------ */

/**
 * 读 `XIAOMI_ACTIVITY_SAMPLE`（TIMESTAMP 是**秒**）。
 *
 * 一行最多产出 4 条：心率 / 步数 / 血氧 / 压力，因为
 * `health_sample` 是长表而这里是宽表。
 */
export function readXiaomiActivitySamples(
  db: GbDb,
  opts: HuamiReadOptions = {},
): GbHealthSample[] {
  const t = XIAOMI_TABLES.activity;
  if (!db.hasTable(t)) return [];

  const cols = db.columnNames(t);
  if (!cols.includes('TIMESTAMP')) return [];

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    where = ' WHERE TIMESTAMP >= ?';
    // ★ 秒单位：先转成秒再比较
    params.push(Math.floor(opts.since.getTime() / 1000));
  }

  const limitSql = opts.limit && opts.limit > 0 ? ` LIMIT ${Math.floor(opts.limit)}` : '';

  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM "${t}"${where} ORDER BY TIMESTAMP ASC${limitSql}`,
    params,
  );

  const out: GbHealthSample[] = [];

  for (const r of rows) {
    const ts = tsToDate(r.TIMESTAMP, 's'); // ★ 这张表是秒
    if (!ts) continue;

    const hr = num(r.HEART_RATE);
    if (hr !== null && isValidHeartRate(hr)) {
      out.push({ deviceId, metric: 'heart_rate', ts, value: { bpm: hr } });
    }

    const steps = num(r.STEPS);
    if (steps !== null && steps > 0) {
      out.push({ deviceId, metric: 'steps', ts, value: { count: steps } });
    }

    const spo2 = num(r.SPO2);
    if (spo2 !== null && isPlausibleSpo2(spo2)) {
      out.push({ deviceId, metric: 'spo2', ts, value: { spo2 } });
    }

    const stress = num(r.STRESS);
    if (stress !== null && isPlausibleStress(stress)) {
      out.push({ deviceId, metric: 'stress', ts, value: { stress } });
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 睡眠分期                                                             */
/* ------------------------------------------------------------------ */

/**
 * 读 `XIAOMI_SLEEP_STAGE_SAMPLE`（TIMESTAMP 是**毫秒**）。
 *
 * `STAGE` 列里 GB 存的是它自己的枚举整数。映射到与 Band 7 一致的
 * `deep`/`rem`/`light`/`awake` 四值 —— **必须一致**，否则同一晚的睡眠
 * 在两条链路下会显示成不同的分期。
 */
export function readXiaomiSleepStages(
  db: GbDb,
  opts: HuamiReadOptions = {},
): GbHealthSample[] {
  const t = XIAOMI_TABLES.sleepStage;
  if (!db.hasTable(t)) return [];

  const cols = db.columnNames(t);
  if (!cols.includes('TIMESTAMP') || !cols.includes('STAGE')) return [];

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    where = ' WHERE TIMESTAMP >= ?';
    params.push(opts.since.getTime()); // 毫秒
  }

  const rows = db.all<Record<string, unknown>>(
    `SELECT TIMESTAMP, STAGE FROM "${t}"${where} ORDER BY TIMESTAMP ASC`,
    params,
  );

  const out: GbHealthSample[] = [];
  for (const r of rows) {
    const ts = tsToDate(r.TIMESTAMP, 'ms'); // ★ 这张表是毫秒
    if (!ts) continue;
    const stage = decodeXiaomiSleepStage(r.STAGE);
    if (!stage) continue;
    out.push({ deviceId, metric: 'sleep_stage', ts, value: { stage } });
  }
  return out;
}

/**
 * GB 的睡眠分期枚举 → 四值字符串。
 *
 * GB 用的是 `SleepStage` 类里的常量（LIGHT/DEEP/REM/AWAKE 等）。
 * 认不出返回 `null` —— 不猜，因为猜错会把深睡算成清醒。
 */
export function decodeXiaomiSleepStage(v: unknown): XiaomiSleepStage | null {
  if (v === null || v === undefined) return null;

  if (typeof v === 'string') {
    const s = v.toLowerCase();
    if (s.includes('deep')) return 'deep';
    if (s.includes('rem')) return 'rem';
    if (s.includes('light')) return 'light';
    if (s.includes('awake') || s.includes('wake')) return 'awake';
    return null;
  }

  const n = Number(v);
  if (!Number.isFinite(n)) return null;

  /*
   * GB `SleepStage` 的取值（见 model/SleepStage.java）：
   *   0 = 未分类, 1 = 清醒, 2 = 浅睡, 4 = 深睡, 5 = REM
   * 3 是"睡着但未细分类"，归到 light（比丢掉好，也比算成 deep 保守）。
   */
  switch (n) {
    case 1:
      return 'awake';
    case 2:
      return 'light';
    case 3:
      return 'light';
    case 4:
      return 'deep';
    case 5:
      return 'rem';
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* 手动测量                                                             */
/* ------------------------------------------------------------------ */

/**
 * 读 `XIAOMI_MANUAL_SAMPLE`（TIMESTAMP 是**毫秒**）。
 *
 * `TYPE` 决定 `VALUE` 是什么意思：
 *   `0x11` 心率、`0x12` 血氧、`0x13` 压力、`0x44` 体温
 */
export function readXiaomiManualSamples(
  db: GbDb,
  opts: HuamiReadOptions = {},
): GbHealthSample[] {
  const t = XIAOMI_TABLES.manual;
  if (!db.hasTable(t)) return [];

  const cols = db.columnNames(t);
  if (!cols.includes('TIMESTAMP') || !cols.includes('TYPE') || !cols.includes('VALUE')) {
    return [];
  }

  const deviceId = resolveDeviceId(db);

  const params: unknown[] = [];
  let where = '';
  if (opts.since) {
    where = ' WHERE TIMESTAMP >= ?';
    params.push(opts.since.getTime()); // 毫秒
  }

  const rows = db.all<Record<string, unknown>>(
    `SELECT TIMESTAMP, TYPE, VALUE FROM "${t}"${where} ORDER BY TIMESTAMP ASC`,
    params,
  );

  const out: GbHealthSample[] = [];

  for (const r of rows) {
    const ts = tsToDate(r.TIMESTAMP, 'ms'); // ★ 这张表是毫秒
    if (!ts) continue;

    const value = num(r.VALUE);
    if (value === null) continue;

    switch (num(r.TYPE)) {
      case MANUAL_TYPE.HR:
        if (isValidHeartRate(value)) {
          out.push({ deviceId, metric: 'heart_rate', ts, value: { bpm: value } });
        }
        break;
      case MANUAL_TYPE.SPO2:
        if (isPlausibleSpo2(value)) {
          out.push({ deviceId, metric: 'spo2', ts, value: { spo2: value } });
        }
        break;
      case MANUAL_TYPE.STRESS:
        if (isPlausibleStress(value)) {
          out.push({ deviceId, metric: 'stress', ts, value: { stress: value } });
        }
        break;
      case MANUAL_TYPE.TEMPERATURE:
        // 体温：GB 存的是摄氏度 ×100（如 3655 = 36.55℃）
        if (value > 3000 && value < 4500) {
          out.push({
            deviceId,
            metric: 'body_temperature',
            ts,
            value: { celsius: Math.round(value) / 100 },
          });
        }
        break;
      default:
        // 未知 TYPE 不猜含义，直接跳过
        break;
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/** 取数值；null/undefined/空串/-1（GB 的"没测到"哨兵）都算无效 */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  // GB 大量使用 -1 表示"无数据/不支持"
  if (n === -1) return null;
  return n;
}

/**
 * 血氧是否可信。
 *
 * 区间 50~100 与 `004_functions.sql` 的兜底口径**必须一致** ——
 * 一个说"50 以上算数"、另一个说"60 以上"，就会出现
 * "写了但汇总时被丢掉"的静默不一致。
 */
export function isPlausibleSpo2(v: unknown): boolean {
  const n = Number(v);
  return Number.isFinite(n) && n >= 50 && n <= 100;
}

/** 压力是否可信。区间 1~100，与 SQL 兜底一致。 */
export function isPlausibleStress(v: unknown): boolean {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 && n <= 100;
}
