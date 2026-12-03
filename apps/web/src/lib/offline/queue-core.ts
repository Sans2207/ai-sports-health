/**
 * 离线写队列 —— 纯逻辑层（零依赖、零浏览器 API，可在 Node 下直接自测）
 *
 * 规格 §3.8「离线」：断网可记录，联网自动同步。
 * 本文件只放**纯函数**：排序 / 去重 / 重试上限 / 重放结果判定。
 * 真正的 IndexedDB 读写与网络请求在 ./queue.ts（浏览器侧）。
 *
 * 为什么拆成两层：
 *  - IndexedDB 与 fetch 无法在 Node 里跑，拆出来后重试与去重规则可被 `node --test` 覆盖；
 *  - 规则集中一处，UI（待同步徽标）与同步器共用同一套判定，不会各写一遍。
 *
 * ⚠️ 本文件被 `node --test` 直接执行，因此：
 *  - 不写任何 import（保持零运行时依赖）；
 *  - 只用可被 TypeScript「类型擦除」的语法（不写 enum / namespace）。
 */

/* ----------------------------- 类型 ----------------------------- */

/** 目前支持离线入队的写操作（规格 §3.8：运动 / 饮食 / 饮水） */
export type OfflineOpKind = 'workout' | 'meal' | 'water';

/** 每种操作的中文名（UI 文案统一从这里取） */
export const OFFLINE_KIND_LABELS: Record<OfflineOpKind, string> = {
  workout: '运动记录',
  meal: '饮食记录',
  water: '饮水记录',
};

/** 每种操作对应的后端写接口（均为幂等接口，读 `Idempotency-Key` 头，规格 §8.7） */
export const OFFLINE_KIND_ENDPOINTS: Record<OfflineOpKind, string> = {
  workout: '/api/workouts',
  meal: '/api/meal-logs',
  water: '/api/water',
};

/** 单条操作的重试上限：超过即「暂存」（保留数据但不再自动重放，等用户手动处理） */
export const MAX_ATTEMPTS = 5;

/** 一条待同步操作 */
export interface OfflineOp {
  /** 本地主键（等于 idempotencyKey，天然去重） */
  id: string;
  kind: OfflineOpKind;
  /** 重放目标接口 */
  endpoint: string;
  method: 'POST';
  /** 请求体（原样重放） */
  body: unknown;
  /**
   * 幂等键（复用 newIdempotencyKey()）：
   * 重放时作为 `Idempotency-Key` 头发给后端，保证「同一条操作重放多次 = 只写一次」，
   * 避免弱网下排队 → 重放 → 又重放造成的重复数据。
   */
  idempotencyKey: string;
  /** 入队时间（毫秒时间戳），重放按它升序（先来先同步） */
  createdAt: number;
  /** 已尝试重放次数 */
  attempts: number;
  /** 最近一次失败原因（给 UI 看，不暴露堆栈） */
  lastError?: string;
  /** 人类可读描述，例如「饮水 +200ml」 */
  label: string;
}

/** 一次重放的结果：成功与否 + HTTP 状态码（网络层失败时 status 为 null） */
export interface AttemptResult {
  success: boolean;
  /** 0 或 null 表示请求未拿到响应（断网 / 超时） */
  status: number | null;
}

/** 判定后的动作 */
export type OpDecision =
  /** 成功：出队 */
  | { action: 'drop'; op: OfflineOp; reason: string }
  /** 可重试失败：保留，attempts + 1 */
  | { action: 'keep'; op: OfflineOp; reason: string }
  /** 不可自动重试（重试耗尽 / 永久性错误）：保留但不再自动重放 */
  | { action: 'park'; op: OfflineOp; reason: string };

/* ----------------------------- 工厂 ----------------------------- */

/** 创建一条待同步操作（纯函数：时间与幂等键由调用方注入，便于测试） */
export function createOp(input: {
  kind: OfflineOpKind;
  body: unknown;
  idempotencyKey: string;
  now: number;
  label?: string;
  endpoint?: string;
}): OfflineOp {
  return {
    id: input.idempotencyKey,
    kind: input.kind,
    endpoint: input.endpoint ?? OFFLINE_KIND_ENDPOINTS[input.kind],
    method: 'POST',
    body: input.body,
    idempotencyKey: input.idempotencyKey,
    createdAt: input.now,
    attempts: 0,
    label: input.label ?? OFFLINE_KIND_LABELS[input.kind],
  };
}

