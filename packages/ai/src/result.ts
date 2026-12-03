/**
 * 统一结果容器
 *
 * 与规格 §8.7 的接口约定保持一致：
 *   成功 → { data: ... }
 *   失败 → { error: { code, message } }
 */

export type GuardErrorCode =
  | 'unknown_tool'
  | 'invalid_args'
  | 'not_write_tool'
  | 'write_requires_confirm'
  | 'write_failed'
  | 'undo_failed'
  | 'denied'
  | 'provider_not_configured'
  | 'rate_limited';

export interface OkResult<T> {
  ok: true;
  data: T;
}

export interface ErrResult {
  ok: false;
  error: {
    code: GuardErrorCode;
    message: string;
    /** 仅用于排查的附加信息（如 zod 的字段级错误），不下发堆栈 */
    details?: unknown;
  };
}

export type GuardResult<T> = OkResult<T> | ErrResult;

export function okResult<T>(data: T): OkResult<T> {
  return { ok: true, data };
}

export function err(code: GuardErrorCode, message: string, details?: unknown): ErrResult {
  const result: ErrResult = { ok: false, error: { code, message } };
  if (details !== undefined) result.error.details = details;
  return result;
}
