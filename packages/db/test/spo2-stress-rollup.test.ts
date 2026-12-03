/**
 * 血氧 / 压力 的日报兜底口径测试
 *
 * ## 为什么需要
 * `004_functions.sql` 原来 spo2/stress **只从 `daily.spo2` / `daily.stress` 聚合行读**。
 * 而直连链路和手环导入写的是**逐条 `metric='spo2'` / `metric='stress'`**，
 * 它们永远不会有 `daily.*` 行 —— 于是：
 * ```
 *   明细页：血氧 97%      ← 看得到
 *   日报  ：spo2 = NULL  ← 恒为空
 * ```
 * 这种不一致不会报错，只会让"今天血氧多少"永远显示"没有数据"。
 *
 * 本文件把三件事钉住：
 *   1. SQL 文件里确实有这两条兜底
 *   2. 用 AVG 而不是 MIN/MAX（口径正确）
 *   3. 有合理区间过滤（血氧 50~100、压力 1~100）
 *
 * 真正的执行验证在 `scripts/_verify-spo2-stress.cjs`（连真库跑物化）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SQL = readFileSync(join(HERE, '..', 'sql', '004_functions.sql'), 'utf8');

/* ------------------------------------------------------------------ */
/* 兜底存在性                                                          */
/* ------------------------------------------------------------------ */

test('血氧兜底：从逐条 metric=\'spo2\' 聚合，不只看 daily.spo2', () => {
  assert.match(SQL, /metric\s*=\s*'spo2'/, "必须有 metric = 'spo2' 的兜底查询");
});

test('压力兜底：从逐条 metric=\'stress\' 聚合，不只看 daily.stress', () => {
  assert.match(SQL, /metric\s*=\s*'stress'/, "必须有 metric = 'stress' 的兜底查询");
});

/* ------------------------------------------------------------------ */
/* 口径：AVG 而不是 MIN/MAX                                            */
/* ------------------------------------------------------------------ */

test('血氧用 AVG：单次测量失误不该拉垮整天', () => {
  // 从 spo2 兜底块里找聚合函数
  const m = SQL.match(/metric\s*=\s*'spo2'[\s\S]{0,900}?;/);
  assert.ok(m, "应能找到 spo2 兜底语句");
  const block = m[0];

  assert.match(block, /AVG\s*\(/i, '血氧兜底必须用 AVG');
  // MIN 会被一次"没贴紧→80%"拉低整天的数字
  assert.doesNotMatch(
    block,
    /SELECT\s+MIN\s*\(/i,
    '血氧不该用 MIN（一次测量失误就会污染整天）',
  );
});

test('压力用 AVG：取 MAX 会把"紧张一会儿"算成"整天高压"', () => {
  const m = SQL.match(/metric\s*=\s*'stress'[\s\S]{0,900}?;/);
  assert.ok(m, "应能找到 stress 兜底语句");
  const block = m[0];

  assert.match(block, /AVG\s*\(/i, '压力兜底必须用 AVG');
  assert.doesNotMatch(
    block,
    /SELECT\s+MAX\s*\(/i,
    '压力不该用 MAX（会把瞬时高压当成全天水平）',
  );
});

/* ------------------------------------------------------------------ */
/* 区间过滤                                                            */
/* ------------------------------------------------------------------ */

test('血氧区间 50~100：排除测量失败（没贴紧会报 30 这种）', () => {
  const m = SQL.match(/metric\s*=\s*'spo2'[\s\S]{0,900}?;/);
  assert.ok(m);
  assert.match(m[0], /BETWEEN\s+50\s+AND\s+100/i, '血氧必须有 50~100 区间过滤');
});

test('压力区间 1~100：排除 0 与越界值', () => {
  const m = SQL.match(/metric\s*=\s*'stress'[\s\S]{0,900}?;/);
  assert.ok(m);
  assert.match(m[0], /BETWEEN\s+1\s+AND\s+100/i, '压力必须有 1~100 区间过滤');
});

/* ------------------------------------------------------------------ */
/* 键名兼容                                                            */
/* ------------------------------------------------------------------ */

test('血氧/压力的键名要同时认具名键与 v（覆盖两条写入链路）', () => {
  for (const key of ['spo2', 'stress']) {
    const m = SQL.match(new RegExp(`metric\\s*=\\s*'${key}'[\\s\\S]{0,900}?;`));
    assert.ok(m, `找不到 ${key} 兜底`);
    const block = m[0];
    assert.match(block, new RegExp(`value->>'${key}'`), `${key} 要认 value->>'${key}'`);
    assert.match(block, /value->>'v'/, `${key} 要认 value->>'v'（实时通道）`);
  }
});

/* ------------------------------------------------------------------ */
/* 防止"只改文件不改库"的假修复                                          */
/* ------------------------------------------------------------------ */

test('兜底必须在函数体内（不是写在注释里）', () => {
  // 去掉注释后再检查，防止"注释里写了、代码里没写"的假通过
  const stripped = SQL.replace(/--[^\n]*/g, '');
  assert.match(stripped, /metric\s*=\s*'spo2'/, 'spo2 兜底必须在真实代码里');
  assert.match(stripped, /metric\s*=\s*'stress'/, 'stress 兜底必须在真实代码里');
});

test('两个兜底都用 IF ... IS NULL 包裹（有 daily 行时不覆盖）', () => {
  const spo2 = SQL.match(/IF\s+v_spo2\s+IS\s+NULL\s+THEN[\s\S]{0,900}?END\s+IF;/i);
  assert.ok(spo2, 'spo2 兜底必须用 IF v_spo2 IS NULL THEN ... END IF');

  const stress = SQL.match(/IF\s+v_stress\s+IS\s+NULL\s+THEN[\s\S]{0,900}?END\s+IF;/i);
  assert.ok(stress, 'stress 兜底必须用 IF v_stress IS NULL THEN ... END IF');
});
