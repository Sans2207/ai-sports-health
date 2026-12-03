/**
 * 限流器 · 纯逻辑自测
 *
 * 只测 `rate-limit.ts`：滑动窗口语义 / retryAfterMs 精度 / 清理与内存上限 / 键构造。
 * 不碰网络、不读 env，`now` 全部显式注入 → 结果完全确定。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RATE_LIMITS,
  RateLimiter,
  clientIp,
  rateLimitKey,
  type RateLimitRule,
} from '../rate-limit.ts';

const RULE: RateLimitRule = { limit: 3, windowMs: 1000 };

/* ----------------------------- 基本放行 ----------------------------- */

test('前 N 次放行，第 N+1 次拒绝', () => {
  const rl = new RateLimiter();
  const key = 'route|u:1';

  for (let i = 0; i < 3; i += 1) {
    const r = rl.consume(key, RULE, 1000 + i);
    assert.equal(r.ok, true, `第 ${i + 1} 次应放行`);
    assert.equal(r.remaining, 2 - i, `第 ${i + 1} 次的 remaining 应为 ${2 - i}`);
  }

  const blocked = rl.consume(key, RULE, 1004);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.limit, 3);
  assert.equal(blocked.windowMs, 1000);
});

test('remaining 随消耗递减，不会变成负数', () => {
  const rl = new RateLimiter();
  const key = 'k';
  const seen: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    seen.push(rl.consume(key, RULE, 0).remaining);
  }
  assert.deepEqual(seen, [2, 1, 0, 0, 0, 0]);
});

/* --------------------------- 滑动窗口 --------------------------- */

test('窗口滑过后额度恢复（不是固定窗口的"整段清零"）', () => {
  const rl = new RateLimiter();
  const key = 'k';

  // t=0/100/200 用满 3 次
  rl.consume(key, RULE, 0);
  rl.consume(key, RULE, 100);
  rl.consume(key, RULE, 200);
  assert.equal(rl.consume(key, RULE, 300).ok, false, 't=300 时窗口内已有 3 次');

  // t=1001：t=0 的那次已滑出（0 <= 1001-1000），只剩 100/200 两次 → 放行
  const r = rl.consume(key, RULE, 1001);
  assert.equal(r.ok, true, '最早那次滑出后应恢复 1 个额度');
  assert.equal(r.remaining, 0, '用掉刚恢复的那 1 个后归零');
});

test('retryAfterMs 精确指向"最早一次命中滑出窗口"的时刻', () => {
  const rl = new RateLimiter();
  const key = 'k';

  rl.consume(key, RULE, 1000); // 这次将最早滑出：1000 + 1000 = 2000
  rl.consume(key, RULE, 1100);
  rl.consume(key, RULE, 1200);

  const blocked = rl.consume(key, RULE, 1500);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.retryAfterMs, 500, '2000 - 1500 = 500');

  // 再晚一点问，等待时间应该变短
  const later = rl.consume(key, RULE, 1800);
  assert.equal(later.retryAfterMs, 200, '2000 - 1800 = 200');
});

test('窗口边界：恰好等于 windowStart 的命中算已过期（半开区间）', () => {
  const rl = new RateLimiter();
  const rule: RateLimitRule = { limit: 1, windowMs: 1000 };
  rl.consume('k', rule, 500);
  // windowStart = 1500 - 1000 = 500，命中恰好落在 500 → 视为滑出，放行
  const r = rl.consume('k', rule, 1500);
  assert.equal(r.ok, true, '边界上的旧命中应算过期，不能把用户永久锁死');
});

test('被拒时 retryAfterMs 恒为正（不会返回 0 让客户端忙等）', () => {
  const rl = new RateLimiter();
  const rule: RateLimitRule = { limit: 1, windowMs: 1000 };
  rl.consume('k', rule, 500);
  // 1499 时窗口内仍有 500 这一条 → 拒绝，remaining 应为 499ms
  const blocked = rl.consume('k', rule, 1499);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.retryAfterMs, 1);
  assert.ok(blocked.retryAfterMs >= 1);
});

/* ----------------------------- 分桶 ----------------------------- */

test('不同键互不影响（路由隔离 + 用户隔离）', () => {
  const rl = new RateLimiter();
  const a = rateLimitKey('/api/ai/chat', 'u:1');
  const b = rateLimitKey('/api/ai/chat', 'u:2');
  const c = rateLimitKey('/api/export', 'u:1');

  rl.consume(a, RULE, 0);
  rl.consume(a, RULE, 0);
  rl.consume(a, RULE, 0);
  assert.equal(rl.consume(a, RULE, 0).ok, false, 'a 已满');

  assert.equal(rl.consume(b, RULE, 0).ok, true, 'b 不受 a 影响');
  assert.equal(rl.consume(c, RULE, 0).ok, true, 'c 不受 a 影响');
});

test('rateLimitKey：分隔符会被规范化，避免拼接越界', () => {
  // 若不替换 '|'，('a|b','c') 与 ('a','b|c') 会得到同一个键
  const k1 = rateLimitKey('a|b', 'c');
  const k2 = rateLimitKey('a', 'b|c');
  assert.notEqual(k1, k2, '带 | 的输入不能撞成同一个桶');
  assert.equal(k1, 'a/b|c');
  assert.equal(k2, 'a|b/c');
});

