/**
 * MiFitness CSV 适配器（规格 §9.2 / §9.3）
 *
 * 小米导出的 CSV 里，业务字段藏在 `Value` 列的 JSON 中（列本身只放
 * Category / DeviceID / Metric / Timestamp 等壳信息）。本模块负责：
 *   1. 把 Value JSON 与行字段合并成一张扁平表
 *   2. 按规格 §9.2 的映射表转换成项目内部结构
 *   3. 用 MiFitness 的 timezone 字段（15 分钟单位）换算当地时间（规格 §9.4）
 *
 * 适配器只做"解析"，不碰数据库；写库与幂等去重在 import-mifitness.ts。
 */

import {
  mifitnessTimezoneToOffsetMinutes,
  normalizeEpochMillis,
  offsetMinutesToIana,
  toOffsetDateTime,
} from '@ash/core';
import { pick, toInt, toJson, toNumber } from './csv.ts';

/** 适配器名（写入 ImportBatch.adapter） */
export type MifitnessAdapter =
  | 'mifitness_sport'
  | 'mifitness_fitness'
  | 'mifitness_aggregated'
  | 'mifitness_profile'
  | 'unknown';

/**
 * 按文件名识别适配器（规格 §9.1 的五份文件）。
 * 名称匹配不区分大小写，允许前后缀差异。
 */
export function detectAdapter(filename: string): MifitnessAdapter {
  const name = filename.toLowerCase();
  if (name.includes('sport_record') || name.includes('sportrecord')) return 'mifitness_sport';
  if (name.includes('aggregated_fitness') || name.includes('aggregatedfitness')) return 'mifitness_aggregated';
  if (name.includes('fitness_data') || name.includes('fitnessdata')) return 'mifitness_fitness';
  if (name.includes('profile')) return 'mifitness_profile';
  return 'unknown';
}

