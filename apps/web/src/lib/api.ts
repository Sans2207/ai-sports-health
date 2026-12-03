/**
 * Route Handler 通用工具（规格 §8.7 的「通用约定」）
 *
 * 统一约定（所有 API 都必须遵守）：
 *  - 成功：`{ data: ... }`；列表类统一 `{ data: [], total, page, pageSize }`
 *  - 失败：`{ error: { code, message } }`，绝不裸抛堆栈
 *  - 入参一律 zod 校验后再用
 *  - 写接口读 `Idempotency-Key` 头做去重（防弱网双击重复提交）
 */

import { ZodError, type ZodTypeAny, type output as ZodOutput } from 'zod';
import { resolveUserId } from '@/lib/auth/session';

/* ----------------------------- 响应 ----------------------------- */

export function ok<T>(data: T, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function okList<T>(
  items: T[],
  meta: { total: number; page: number; pageSize: number },
): Response {
  return new Response(
    JSON.stringify({ data: items, total: meta.total, page: meta.page, pageSize: meta.pageSize }),
    { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } },
  );
}

export type ApiErrorCode =
  | 'invalid_json'
  | 'invalid_args'
  | 'unauthorized'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'upstream_failed'
  | 'server_error';

export function fail(code: ApiErrorCode, message: string, status = 400, details?: unknown): Response {
  const body: Record<string, unknown> = { error: { code, message } };
  if (details !== undefined) (body.error as Record<string, unknown>).details = details;
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** 把 zod 的字段级错误翻译成一句人话（不暴露字段名以外的技术细节） */
export function failFromZod(error: ZodError): Response {
  const first = error.issues[0];
  const message = first
    ? first.message && first.message !== 'Required' && first.message !== 'Invalid input'
      ? first.message
      : `参数「${first.path.join('.') || '请求体'}」不合法`
    : '参数校验失败';
  return fail('invalid_args', message, 400, error.flatten().fieldErrors);
}

/* ----------------------------- 入参 ----------------------------- */

/** 解析 JSON body；失败直接返回可用的错误响应 */
export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<{ ok: true; body: T } | { ok: false; response: Response }> {
  try {
    const body = (await request.json()) as T;
    return { ok: true, body };
  } catch {
    return { ok: false, response: fail('invalid_json', '请求体不是合法 JSON', 400) };
  }
}

/**
 * 用 zod 校验；失败直接返回错误响应。
 *
 * ⚠️ 泛型收在「schema 类型」上并返回 `z.output<TSchema>`，而不是 `ZodType<T>`：
 * 后者在 schema 的输入/输出类型不同时（例如 `.default([])`）会把 T 推断成
 * 输入类型，导致 `.default()` 的字段在调用处仍被当成 `undefined`。
 */
export function validate<TSchema extends ZodTypeAny>(
  schema: TSchema,
  input: unknown,
): { ok: true; data: ZodOutput<TSchema> } | { ok: false; response: Response } {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, response: failFromZod(parsed.error) };
  return { ok: true, data: parsed.data as ZodOutput<TSchema> };
}

/**
 * 分页参数。
 *
 * ⚠️ 2026-11-02 修复：`Number('Infinity')` 得到的是 `Infinity`（不是 NaN），
 * 所以 `|| 20` 这个兜底**根本不会触发** —— `?page=Infinity` 会让 `skip` 变成
 * `Infinity`，传进 Prisma 直接抛错 → 四个列表接口全 500。
 *
 * 三道防线：
 *  ① `Number.isFinite` 挡掉 Infinity / -Infinity / NaN（`||` 只挡 NaN 和 0）；
 *  ② `Math.trunc` 挡掉小数（`page=1.5` 会让 skip 变成非整数）；
 *  ③ `MAX_PAGE` 上界 —— 深分页既慢又没有实际用途（没人会翻到第 100 万页），
 *     而且超大 page 会让 `skip` 溢出成不合理的值。
 */
const MAX_PAGE = 100_000;

export function readPagination(url: URL, defaults: { pageSize?: number; maxPageSize?: number } = {}) {
  const rawSize = Number(url.searchParams.get('pageSize') ?? defaults.pageSize ?? 20);
  const size = Number.isFinite(rawSize) ? Math.trunc(rawSize) : (defaults.pageSize ?? 20);
  const pageSize = Math.min(Math.max(size, 1), defaults.maxPageSize ?? 100);

  const rawPage = Number(url.searchParams.get('page') ?? 1);
  const Page = Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1;
  const page = Math.min(Math.max(Page, 1), MAX_PAGE);

  return { page, pageSize, skip: (page - 1) * pageSize };
}

