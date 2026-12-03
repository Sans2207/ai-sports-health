/**
 * 日期工具（规格 4.4：FitTrackee 用 date-fns 4，本项目同选 date-fns 4；
 * 但领域层的这几个高频函数不引依赖，保持 core 零依赖、可在移动端与脚本里直接跑）
 *
 * 全部按**本地时区**计算——健康 App 的"今天"必须以用户所在时区的自然日为准。
 */

const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六'] as const;

/** Date → YYYY-MM-DD（本地时区） */
export function toIsoDate(date: Date | string | number): string {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** YYYY-MM-DD → Date（本地 00:00） */
export function fromIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
}

/** 当天 00:00 */
export function startOfDay(date: Date | string): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** 当天 23:59:59.999 */
export function endOfDay(date: Date | string): Date {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d;
}

/** 加/减天数（跨月跨年自动处理） */
export function addDays(date: Date | string, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** b − a 的天数差（按自然日，忽略时刻） */
export function diffDays(a: Date | string, b: Date | string): number {
  const MS_PER_DAY = 86400000;
  const da = startOfDay(a).getTime();
  const db = startOfDay(b).getTime();
  return Math.round((db - da) / MS_PER_DAY);
}

/** 是否同一天 */
export function isSameDay(a: Date | string, b: Date | string): boolean {
  return toIsoDate(a) === toIsoDate(b);
}

/** 所在周的周一（本地 00:00）。ISO 周：周一为一周之始 */
export function weekStart(date: Date | string): Date {
  const d = startOfDay(date);
  const day = d.getDay(); // 0=周日
  const diff = day === 0 ? -6 : 1 - day;
  return addDays(d, diff);
}

/** 所在周的周日 */
export function weekEnd(date: Date | string): Date {
  return addDays(weekStart(date), 6);
}

/** 所在月的第一天 */
export function monthStart(date: Date | string): Date {
  const d = startOfDay(date);
  d.setDate(1);
  return d;
}

/** 所在月的最后一天 */
export function monthEnd(date: Date | string): Date {
  const d = monthStart(date);
  d.setMonth(d.getMonth() + 1);
  d.setDate(0);
  return d;
}

/** 星期几中文简写：一/二/…/日 */
export function weekdayLabel(date: Date | string): string {
  return WEEKDAY_CN[new Date(date).getDay()]!;
}

/** 是否周末 */
export function isWeekend(date: Date | string): boolean {
  const day = new Date(date).getDay();
  return day === 0 || day === 6;
}

/**
 * 相对日文案：今天 / 昨天 / 前天 / 周X / M月D日
 * 用于列表与日历头部（规格 11.3 法则 #12：元信息一行串联）。
 */
export function relativeDayLabel(date: Date | string, today: Date | string = new Date()): string {
  const diff = diffDays(date, today);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff === 2) return '前天';
  if (diff === -1) return '明天';
  if (diff === -2) return '后天';
  if (diff > -7 && diff < 0) return `周${weekdayLabel(date)}`;

  const d = new Date(date);
  const sameYear = d.getFullYear() === new Date(today).getFullYear();
  return sameYear ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 相对时间文案（分钟级）：刚刚 / N 分钟前 / N 小时前 / 昨天 / M月D日
 * 用于「最近一次同步」这类小时级的时效标注（日级文案用 relativeDayLabel）。
 *
 * 为什么要单开一支：`relativeDayLabel` 只算「天差」，
 * 2 小时前的同步和 20 小时前的同步都会被它说成"今天"——那就把话说糊了。
 */
export function relativeTimeLabel(ts: Date | string, now: Date | string = new Date()): string {
  const t = new Date(ts).getTime();
  const n = new Date(now).getTime();
  if (!Number.isFinite(t) || !Number.isFinite(n)) return '';

  const minutes = Math.floor((n - t) / 60_000);
  if (minutes < 1) return '刚刚'; // 含时钟轻微漂移导致的"未来"值
  if (minutes < 60) return `${minutes} 分钟前`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;

  return relativeDayLabel(ts, now);
}

/** 生成 [from, to] 的连续 ISO 日期数组（含首尾），跨月跨年安全 */
export function dateRange(from: Date | string, to: Date | string): string[] {
  const out: string[] = [];
  let cursor = startOfDay(from);
  const end = startOfDay(to);
  // 上限保护：避免误传超大区间把内存打爆
  let guard = 0;
  while (cursor.getTime() <= end.getTime() && guard < 20000) {
    out.push(toIsoDate(cursor));
    cursor = addDays(cursor, 1);
    guard++;
  }
  return out;
}

/** 近 N 天的 ISO 日期数组（含今天，升序） */
export function lastNDays(n: number, today: Date | string = new Date()): string[] {
  const end = startOfDay(today);
  return dateRange(addDays(end, -(n - 1)), end);
}

/**
 * ISO 周字符串 `YYYY-Www`（备餐计划 `/api/mealplan?week=` 用，规格 8.7）。
 * 以该周周四所在年份为归属年（ISO 8601 规则）。
 */
export function isoWeekString(date: Date | string): string {
  const thursday = addDays(weekStart(date), 3);
  const year = thursday.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const firstWeekStart = weekStart(jan4);
  const week = Math.floor(diffDays(firstWeekStart, weekStart(date)) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** 月份键 `YYYY-MM` */
export function monthKey(date: Date | string): string {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 时段问候语（首页问候，配合用户名使用） */
export function greeting(date: Date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}
