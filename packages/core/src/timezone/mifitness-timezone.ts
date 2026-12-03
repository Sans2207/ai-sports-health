/**
 * MiFitness 时区换算（规格 9.4 ⚠️ 关键，做错会导致全部时间整体偏移）
 *
 * 小米导出的 `timezone` 字段**以 15 分钟为单位**：
 *   `timezone: 32` → 32 × 15min = 480min = UTC+8
 * 因此**绝不能用系统时区解释时间戳**，必须用该字段换算。
 */

/** 小米 timezone 字段的单位（分钟） */
export const MIFITNESS_TIMEZONE_UNIT_MINUTES = 15;

/**
 * 小米 timezone 字段 → 时区偏移（分钟）。
 * @param raw 原始值，可能是数字或字符串
 */
export function mifitnessTimezoneToOffsetMinutes(raw: number | string | null | undefined): number {
  if (raw == null) return 0;
  const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * MIFITNESS_TIMEZONE_UNIT_MINUTES);
}

/** 时区偏移（分钟）→ 展示标签：480 → `UTC+8` */
export function offsetMinutesToLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/**
 * 时区偏移（分钟）→ IANA 名称。
 * 只覆盖项目关心的几个时区（中国大陆交付场景），未命中返回 `UTC±HH:MM`。
 * 用途：写入 `WorkoutSession.timezone`（规格 7.2 要求存 IANA 名）。
 */
export function offsetMinutesToIana(offsetMinutes: number): string {
  const map: Record<number, string> = {
    [-720]: 'Etc/GMT+12',
    [-480]: 'America/Los_Angeles',
    [-420]: 'America/Denver',
    [-360]: 'America/Chicago',
    [-300]: 'America/New_York',
    [0]: 'UTC',
    [60]: 'Europe/Berlin',
    [120]: 'Europe/Athens',
    [330]: 'Asia/Kolkata',
    [420]: 'Asia/Bangkok',
    // 中国大陆：本项目主要交付场景
    [480]: 'Asia/Shanghai',
    [540]: 'Asia/Tokyo',
    [570]: 'Australia/Adelaide',
    [600]: 'Australia/Sydney',
  };
  return map[offsetMinutes] ?? offsetMinutesToLabel(offsetMinutes);
}

/**
 * 归一化时间戳为毫秒。
 * 小米不同导出批次有秒 / 毫秒两种，用数量级判断（1e12 以上视为毫秒）。
 */
export function normalizeEpochMillis(raw: number | string): number | null {
  const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
  if (!Number.isFinite(value) || value <= 0) return null;
  // 秒级时间戳当前约 1.7e9；毫秒级约 1.7e12
  return value < 1e11 ? value * 1000 : value;
}

export interface OffsetDateTime {
  /** 目标时区下的 `YYYY-MM-DD` */
  date: string;
  /** 目标时区下的 `HH:mm:ss` */
  time: string;
  /** 目标时区下的 `YYYY-MM-DD HH:mm:ss` */
  dateTime: string;
  /** 目标时区下的年/月/日/时/分/秒 */
  parts: { year: number; month: number; day: number; hour: number; minute: number; second: number };
  /** 该时刻的 UTC 毫秒时间戳（存库用） */
  epochMillis: number;
  /** 时区偏移（分钟） */
  offsetMinutes: number;
}

/**
 * 把 epoch 时间戳按**指定偏移**解释成当地日期时间。
 *
 * 实现方式：`new Date(epoch + offset*60000)` 后用 UTC 取值，
 * 这样得到的年月日时分秒就是目标时区的"墙上时间"。
 */
export function toOffsetDateTime(raw: number | string, offsetMinutes: number): OffsetDateTime | null {
  const epochMillis = normalizeEpochMillis(raw);
  if (epochMillis == null) return null;

  const shifted = new Date(epochMillis + offsetMinutes * 60000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();

  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const time = `${pad(hour)}:${pad(minute)}:${pad(second)}`;

  return {
    date,
    time,
    dateTime: `${date} ${time}`,
    parts: { year, month, day, hour, minute, second },
    epochMillis,
    offsetMinutes,
  };
}

/**
 * MiFitness 时间戳 → 当地日期时间（一步到位，内部自动做 15 分钟单位换算）。
 */
export function mifitnessToLocalDateTime(
  rawTimestamp: number | string,
  rawTimezone: number | string | null | undefined,
): OffsetDateTime | null {
  return toOffsetDateTime(rawTimestamp, mifitnessTimezoneToOffsetMinutes(rawTimezone));
}

/**
 * 某一时刻在指定偏移下的自然日 `YYYY-MM-DD`。
 * 导入时把运动记录归入哪一天，必须用这个函数，不能用本地时区。
 */
export function localDateForOffset(rawTimestamp: number | string, offsetMinutes: number): string | null {
  return toOffsetDateTime(rawTimestamp, offsetMinutes)?.date ?? null;
}

/** 当地"墙上时间" → UTC 瞬间（Date 对象）。传入的时刻会被当作 offsetMinutes 时区的当地时间 */
export function offsetDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  offsetMinutes = 0,
): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60000);
}
