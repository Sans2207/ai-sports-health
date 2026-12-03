/**
 * 离线写队列 —— IndexedDB 落地层（规格 §3.8：断网可记录，联网自动同步）
 *
 * 职责：
 *  - `enqueue`  断网时把写操作（运动/饮食/饮水）存进 IndexedDB
 *  - `flush`    联网后按入队顺序重放，成功后出队；带**并发保护**（两次 flush 不会同时跑）
 *  - `pendingCount / list` 给 UI 展示待同步条数
 *  - `subscribe` 队列变化订阅（待同步徽标据此刷新）
 *
 * 幂等：每条操作带 `idempotencyKey`，重放时作为 `Idempotency-Key` 头发给后端
 *       （后端已支持该头，规格 §8.7），因此「重放多次」不会产生重复数据。
 *
 * 纯逻辑（排序/去重/重试上限/结果判定）在 ./queue-core.ts，本文件只管持久化与网络。
 * 两者都只在浏览器调用；SSR 环境下所有函数安全降级为空操作。
 */

import { newIdempotencyKey } from '@/lib/utils';
import {
  MAX_ATTEMPTS,
  createOp,
  decideAfterAttempt,
  describeBody,
  nextBatch,
  sortOps,
  type AttemptResult,
  type OfflineOp,
  type OfflineOpKind,
} from './queue-core.ts';

export type { OfflineOp, OfflineOpKind } from './queue-core.ts';
export { OFFLINE_KIND_LABELS, countByKind, MAX_ATTEMPTS } from './queue-core.ts';

const DB_NAME = 'ash-offline';
const DB_VERSION = 1;
const STORE = 'operations';
/** 单次 flush 最多重放多少条，避免弱网下一次打太多请求 */
const FLUSH_BATCH_LIMIT = 20;
/** 单条请求超时（毫秒）：弱网下不无限等 */
const REQUEST_TIMEOUT_MS = 30_000;

/* ----------------------------- 环境判定 ----------------------------- */

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

/** 当前是否在线（SSR / 无 navigator 时视为在线，不阻塞渲染） */
export function isOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

/* ----------------------------- IndexedDB ----------------------------- */

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error('当前环境不支持 IndexedDB'));
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          // 主键 = idempotencyKey，天然去重
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          // createdAt 索引：顺序重放时可按时间取
          store.createIndex('createdAt', 'createdAt');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打开离线库失败'));
    });
  }
  return dbPromise;
}

/** 读全量（小数据量，直接 getAll；不做分页） */
async function readAll(): Promise<OfflineOp[]> {
  const db = await openDb();
  return new Promise<OfflineOp[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => resolve((request.result as OfflineOp[] | undefined) ?? []);
    request.onerror = () => reject(request.error ?? new Error('读取离线队列失败'));
  });
}

async function putOp(op: OfflineOp): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(op);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('写入离线队列失败'));
  });
}

async function deleteOp(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('删除离线操作失败'));
  });
}

/* ----------------------------- 订阅 ----------------------------- */

export interface OfflineQueueSnapshot {
  ops: OfflineOp[];
  count: number;
}

type Listener = (snapshot: OfflineQueueSnapshot) => void;
const listeners = new Set<Listener>();

/** 读取当前快照（读取失败时返回空队列，不打断 UI） */
export async function snapshot(): Promise<OfflineQueueSnapshot> {
  try {
    const ops = sortOps(await readAll());
    return { ops, count: ops.length };
  } catch {
    return { ops: [], count: 0 };
  }
}

/** 订阅队列变化；返回取消订阅函数。订阅瞬间会立刻回调一次当前快照。 */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  void snapshot().then((value) => listener(value));
  return () => {
    listeners.delete(listener);
  };
}

async function emit(): Promise<void> {
  if (listeners.size === 0) return;
  const value = await snapshot();
  for (const listener of listeners) listener(value);
}

/* ----------------------------- 入队 ----------------------------- */

export interface EnqueueInput {
  kind: OfflineOpKind;
  body: unknown;
  /** 人类可读描述；不传则根据 body 自动生成 */
  label?: string;
  /** 覆盖默认端点（一般不用） */
  endpoint?: string;
}

/**
 * 入队一条写操作。
 * 幂等键在这里生成一次并落库，之后无论重放多少次都用同一个键。
 */