/* ----------------------------- 身份 ----------------------------- */

export interface AuthedContext {
  userId: number;
}

/**
 * 取当前用户；未登录返回 401 响应。
 * 用法：
 *   const auth = await requireUser();
 *   if (!auth.ok) return auth.response;
 *   // auth.userId 可用
 */
export async function requireUser(): Promise<
  { ok: true; userId: number } | { ok: false; response: Response }
> {
  const userId = await resolveUserId();
  if (userId == null) {
    return { ok: false, response: fail('unauthorized', '请先登录', 401) };
  }
  return { ok: true, userId };
}

/* --------------------------- 幂等键 --------------------------- */

/** 内存级幂等键去重（单实例够用；多实例时应改用 Redis/表） */
const idempotencyCache = new Map<string, { at: number; body: string; status: number }>();
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

/** 检查是否重复提交；返回已缓存的响应表示这是重放 */
export function checkIdempotency(request: Request): { replay: Response | null; key: string | null } {
  const key = request.headers.get('idempotency-key');
  if (!key) return { replay: null, key: null };

  const now = Date.now();
  for (const [k, v] of idempotencyCache) {
    if (now - v.at > IDEMPOTENCY_TTL_MS) idempotencyCache.delete(k);
  }

  const hit = idempotencyCache.get(key);
  if (!hit) return { replay: null, key };

  return {
    replay: new Response(hit.body, {
      status: hit.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'x-idempotent-replay': '1' },
    }),
    key,
  };
}

/** 记录幂等键结果 */
export function rememberIdempotency(key: string | null, body: string, status: number): void {
  if (!key) return;
  idempotencyCache.set(key, { at: Date.now(), body, status });
}

/* --------------------------- 统一兜底 --------------------------- */

/** 包一层 try/catch，避免任何未捕获异常把 500 堆栈吐给前端 */
export async function guarded(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';
    console.error('[api] 未捕获异常：', message);
    return fail('server_error', '服务暂时不可用，请稍后重试', 500);
  }
}
/* ----------------------------- 日期参数 ----------------------------- */

/**
 * 校验 `YYYY-MM-DD` 形式的日期参数。
 *
 * 为什么需要它（2026-11-02 实测）：`new Date('abc')` 得到 `Invalid Date`，
 * 直接塞进 Prisma 的 `where` 会抛错 → `/api/workouts?from=abc` 等三个接口
 * 返回 500。别处已经用 `dateOnly` 这类 zod schema 校验了写入路径，
 * 但 GET 的查询参数一直是裸的。
 *
 * 两个细节：
 *  ① 只认 `YYYY-MM-DD`，不认 `2026-1-1` 或带时间的字符串 —— 查询参数的语义是
 *     「哪一天」，放宽格式会让 `2026-1-1` 与 `2026-01-01` 走出不同结果；
 *  ② 校验**日历真实性**：`2026-02-30` 符合格式但不是真实日期，
 *     `new Date('2026-02-30')` 会静默滚到 3 月 2 日 —— 静默改数据比报错更糟。
 *
 * @returns 合法的 ISO 日期串；不合法返回 null（调用方决定是回退默认值还是报 400）
 */
export function parseDateOnly(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;

  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(date.getTime())) return null;

  /* 回读三个分量，确认没有被 Date 的「溢出滚动」悄悄改掉 */
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

/**
 * 读取日期区间参数；任一参数非法就返回 400 响应。
 *
 * 用法：
 *   const range = readDateRange(url, { from: addDaysIso(todayIso(), -89), to: todayIso() });
 *   if (!range.ok) return range.response;
 *   const { from, to } = range;
 */
export function readDateRange(
  url: URL,
  defaults: { from: string; to: string },
): { ok: true; from: string; to: string } | { ok: false; response: Response } {
  const rawFrom = url.searchParams.get('from');
  const rawTo = url.searchParams.get('to');

  const from = rawFrom === null ? defaults.from : parseDateOnly(rawFrom);
  const to = rawTo === null ? defaults.to : parseDateOnly(rawTo);

  if (from === null) {
    return { ok: false, response: fail('invalid_args', 'from 必须是 YYYY-MM-DD 格式的有效日期', 400) };
  }
  if (to === null) {
    return { ok: false, response: fail('invalid_args', 'to 必须是 YYYY-MM-DD 格式的有效日期', 400) };
  }
  if (from > to) {
    return { ok: false, response: fail('invalid_args', 'from 不能晚于 to', 400) };
  }
  return { ok: true, from, to };
}