/* ----------------------------- peek ----------------------------- */

test('peek 不扣额度', () => {
  const rl = new RateLimiter();
  const key = 'k';
  assert.equal(rl.peek(key, RULE, 0).remaining, 3);
  assert.equal(rl.peek(key, RULE, 0).remaining, 3, '连续 peek 不应递减');
  rl.consume(key, RULE, 0);
  assert.equal(rl.peek(key, RULE, 0).remaining, 2);
  assert.equal(rl.peek(key, RULE, 0).remaining, 2);
});

/* --------------------------- 清理 / 内存 --------------------------- */

test('过期桶会被清理（防内存泄漏）', () => {
  const rl = new RateLimiter({ sweepEvery: 1 }); // 每次 consume 都清理，便于断言
  const longRule: RateLimitRule = { limit: 10, windowMs: 1000 };

  rl.consume('old', longRule, 0);
  rl.consume('old2', longRule, 0);
  assert.equal(rl.stats().buckets, 2);

  // t=5000：远超 windowMs*2，触发清理
  rl.consume('fresh', longRule, 5000);
  const stats = rl.stats();
  assert.equal(stats.buckets, 1, '只应剩下 fresh');
  assert.ok(stats.swept >= 2, `应清理掉 2 个旧桶，实际 swept=${stats.swept}`);
});

test('未过期的桶不会被误删', () => {
  const rl = new RateLimiter({ sweepEvery: 1 });
  const rule: RateLimitRule = { limit: 2, windowMs: 10_000 };

  rl.consume('keep', rule, 0);
  rl.consume('other', rule, 0);
  // touchedAt=0，cutoff = 5000 - 20000 < 0 → 都不该删
  rl.consume('x', rule, 5000);
  assert.equal(rl.stats().buckets, 3);
});

test('桶数量有硬上限，被灌满时不 OOM（默认放行）', () => {
  const rl = new RateLimiter({ maxBuckets: 3 });
  const rule: RateLimitRule = { limit: 1, windowMs: 1000 };

  for (let i = 0; i < 3; i += 1) rl.consume(`k${i}`, rule, 0);
  assert.equal(rl.stats().buckets, 3);

  const overflow = rl.consume('k-overflow', rule, 0);
  assert.equal(overflow.ok, true, '默认 overflowPolicy=allow：宁可放行也不 OOM');
  assert.equal(rl.stats().buckets, 3, '不能新开桶');
  assert.equal(rl.stats().overflowed, 1);
});

test('overflowPolicy=deny 时桶满拒绝（安全优先场景）', () => {
  const rl = new RateLimiter({ maxBuckets: 1, overflowPolicy: 'deny' });
  const rule: RateLimitRule = { limit: 5, windowMs: 1000 };
  rl.consume('k0', rule, 0);
  const r = rl.consume('k1', rule, 0);
  assert.equal(r.ok, false);
  assert.equal(r.remaining, 0);
});

/* --------------------------- reset / clear --------------------------- */

test('reset 只清一个键；clear 清全部', () => {
  const rl = new RateLimiter();
  const rule: RateLimitRule = { limit: 1, windowMs: 10_000 };
  rl.consume('a', rule, 0);
  rl.consume('b', rule, 0);

  rl.reset('a');
  assert.equal(rl.consume('a', rule, 0).ok, true, 'reset 后 a 应可再打');
  assert.equal(rl.consume('b', rule, 0).ok, false, 'b 不该被 reset 影响');

  rl.clear();
  assert.equal(rl.stats().buckets, 0);
});

/* ----------------------------- clientIp ----------------------------- */

function makeRequest(headers: Record<string, string>): Request {
  return new Request('https://example.com/api/x', { method: 'POST', headers });
}

test('clientIp：优先 x-forwarded-for 的第一跳', () => {
  assert.equal(clientIp(makeRequest({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })), '1.2.3.4');
  assert.equal(clientIp(makeRequest({ 'x-forwarded-for': '  5.6.7.8  ' })), '5.6.7.8');
});

test('clientIp：回退 x-real-ip，再回退 unknown', () => {
  assert.equal(clientIp(makeRequest({ 'x-real-ip': '9.9.9.9' })), '9.9.9.9');
  assert.equal(clientIp(makeRequest({})), 'unknown');
});

/* --------------------------- 预置规则 --------------------------- */

test('RATE_LIMITS：规则数值合理且窗口都为正', () => {
  for (const [name, rule] of Object.entries(RATE_LIMITS)) {
    assert.ok(rule.limit > 0, `${name}.limit 应为正`);
    assert.ok(rule.windowMs > 0, `${name}.windowMs 应为正`);
  }
  // AI 对话是最贵的接口，必须比普通写接口更严
  assert.ok(RATE_LIMITS.aiChat.limit < RATE_LIMITS.write.limit, 'AI 对话额度应低于普通写');
  // 全量导出是最重的读，额度最低
  assert.equal(
    Math.min(...Object.values(RATE_LIMITS).map((r) => r.limit)),
    RATE_LIMITS.export.limit,
    '导出应是额度最低的规则',
  );
});