/** 从任意请求体里猜一个简短描述（用于列表展示，不追求精确） */
export function describeBody(kind: OfflineOpKind, body: unknown): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (kind === 'water') {
      const ml = typeof record.ml === 'number' ? record.ml : 200;
      return `饮水 +${ml}ml`;
    }
    if (kind === 'meal') {
      const mealType = typeof record.mealType === 'string' ? record.mealType : '一餐';
      return `饮食 · ${mealType}`;
    }
    if (kind === 'workout') {
      const sport = typeof record.sportType === 'string' ? record.sportType : '运动';
      return `运动 · ${sport}`;
    }
  }
  return OFFLINE_KIND_LABELS[kind];
}

/* ----------------------------- 排序 / 去重 ----------------------------- */

/** 升序（入队先后）；时间相同用 id 兜底，保证顺序稳定可测 */
export function sortOps(ops: readonly OfflineOp[]): OfflineOp[] {
  return [...ops].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * 按幂等键去重：同一 key 只保留最早入队的一条。
 * 正常不会有重复；这是对「同一条操作被重复入队」的兜底，避免重放两次。
 */
export function dedupeOps(ops: readonly OfflineOp[]): OfflineOp[] {
  const seen = new Map<string, OfflineOp>();
  for (const op of sortOps(ops)) {
    if (!seen.has(op.idempotencyKey)) seen.set(op.idempotencyKey, op);
  }
  return [...seen.values()];
}

/** 统计各类型待同步条数（设置页展示用） */
export function countByKind(ops: readonly OfflineOp[]): Record<OfflineOpKind, number> {
  const counts: Record<OfflineOpKind, number> = { workout: 0, meal: 0, water: 0 };
  for (const op of ops) counts[op.kind] += 1;
  return counts;
}

/* ----------------------------- 重试判定 ----------------------------- */

/** 该状态码是否值得重试（限流 / 超时 / 服务端故障） */
export function isRetryableStatus(status: number): boolean {
  // 408 请求超时、425 Too Early、429 限流，以及 5xx
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** 取出还能继续重放的操作（未达上限），已按顺序排好并去重 */
export function retryableOps(ops: readonly OfflineOp[], maxAttempts: number = MAX_ATTEMPTS): OfflineOp[] {
  return dedupeOps(ops).filter((op) => op.attempts < maxAttempts);
}

/**
 * 取出本次 flush 要跑的批次。
 * - 按入队顺序（先来先同步）
 * - 跳过重试耗尽的操作（它们保留在队列里，等用户手动「立即同步」或删除）
 * - limit 用于限制单次并发/批量，避免一次性打爆弱网
 */
export function nextBatch(
  ops: readonly OfflineOp[],
  options: { maxAttempts?: number; limit?: number } = {},
): OfflineOp[] {
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const ready = retryableOps(ops, maxAttempts);
  if (!Number.isFinite(limit)) return ready;
  return ready.slice(0, Math.max(0, limit));
}

/**
 * 一次重放后决定这条操作的去向（核心状态机）。
 *
 * 规则（与 README 里的约定一致）：
 *  - 2xx            → drop（成功出队）
 *  - 断网/超时       → keep，attempts+1；达上限则 park
 *  - 408/425/429/5xx → keep（可重试），attempts+1；达上限则 park
 *  - 其它 4xx       → park（参数错误等永久失败：保留数据、停止自动重放，不静默丢弃）
 */
export function decideAfterAttempt(
  op: OfflineOp,
  result: AttemptResult,
  maxAttempts: number = MAX_ATTEMPTS,
): OpDecision {
  if (result.success) {
    return { action: 'drop', op, reason: '同步成功' };
  }

  const status = result.status;
  const networkFailure = status == null || status === 0;
  const retryable = networkFailure || isRetryableStatus(status);
  const next: OfflineOp = {
    ...op,
    attempts: op.attempts + 1,
    lastError: networkFailure ? '网络不可用' : `服务端返回 ${status}`,
  };

  if (!retryable) {
    return { action: 'park', op: next, reason: `不可重试（${status}），已暂存待手动处理` };
  }
  if (next.attempts >= maxAttempts) {
    return { action: 'park', op: next, reason: `重试 ${maxAttempts} 次仍未成功，已暂存` };
  }
  return { action: 'keep', op: next, reason: `第 ${next.attempts} 次失败，稍后重试` };
}
