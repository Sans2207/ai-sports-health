/**
 * 应用层通用工具
 */

export { cn } from '@ash/ui';

/** 把公制数值与单位偏好转成展示文本（规格 §B1 单位偏好） */
export function displayWeight(kg: number | null | undefined, unit: 'kg' | 'lb' = 'kg'): string {
  if (kg == null) return '--';
  return unit === 'lb' ? `${(kg / 0.45359237).toFixed(1)} lb` : `${kg.toFixed(1)} kg`;
}

/* ------------------------------------------------------------------ */
/* 数字格式化（全站唯一口径）                                            */
/* ------------------------------------------------------------------ */

/**
 * 千分位分组。
 *
 * 为什么手写而不直接用 `toLocaleString('zh-CN')`：
 *   ① `toLocaleString` 依赖运行时的 ICU 数据。Node 精简构建（`--with-intl=none`
 *      或 small-icu）下 `zh-CN` 会静默退回不带分隔符的结果，**服务端与浏览器
 *      渲染出的字符串就不一样**，触发 React 水合警告（服务端 `2032` / 客户端 `2,032`）。
 *      这正是本项目这类 SSR 页面最怕的一类不一致。
 *   ② 本函数是纯字符串操作，服务端与客户端**必然得到同一个结果**。
 *   ③ 与 `components/animated-number.tsx` 里滚动终止帧用的 `format()` 采用
 *      完全相同的规则（同一个正则），所以「滚动结束后的值」与「静态渲染的值」
 *      一字不差 —— 这是首页招牌数字不闪的前提。
 *
 * 规则：整数部分每 3 位加一个英文逗号；不处理货币符号与单位。
 */
export function groupDigits(value: number | string): string {
  const raw = typeof value === 'number' ? String(value) : value;
  // 拆符号 / 整数 / 小数，避免对小数部分也分组
  const match = /^([+-]?)(\d+)(\.\d+)?$/.exec(raw.trim());
  if (!match) return raw;
  const [, sign = '', intPart = '', decPart = ''] = match;
  const withSep = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${withSep}${decPart}`;
}

/**
 * 热量：≥1000 加千分位，否则原样。
 *
 * 用在哪：热量、千卡目标、消耗（这些是四位数的主要来源）。
 * 为什么 <1000 不加：三个数字以内加逗号反而更难一眼扫读，
 * 而且会让「0 千卡」变成「0 千卡」/「1,000 千卡」两种形态混在同屏。
 *
 * @param value 数值（可为 null → 返回 '--'）
 * @param precision 小数位（默认 0：热量一律取整展示）
 */
export function formatKcal(value: number | null | undefined, precision = 0): string {
  if (value == null || !Number.isFinite(value)) return '--';
  const rounded = Number(value.toFixed(precision));
  // 绝对值 < 1000 不分组（含负数与小数的整数部分）
  if (Math.abs(Math.trunc(rounded)) < 1000) {
    return precision > 0 ? rounded.toFixed(precision) : String(rounded);
  }
  return groupDigits(
    precision > 0 ? rounded.toFixed(precision) : String(rounded),
  );
}

/**
 * 计数类：组数 / 次数 / 步数 / 天数 / 环数 等。
 *
 * 同样的规则（≥1000 才分组）。单独一个名字是为了让调用处**自解释**：
 * 看到 `formatCount(reps)` 就知道这是"个数"，不是热量。
 */
export function formatCount(value: number | null | undefined, precision = 0): string {
  return formatKcal(value, precision);
}

/**
 * 容量 / 距离 / 体重这类带小数的量。
 *
 * 与 formatKcal 的差别：默认保留 1 位小数（`1,234.5 kg` 而不是 `1235 kg`），
 * 因为训练容量与体重的小数位是有意义的，取整会丢信息。
 */
export function formatMetric(value: number | null | undefined, precision = 1): string {
  if (value == null || !Number.isFinite(value)) return '--';
  return formatKcal(value, precision);
}

/** 拼接查询串（保持参数顺序稳定，便于缓存） */
export function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    search.set(key, String(value));
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

/** 统一的接口错误形状（规格 §8.7：{error:{code,message}}） */
export interface ApiError {
  error: { code: string; message: string };
}

export function isApiError(payload: unknown): payload is ApiError {
  return typeof payload === 'object' && payload !== null && 'error' in payload;
}

/** 客户端安全取接口：失败时返回统一的错误对象，不抛异常打断渲染 */
export async function fetchJson<T>(input: string, init?: RequestInit): Promise<T | ApiError> {
  const response = await fetch(input, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });

  const payload = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok) {
    return payload && isApiError(payload)
      ? payload
      : { error: { code: 'request_failed', message: `请求失败（${response.status}）` } };
  }
  if (payload === null) {
    return { error: { code: 'empty_response', message: '服务端返回了空响应' } };
  }
  return payload;
}

/**
 * 写接口幂等键（规格 §8.7：Idempotency-Key 头，防弱网双击重复）
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
