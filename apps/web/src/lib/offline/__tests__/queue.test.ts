/**
 * 离线写队列 · 纯逻辑自测（`node --test apps/web/src/lib/offline/__tests__/queue.test.ts`）
 *
 * 只测 queue-core.ts 里的纯函数：排序 / 去重 / 重试上限 / 重放结果判定。
 * 不碰 IndexedDB 与 fetch（那部分在 queue.ts，需要真实浏览器）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_ATTEMPTS,
  countByKind,
  createOp,
  decideAfterAttempt,
  dedupeOps,
  describeBody,
  isRetryableStatus,
  nextBatch,
  sortOps,
  type OfflineOp,
  type OfflineOpKind,
} from '../queue-core.ts';

/** 构造一条测试用操作（createOp 一律从 attempts=0 起，这里按需覆盖） */
function makeOp(partial: {
  id: string;
  kind?: OfflineOpKind;
  createdAt?: number;
  attempts?: number;
}): OfflineOp {
  const op = createOp({
    kind: partial.kind ?? 'water',
    body: { ml: 200 },
    idempotencyKey: partial.id,
    now: partial.createdAt ?? 0,
    label: `op-${partial.id}`,
  });
  return { ...op, attempts: partial.attempts ?? 0 };
}

/* ----------------------------- 排序 ----------------------------- */

test('sortOps：按入队时间升序，先来先同步', () => {
  const ops = [
    makeOp({ id: 'c', createdAt: 300 }),
    makeOp({ id: 'a', createdAt: 100 }),
    makeOp({ id: 'b', createdAt: 200 }),
  ];
  assert.deepEqual(
    sortOps(ops).map((op) => op.id),
    ['a', 'b', 'c'],
  );
});

test('sortOps：时间相同用 id 兜底，顺序稳定', () => {
  const ops = [makeOp({ id: 'b', createdAt: 100 }), makeOp({ id: 'a', createdAt: 100 })];
  assert.deepEqual(
    sortOps(ops).map((op) => op.id),
    ['a', 'b'],
  );
  // 不修改原数组
  assert.deepEqual(
    ops.map((op) => op.id),
    ['b', 'a'],
  );
});

/* ----------------------------- 去重 ----------------------------- */

test('dedupeOps：同一幂等键只保留最早入队的一条', () => {
  const ops = [
    makeOp({ id: 'dup', createdAt: 200 }),
    makeOp({ id: 'other', createdAt: 150 }),
    makeOp({ id: 'dup', createdAt: 100 }),
  ];
  const deduped = dedupeOps(ops);
  assert.equal(deduped.length, 2);
  const dup = deduped.find((op) => op.idempotencyKey === 'dup');
  assert.ok(dup);
  assert.equal(dup.createdAt, 100); // 保留了更早的那条
});

test('dedupeOps：全部唯一时原样返回（按时间排序）', () => {
  const ops = [makeOp({ id: 'x', createdAt: 2 }), makeOp({ id: 'y', createdAt: 1 })];
  assert.deepEqual(
    dedupeOps(ops).map((op) => op.id),
    ['y', 'x'],
  );
});

/* ----------------------------- 批次与重试上限 ----------------------------- */

test('nextBatch：跳过已达重试上限的操作（保留但不自动重放）', () => {
  const ops = [
    makeOp({ id: 'ok', attempts: 0, createdAt: 1 }),
    makeOp({ id: 'exhausted', attempts: MAX_ATTEMPTS, createdAt: 2 }),
    makeOp({ id: 'one-left', attempts: MAX_ATTEMPTS - 1, createdAt: 3 }),
  ];
  assert.deepEqual(
    nextBatch(ops).map((op) => op.id),
    ['ok', 'one-left'],
  );
});

