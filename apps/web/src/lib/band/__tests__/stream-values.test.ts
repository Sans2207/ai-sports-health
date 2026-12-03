/**
 * 验证 `/api/health/stream` 的样本形状兼容性
 *
 * ## 为什么要单独验
 * 这条路由现在有两种调用方，形状不同：
 *   1. 设备桥（services/device-bridge）：`{ value: 66, ts: 1729... }`
 *   2. 手环直连（band-direct）：`{ value: { bpm: 66 }, ts: '2026-...Z' }`
 *
 * 而 `toValue()` 要把它们归一到同一个 JSONB 形状。如果归一错了，
 * 数据会**静默写坏**（比如写成 `{ v: { bpm: 66 } }`，之后所有
 * `value->>'bpm'` 都取到 null，日报里显示 0）。
 *
 * 这里不连数据库，只把 `toValue` 的逻辑用等价实现跑一遍，
 * 断言"输入 → 输出"的映射关系。真正的 SQL 语义由
 * `packages/db/test/rollup-keys.test.ts` 用 node:sqlite 验证。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

/**
 * 与 `route.ts` 里 `toValue()` 等价的实现。
 *
 * 保持逐行对应，改动路由时必须同步改这里 —— 这是刻意的取舍：
 * 路由文件依赖 Next/Prisma，没法直接在 node:test 里 import。
 */
const TEXT_METRICS = ['sleep_stage'];

function toValue(s: { metric: string; value?: number | Record<string, unknown>; valueText?: string }): Record<string, unknown> {
  const v = s.value;
  if (typeof v === 'number') {
    return TEXT_METRICS.includes(s.metric) ? { stage: s.valueText ?? String(v) } : { v };
  }
  if (v && typeof v === 'object') {
    return v;
  }
  return { stage: s.valueText ?? '' };
}

/* ------------------------------------------------------------------ */
/* 老通道（设备桥）：数字 → { v: N }                                    */
/* ------------------------------------------------------------------ */

test('设备桥形状：数值 → { v: N }（既有约定，reader 优先读 v）', () => {
  assert.deepEqual(toValue({ metric: 'heart_rate', value: 66 }), { v: 66 });
  assert.deepEqual(toValue({ metric: 'steps', value: 120 }), { v: 120 });
  assert.deepEqual(toValue({ metric: 'spo2', value: 97 }), { v: 97 });
});

test('设备桥形状：value 为 0 时也要保留（不能被 falsy 判断漏掉）', () => {
  // 0 步也是有效数据点，写成 { v: 0 } 而不是丢掉
  assert.deepEqual(toValue({ metric: 'steps', value: 0 }), { v: 0 });
});

/* ------------------------------------------------------------------ */
/* 直连通道：具名对象原样保留                                           */
/* ------------------------------------------------------------------ */

test('直连形状：{ bpm } 原样入库（不能包成 { v: {...} }）', () => {
  const out = toValue({ metric: 'heart_rate', value: { bpm: 72 } });
  assert.deepEqual(out, { bpm: 72 });
  // ★ 关键断言：不能出现 v 包裹
  // 用 `in` 而不是 `out.v`：toValue 的返回类型是 Record，但断言意图是"有没有这个键"
  assert.ok(!('v' in out), "不能包成 { v: ... }，否则 value->>'bpm' 取不到");
});

test('直连形状：{ count } 原样入库', () => {
  assert.deepEqual(toValue({ metric: 'steps', value: { count: 15 } }), { count: 15 });
});

test('直连形状：{ stage } 原样入库', () => {
  assert.deepEqual(toValue({ metric: 'sleep_stage', value: { stage: 'deep' } }), { stage: 'deep' });
});

/* ------------------------------------------------------------------ */
/* 兼容形状                                                            */
/* ------------------------------------------------------------------ */

test('兼容：sleep_stage 用 valueText 传也能入库', () => {
  assert.deepEqual(toValue({ metric: 'sleep_stage', valueText: 'rem' }), { stage: 'rem' });
});

test('兼容：sleep_stage 用数字 + valueText', () => {
  assert.deepEqual(toValue({ metric: 'sleep_stage', value: 3, valueText: 'awake' }), {
    stage: 'awake',
  });
});

test('兼容：sleep_stage 只有数字时转成字符串（不丢数据）', () => {
  assert.deepEqual(toValue({ metric: 'sleep_stage', value: 2 }), { stage: '2' });
});

/* ------------------------------------------------------------------ */
/* 时间归一                                                            */
/* ------------------------------------------------------------------ */

test('时间：epoch 毫秒与 ISO 字符串都能解析成同一时刻', () => {
  const epoch = 1792570140000;
  const iso = new Date(epoch).toISOString();

  const toDate = (ts: number | string): Date => (typeof ts === 'number' ? new Date(ts) : new Date(ts));

  assert.equal(toDate(epoch).getTime(), epoch);
  assert.equal(toDate(iso).getTime(), epoch);
});

test('时间：非法字符串会产生 Invalid Date（调用方应拦住）', () => {
  const d = new Date('not-a-date');
  assert.ok(Number.isNaN(d.getTime()), '非法时间是 Invalid Date，路由的 zod 校验应先拦下');
});