export async function enqueue(input: EnqueueInput): Promise<OfflineOp> {
  const op = createOp({
    kind: input.kind,
    body: input.body,
    idempotencyKey: newIdempotencyKey(),
    now: Date.now(),
    label: input.label ?? describeBody(input.kind, input.body),
    ...(input.endpoint ? { endpoint: input.endpoint } : {}),
  });
  await putOp(op);
  await emit();
  return op;
}

/* ----------------------------- 重放 ----------------------------- */

export interface FlushResult {
  /** 本次实际尝试重放的条数 */
  attempted: number;
  /** 成功出队条数 */
  succeeded: number;
  /** 失败但仍会重试的条数 */
  failed: number;
  /** 失败且达到上限 / 永久失败被暂存的条数 */
  parked: number;
  /** 因重试耗尽被跳过的条数 */
  skipped: number;
  /** 是否因为离线而完全没跑 */
  offline: boolean;
}

const EMPTY_RESULT: FlushResult = {
  attempted: 0,
  succeeded: 0,
  failed: 0,
  parked: 0,
  skipped: 0,
  offline: false,
};

/** 并发保护：同一时刻只允许一个 flush 在跑，重复调用复用同一个 Promise */
let flushInFlight: Promise<FlushResult> | null = null;

/**
 * 重放队列。离线时直接返回（offline=true），不产生任何请求。
 * 中途断网会立即停止本轮（剩下的下次再同步）。
 */
export function flush(): Promise<FlushResult> {
  if (flushInFlight) return flushInFlight;
  flushInFlight = runFlush().finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

async function runFlush(): Promise<FlushResult> {
  if (!isOnline()) return { ...EMPTY_RESULT, offline: true };

  let all: OfflineOp[];
  try {
    all = await readAll();
  } catch {
    return { ...EMPTY_RESULT };
  }

  const batch = nextBatch(all, { maxAttempts: MAX_ATTEMPTS, limit: FLUSH_BATCH_LIMIT });
  const result: FlushResult = {
    attempted: 0,
    succeeded: 0,
    failed: 0,
    parked: 0,
    skipped: Math.max(0, all.length - batch.length),
    offline: false,
  };

  for (const op of batch) {
    // 每条都重新确认在线状态：弱网下可能中途掉线
    if (!isOnline()) {
      result.offline = true;
      break;
    }

    const outcome = await sendOp(op);
    result.attempted += 1;

    const decision = decideAfterAttempt(op, outcome, MAX_ATTEMPTS);
    if (decision.action === 'drop') {
      await deleteOp(op.id);
      result.succeeded += 1;
    } else {
      await putOp(decision.op);
      if (decision.action === 'park') result.parked += 1;
      else result.failed += 1;
    }
  }

  await emit();
  return result;
}

/** 发一条重放请求（带 Idempotency-Key；任何异常都归为网络失败，不抛出） */
async function sendOp(op: OfflineOp): Promise<AttemptResult> {
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      : null;

  try {
    const response = await fetch(op.endpoint, {
      method: op.method,
      headers: {
        'content-type': 'application/json',
        // 后端据此去重，规格 §8.7
        'Idempotency-Key': op.idempotencyKey,
      },
      body: JSON.stringify(op.body),
      signal: timeoutSignal,
    });
    return { success: response.ok, status: response.status };
  } catch {
    return { success: false, status: null };
  }
}

/* ----------------------------- 维护 ----------------------------- */

/** 待同步条数（UI 徽标用） */
export async function pendingCount(): Promise<number> {
  return (await snapshot()).count;
}

/** 手动删除一条（用户放弃某条离线记录） */
export async function removeById(id: string): Promise<void> {
  try {
    await deleteOp(id);
  } finally {
    await emit();
  }
}

/**
 * 重置所有「暂存」（重试耗尽/永久失败）操作的计数，让它们重新参与自动重放。
 * 对应设置页的「立即同步」按钮：用户确认网络/账号没问题后强制再试一次。
 */
export async function retryParked(): Promise<number> {
  let ops: OfflineOp[];
  try {
    ops = await readAll();
  } catch {
    return 0;
  }
  const parked = ops.filter((op) => op.attempts >= MAX_ATTEMPTS);
  for (const op of parked) {
    await putOp({ ...op, attempts: 0, lastError: undefined });
  }
  await emit();
  return parked.length;
}

/** 清空整个队列（危险操作；设置页里不放，留给调试） */
export async function clearAll(): Promise<void> {
  const ops = await snapshot();
  for (const op of ops.ops) await deleteOp(op.id);
  await emit();
}