/** 把 Value JSON 与行字段合并（行字段优先，便于人工覆盖） */
function flatten(row: Record<string, string>): Record<string, string> {
  const payload = toJson<Record<string, unknown>>(pick(row, 'Value', 'value_', 'valueJson')) ?? {};
  const flat: Record<string, string> = {};

  for (const [k, v] of Object.entries(payload)) {
    if (v == null) continue;
    flat[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  for (const [k, v] of Object.entries(row)) {
    if (v !== '') flat[k] = v;
  }
  return flat;
}

/* ------------------------------------------------------------------ */
/* 运动记录（hlth_center_sport_record.csv，规格 §9.2）                  */
/* ------------------------------------------------------------------ */

export interface ImportedWorkout {
  /** 归一化后的运动类型码 */
  sportType: string;
  /** MiFitness 原始类型码（用于排查未登记类型） */
  rawSportType: string;
  startAt: Date;
  endAt: Date | null;
  /** IANA 时区名，由 timezone 字段换算而来 */
  timezone: string;
  timezoneOffsetMinutes: number;
  durationS: number | null;
  calories: number | null;
  totalCalories: number | null;
  avgHr: number | null;
  maxHr: number | null;
  minHr: number | null;
  hrZones: { warmup: number; fat_burn: number; aerobic: number; anaerobic: number; extreme: number } | null;
  trainEffect: number | null;
  aerobicEffectLevel: number | null;
  anaerobicEffectLevel: number | null;
  trainLoad: number | null;
  trainLoadLevel: number | null;
  recoverHours: number | null;
  distanceKm: number | null;
  /** 原始行全字段，便于后续补映射而不必重新导入 */
  raw: Record<string, string>;
}

/** 心率区间字段别名（小米不同版本命名有差异） */
const HR_ZONE_ALIASES = {
  warmup: ['hrm_warm_up_duration', 'hrm_warmup_duration', 'warm_up_duration'],
  fat_burn: ['hrm_fat_burn_duration', 'hrm_fatburn_duration', 'fat_burn_duration'],
  aerobic: ['hrm_aerobic_duration', 'aerobic_duration'],
  anaerobic: ['hrm_anaerobic_duration', 'anaerobic_duration'],
  extreme: ['hrm_extreme_duration', 'hrm_limit_duration', 'extreme_duration'],
} as const;

/**
 * 距离字段 → **公里**。
 *
 * ⚠️ 单位陷阱（2026-10-29 线上实测）：
 * 小米 sport_record 里的 `distance` 单位是**米**，不是公里。
 * 证据：线下 5 条 mifitness 记录存的是 1179 / 1202 / 1210 / 2595 / 2689，
 * 配上各自的时长（587~3516 秒）——
 *   · 按**米**读：1.18~2.69 km / 10~59 分钟 ≈ 7 km/h，慢跑，合理；
 *   · 按公里读：1179 km / 10 分钟，物理上不可能。
 * 改动前直接当公里写库，后果是「全部记录」里户外跑累计显示 5372 km
 * （15 次跑步跑出五千公里），这个数字一眼假。
 *
 * 为什么不按数值大小猜（比如 >100 就当米）：**百公里骑行是正常的**，
 * 一刀切会把真实的 120 km 骑行再除以 1000。按**字段名**判断才准确：
 *   `distance`                      → 米，÷1000
 *   `distance_km` / `totalDistance` → 已是公里，直接用
 */
function toDistanceKm(flat: Record<string, string>): number | null {
  const alreadyKm = toNumber(pick(flat, 'distance_km', 'totalDistance'));
  if (alreadyKm != null) return alreadyKm;

  const meters = toNumber(pick(flat, 'distance'));
  if (meters == null) return null;
  // 保留 2 位小数，与库里 numeric 的精度习惯一致
  return Math.round((meters / 1000) * 100) / 100;
}

/**
 * 解析一条运动记录。
 * 返回 null 表示缺少必要字段（start_time 无法解析）。
 */
export function parseSportRecord(row: Record<string, string>): ImportedWorkout | null {
  const flat = flatten(row);

  // ⚠️ 优先读 CSV 的 Key / Category 列（**已归一化的英文名**：strength_training 等），
  //    再退回 Value JSON 里的 sport_type。
  //    原因：MiFitness 导出里 `sport_type` 是**数值码**（308 / 300 / 14 / 1 / 332），
  //    而 MIFITNESS_SPORT_MAP 登记的是英文名 —— 直接用数值码会退化成 '308' 这种裸数字。
  //    顺序上 Key 优先于 Category：实测 outdoor_running 的 Category 写作笼统的 'running'，
  //    只有 Key 才是精确名（199 条里 5 条跑步会因此被归错）。
  const rawSportType =
    pick(flat, 'Key', 'key', 'Category', 'category')?.trim() ||
    pick(flat, 'sport_type', 'sportType', 'type')?.trim() ||
    'unknown';

  const startRaw = pick(flat, 'start_time', 'startTime', 'startTimeStamp');
  const startMillis = startRaw ? normalizeEpochMillis(startRaw) : null;
  if (startMillis == null) return null;

  // ⚠️ 时区必须用 timezone 字段（15 分钟单位），不能用系统时区（规格 §9.4）
  const offsetMinutes = mifitnessTimezoneToOffsetMinutes(pick(flat, 'timezone', 'time_zone', 'tz'));
  const startLocal = toOffsetDateTime(startMillis, offsetMinutes)!;

  const endRaw = pick(flat, 'end_time', 'endTime');
  const endMillis = endRaw ? normalizeEpochMillis(endRaw) : null;

  const hrmRaw = {
    warmup: toInt(pick(flat, ...HR_ZONE_ALIASES.warmup)),
    fat_burn: toInt(pick(flat, ...HR_ZONE_ALIASES.fat_burn)),
    aerobic: toInt(pick(flat, ...HR_ZONE_ALIASES.aerobic)),
    anaerobic: toInt(pick(flat, ...HR_ZONE_ALIASES.anaerobic)),
    extreme: toInt(pick(flat, ...HR_ZONE_ALIASES.extreme)),
  };
  const hasZones = Object.values(hrmRaw).some((v) => v != null);

  return {
    sportType: rawSportType, // 归一化交给调用方（需查表）
    rawSportType,
    startAt: new Date(startLocal.epochMillis),
    endAt: endMillis == null ? null : new Date(endMillis),
    timezone: offsetMinutesToIana(offsetMinutes),
    timezoneOffsetMinutes: offsetMinutes,
    durationS: toInt(pick(flat, 'duration', 'duration_s')),
    calories: toNumber(pick(flat, 'calories', 'active_calories')),
    totalCalories: toNumber(pick(flat, 'total_cal', 'total_calories')),
    avgHr: toInt(pick(flat, 'avg_hrm', 'avg_hr', 'averageHeartRate')),
    maxHr: toInt(pick(flat, 'max_hrm', 'max_hr', 'maxHeartRate')),
    minHr: toInt(pick(flat, 'min_hrm', 'min_hr', 'minHeartRate')),
    hrZones: hasZones
      ? {
          warmup: hrmRaw.warmup ?? 0,
          fat_burn: hrmRaw.fat_burn ?? 0,
          aerobic: hrmRaw.aerobic ?? 0,
          anaerobic: hrmRaw.anaerobic ?? 0,
          extreme: hrmRaw.extreme ?? 0,
        }
      : null,
    trainEffect: toNumber(pick(flat, 'train_effect', 'trainEffect')),
    aerobicEffectLevel: toInt(pick(flat, 'aerobic_train_effect_level', 'aerobicEffectLevel')),
    anaerobicEffectLevel: toInt(pick(flat, 'anaerobic_train_effect_level', 'anaerobicEffectLevel')),
    trainLoad: toNumber(pick(flat, 'train_load', 'trainLoad')),
    trainLoadLevel: toInt(pick(flat, 'train_load_level', 'trainLoadLevel')),
    recoverHours: toInt(pick(flat, 'recover_time', 'recoverTime', 'recover_hours')),
    distanceKm: toDistanceKm(flat),
    raw: flat,
  };
}

/* ------------------------------------------------------------------ */
/* 原始采样（hlth_center_fitness_data.csv，5 分钟粒度）                 */
/* ------------------------------------------------------------------ */

export interface ImportedSample {
  deviceId: string;
  metric: string;
  ts: Date;
  value: Record<string, unknown>;
}

/**
 * 解析一条原始采样。
 * 表结构通常是 Category / DeviceID / Metric / Timestamp / Value。
 *
 * 注意：`ts` 存的是 **UTC 瞬间**（timestamptz），当地自然日在查询时
 * 按用户的 MiFitness 时区偏移换算，这样同一份数据换时区也不会错位。
 */
export function parseFitnessSample(row: Record<string, string>): ImportedSample | null {
  // ⚠️ 指标名在 MiFitness 导出里叫 **Key**（不是 Metric/Category）；
  //    设备标识在 **Sid**（形如 huami.39872/AAABR52UF30102）。
  //    漏读这两个字段的后果很严重：health_sample 的唯一键是 (user, device, metric, ts)，
  //    全都写成 'unknown' 会让**不同指标在同一时间戳上互相覆盖**，真丢数据
  //    （实测 221 万行只落库 86 万，其中绝大多数是被误判成重复）。
  const deviceId =
    pick(row, 'DeviceID', 'device_id', 'deviceId', 'Did', 'did', 'Sid', 'sid')?.trim() ?? 'unknown';
  const metric =
    pick(row, 'Metric', 'metric', 'Category', 'category', 'Key', 'key')?.trim() ?? 'unknown';

  const tsRaw = pick(row, 'Timestamp', 'timestamp', 'time', 'ts');
  const millis = tsRaw ? normalizeEpochMillis(tsRaw) : null;
  if (millis == null) return null;

  // Value 原样保留全字段，不做有损裁剪（规格 §9.4）
  const value = toJson<Record<string, unknown>>(pick(row, 'Value', 'value')) ?? {};

  return { deviceId, metric, ts: new Date(millis), value };
}

/* ------------------------------------------------------------------ */
/* 日聚合（hlth_center_aggregated_fitness_data.csv）                    */
/* ------------------------------------------------------------------ */

export interface ImportedDailyAggregate {
  /** 当地自然日 YYYY-MM-DD */
  date: string;
  deviceId: string;
  /** 指标名，写入 health_sample.metric（daily.*） */
  metric: string;
  /**
   * 存储用时间戳。
   *
   * ⚠️ 约定（很重要）：daily.* 是"按当地自然日聚合"的数据，不是某一瞬间的事件。
   * 因此这里存 **该当地日期对应的 UTC 零点**（即只保留日期语义），
   * 这样 `ts::date` 在任何数据库时区设置下都等于用户当地的这一天，
   * 不会因为服务器时区（多半是 UTC）而整体前移一天。
   * 真正的当地时刻（含时分秒）放在 value.__localDateTime 里备查。
   */
  ts: Date;
  value: Record<string, unknown>;
}

/**
 * 解析一条日聚合记录。
 * 小米的日聚合行里，Metric 形如 `daily.steps` / `daily.sleep`，
 * 也有部分版本用 `Category=weight` 直接承载体重。
 */
export function parseDailyAggregate(row: Record<string, string>): ImportedDailyAggregate | null {
  // 同 parseFitnessSample：设备看 Sid，指标看 Key
  const deviceId =
    pick(row, 'DeviceID', 'device_id', 'Did', 'did', 'Sid', 'sid')?.trim() ?? 'unknown';
  let metric =
    pick(row, 'Metric', 'metric', 'Category', 'category', 'Key', 'key')?.trim() ?? '';

  const tsRaw = pick(row, 'Timestamp', 'timestamp', 'time', 'ts', 'date');
  const millis = tsRaw ? normalizeEpochMillis(tsRaw) : null;
  if (millis == null) return null;

  // 用 MiFitness 的 timezone 字段换算当地日期（绝不用系统时区，规格 §9.4）
  const offsetMinutes = mifitnessTimezoneToOffsetMinutes(pick(row, 'timezone', 'time_zone', 'tz'));
  const local = toOffsetDateTime(millis, offsetMinutes)!;

  if (metric && !metric.startsWith('daily.')) metric = `daily.${metric}`;
  if (!metric) metric = 'daily.unknown';

  const rawValue = toJson<Record<string, unknown>>(pick(row, 'Value', 'value')) ?? {};

  // 纯标记行（daily_mark 的 {"has_data":true}）与真实数据行在**同一时间戳**上，
  // 会撞 health_sample 的唯一键 —— 一旦标记行先落库，真实数据就被静默丢弃
  // （实测 1893 个「日期×指标」里有 1672 个同时存在两种 Tag）。直接跳过标记行。
  if (isMarkerOnly(rawValue)) return null;

  return {
    date: local.date,
    deviceId,
    metric,
    // ⚠️ 必须用**当地日期的 UTC 零点**（而不是 fromIsoDate 的「服务器本地零点」）：
    //    fn_materialize_daily_summary 是按 `to_char(ts AT TIME ZONE 'UTC')` 反推日期的，
    //    用本地零点存进去，在 UTC+8 服务器上整体会**错一天**（实测 919 天全部偏移）。
    ts: new Date(`${local.date}T00:00:00.000Z`),
    value: { ...normalizeDailyValue(metric, rawValue), __localDateTime: local.dateTime },
  };
}

/** 只有 has_data 之类的标记、没有任何数值字段 */
function isMarkerOnly(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value).filter((k) => !k.startsWith('__'));
  if (keys.length === 0) return true;
  if (keys.length > 1 || keys[0] !== 'has_data') return false;
  return true;
}

function toFiniteNumber(input: unknown): number | null {
  return typeof input === 'number' && Number.isFinite(input) ? input : null;
}

/**
 * 把 MiFitness 的日聚合字段名，归一成 `fn_materialize_daily_summary` 认的那套键。
 *
 * 两边对不上的地方（实测 2026-10-02 导出）：
 *   stress      → {avg_stress}            SQL 读 value->>'stress'
 *   spo2        → {avg_spo2}              SQL 读 value->>'spo2'
 *   heart_rate  → {avg_rhr}               SQL 读 value->>'resting_hr'
 *   valid_stand → {count}                 SQL 读 value->>'stand_count'
 *   sleep       → {segment_details[].duration}  SQL 读 value->>'sleep_min'
 * 不归一的话 daily_summary 会全是空值（实测 923 天全部 steps=0 / 其余 null）。
 */
function normalizeDailyValue(metric: string, raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw };

  switch (metric) {
    case 'daily.stress': {
      const v = toFiniteNumber(raw.avg_stress) ?? toFiniteNumber(raw.stress);
      if (v != null) out.stress = Math.round(v);
      break;
    }
    case 'daily.spo2': {
      const v = toFiniteNumber(raw.avg_spo2) ?? toFiniteNumber(raw.spo2);
      if (v != null) out.spo2 = v;
      break;
    }
    case 'daily.heart_rate': {
      // 注意：**不要**把这里映射成 resting_hr。
      // MiFitness 日聚合里的 `resting_hr` 实测等于 avg_hr（107 / 125 / 111 …），
      // 拿它当静息心率会显示成「静息 107」这种明显不对的数。
      // 静息心率交给 fn_materialize_daily_summary 的兜底：取当日 heart_rate 原始采样的最低 bpm。
      break;
    }
    case 'daily.resting_hr': {
      const v = toFiniteNumber(raw.avg_rhr) ?? toFiniteNumber(raw.resting_hr);
      if (v != null) out.resting_hr = Math.round(v);
      break;
    }
    case 'daily.valid_stand': {
      const v = toFiniteNumber(raw.count) ?? toFiniteNumber(raw.stand_count);
      if (v != null) out.stand_count = Math.round(v);
      break;
    }
    case 'daily.sleep': {
      // 睡眠时长在 segment_details[].duration（分钟），逐段累加
      const segments = Array.isArray(raw.segment_details) ? raw.segment_details : [];
      const total = segments.reduce((sum, segment) => {
        if (!segment || typeof segment !== 'object') return sum;
        return sum + (toFiniteNumber((segment as Record<string, unknown>).duration) ?? 0);
      }, 0);
      const v = total > 0 ? Math.round(total) : toFiniteNumber(raw.sleep_min);
      if (v != null) out.sleep_min = v;
      break;
    }
    default:
      break;
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 档案（user_fitness_profile.csv，1 行）                               */
/* ------------------------------------------------------------------ */

export interface ImportedProfile {
  maxHrm: number | null;
  dailyCalorieGoal: number | null;
  dailyStepGoal: number | null;
  initialWeightKg: number | null;
  /** 其余字段原样保留 */
  raw: Record<string, string>;
}

export function parseProfile(row: Record<string, string>): ImportedProfile {
  return {
    maxHrm: toInt(pick(row, 'MaxHrm', 'max_hrm', 'maxHr')),
    dailyCalorieGoal: toInt(pick(row, 'DailyCalGoal', 'daily_cal_goal', 'calorieGoal')),
    dailyStepGoal: toInt(pick(row, 'DailyStepGoal', 'daily_step_goal', 'stepGoal')),
    initialWeightKg: toNumber(pick(row, 'InitialWeight', 'initial_weight')),
    raw: row,
  };
}