test('nextBatch：limit 限制单次批量，且按顺序截取', () => {
  const ops = [
    makeOp({ id: 'a', createdAt: 1 }),
    makeOp({ id: 'b', createdAt: 2 }),
    makeOp({ id: 'c', createdAt: 3 }),
  ];
  assert.deepEqual(
    nextBatch(ops, { limit: 2 }).map((op) => op.id),
    ['a', 'b'],
  );
  assert.deepEqual(nextBatch(ops, { limit: 0 }), []);
});

test('nextBatch：去重后再截取（重复键不会占两个额度）', () => {
  const ops = [
    makeOp({ id: 'dup', createdAt: 1 }),
    makeOp({ id: 'dup', createdAt: 2 }),
    makeOp({ id: 'b', createdAt: 3 }),
  ];
  assert.deepEqual(
    nextBatch(ops, { limit: 2 }).map((op) => op.idempotencyKey),
    ['dup', 'b'],
  );
});

/* ----------------------------- 结果判定 ----------------------------- */

test('decideAfterAttempt：2xx 成功 → 出队', () => {
  const decision = decideAfterAttempt(makeOp({ id: 'a' }), { success: true, status: 201 });
  assert.equal(decision.action, 'drop');
});

test('decideAfterAttempt：断网（无响应）→ 保留并 +1', () => {
  const decision = decideAfterAttempt(makeOp({ id: 'a' }), { success: false, status: null });
  assert.equal(decision.action, 'keep');
  if (decision.action === 'keep') {
    assert.equal(decision.op.attempts, 1);
    assert.equal(decision.op.lastError, '网络不可用');
  }
});

test('decideAfterAttempt：5xx / 429 / 408 视为可重试', () => {
  for (const status of [500, 502, 503, 429, 408, 425]) {
    const decision = decideAfterAttempt(makeOp({ id: `s${status}` }), { success: false, status });
    assert.equal(decision.action, 'keep', `status ${status} 应可重试`);
  }
});

test('decideAfterAttempt：重试达到上限 → 暂存（park）', () => {
  const decision = decideAfterAttempt(
    makeOp({ id: 'a', attempts: MAX_ATTEMPTS - 1 }),
    { success: false, status: 503 },
  );
  assert.equal(decision.action, 'park');
  if (decision.action === 'park') {
    assert.equal(decision.op.attempts, MAX_ATTEMPTS);
  }
});

test('decideAfterAttempt：永久性 4xx → 暂存，不静默丢弃数据', () => {
  for (const status of [400, 403, 404, 409, 422]) {
    const decision = decideAfterAttempt(makeOp({ id: `p${status}` }), { success: false, status });
    assert.equal(decision.action, 'park', `status ${status} 应暂存`);
  }
});

test('isRetryableStatus：边界值', () => {
  assert.equal(isRetryableStatus(200), false);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(408), true);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(499), false);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(599), true);
});

/* ----------------------------- 工厂与统计 ----------------------------- */

test('createOp：默认端点、重试次数为 0、幂等键即主键', () => {
  const op = createOp({ kind: 'meal', body: { mealType: 'lunch' }, idempotencyKey: 'k1', now: 42 });
  assert.equal(op.id, 'k1');
  assert.equal(op.endpoint, '/api/meal-logs');
  assert.equal(op.method, 'POST');
  assert.equal(op.attempts, 0);
  assert.equal(op.createdAt, 42);
});

test('describeBody：生成可读描述', () => {
  assert.equal(describeBody('water', { ml: 300 }), '饮水 +300ml');
  assert.equal(describeBody('water', {}), '饮水 +200ml');
  assert.equal(describeBody('meal', { mealType: 'lunch' }), '饮食 · lunch');
  assert.equal(describeBody('workout', { sportType: 'running' }), '运动 · running');
});

test('countByKind：分类统计', () => {
  const ops = [
    makeOp({ id: 'w1', kind: 'water' }),
    makeOp({ id: 'w2', kind: 'water' }),
    makeOp({ id: 'm1', kind: 'meal' }),
    makeOp({ id: 't1', kind: 'workout' }),
  ];
  assert.deepEqual(countByKind(ops), { workout: 1, meal: 1, water: 2 });
});
