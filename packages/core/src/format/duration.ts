/**
 * 时长格式化（规格 4.8.1 `utils/duration.ts` 移植）
 *
 * 三种风格：
 * - `clock`：`1:23:45` / `23:45`（图表轴、训练详情）
 * - `short`：`1h23m` / `23m`（列表元信息，一行串联用）
 * - `long`：`1 小时 23 分`（正文、无障碍朗读）
 */

export type DurationStyle = 'clock' | 'short' | 'long';

/** 秒 → 时长文本 */
export function formatDuration(seconds: number | null | undefined, style: DurationStyle = 'clock'): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) {
    return style === 'long' ? '0 分钟' : style === 'short' ? '0m' : '0:00';
  }

  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  if (style === 'clock') {
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  if (style === 'short') {
    if (h > 0) return m > 0 ? `${h}h${m}m` : `${h}h`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  // long
  if (h > 0) return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  if (m > 0) return `${m} 分钟`;
  return `${s} 秒`;
}

/** 秒 → 分钟（四舍五入），用于热量/负荷估算 */
export function secondsToMinutes(seconds: number | null | undefined): number {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round(seconds / 60);
}

/** 分钟 → 秒 */
export function minutesToSeconds(minutes: number): number {
  return Math.round(minutes * 60);
}

/**
 * 解析「1h30m」「1 小时 30 分」「90min」「01:30:00」为秒。
 * 返回 null 表示无法解析（规格 4.9.6 `use-recipe-time.ts` 移植）。
 */
export function parseDuration(input: string): number | null {
  const raw = input.trim().toLowerCase();
  if (raw === '') return null;

  // 时钟形式
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(raw)) {
    const parts = raw.split(':').map(Number);
    if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
    return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  }

  let total = 0;
  let matched = false;

  const hourMatch = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|時)/.exec(raw);
  if (hourMatch) {
    total += Number(hourMatch[1]) * 3600;
    matched = true;
  }

  const minMatch = /(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)(?!s)/.exec(raw);
  if (minMatch) {
    total += Number(minMatch[1]) * 60;
    matched = true;
  }

  const secMatch = /(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds|秒)/.exec(raw);
  if (secMatch) {
    total += Number(secMatch[1]);
    matched = true;
  }

  if (matched) return Math.round(total);

  // 纯数字按分钟
  const asNumber = Number(raw);
  return Number.isFinite(asNumber) ? Math.round(asNumber * 60) : null;
}

/** 把两个时长字段合并显示：准备 10 分 + 烹饪 25 分 → 「共 35 分钟」 */
export function totalTimeLabel(prepMin?: number | null, cookMin?: number | null): string {
  const total = (prepMin ?? 0) + (cookMin ?? 0);
  return total > 0 ? `共 ${formatDuration(total * 60, 'long')}` : '时间未标注';
}

/** 倒计时文本（恢复时间用）：`3 天 4 小时` / `5 小时` */
export function formatRecoverHours(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours) || hours <= 0) return '已恢复';
  const days = Math.floor(hours / 24);
  const rest = Math.round(hours % 24);
  if (days > 0) return rest > 0 ? `${days} 天 ${rest} 小时` : `${days} 天`;
  return `${rest} 小时`;
}
