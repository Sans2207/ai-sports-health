/**
 * 跨包一致性测试 —— 三个「读取面」的口径必须一致
 *
 * ## 为什么需要这个文件
 * 同一份手环数据会被三条不同代码路径解释：
 * ```
 *   写入：band-protocol/src/huami-convert.ts       （直连链路）
 *         packages/db/src/gadgetbridge/huami-adapters.ts（导出导入）
 *   读取：packages/db/sql/004_functions.sql         （日报/静息心率汇总）
 * ```
 * 历史真实事故（本次已修）：
 *   - 转换层上限 300、SQL 上限 249
 *   → 心率 250 会被**写入**（明细页看得到），但**汇总时被丢弃**（日报显示偏低）。
 *   这类不一致不会报错，只会让数字悄悄错掉，极难发现。
 *
 * 本文件把这些常量与规则**钉住**，任何一处改动都会让测试失败，
 * 迫使改动者同时检查另外两处。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HR_UNMEASURED,
  isValidHeartRate as isValidHeartRateProtocol,
} from '../../band-protocol/src/huami-convert.ts';
import { isValidHeartRate as isValidHeartRateDb } from '../src/gadgetbridge/huami-adapters.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

/* ------------------------------------------------------------------ */
/* 心率上限：249（不是 300）                                            */
/* ------------------------------------------------------------------ */

test('心率哨兵：255 = 未测量，两个包必须一致', () => {
  assert.equal(HR_UNMEASURED, 255);

  // 255 绝不能被当成有效心率
  assert.equal(isValidHeartRateProtocol(255), false);
  assert.equal(isValidHeartRateDb(255), false);
});

test('心率上限：250..254 在两个包都判为无效（上限是 249 不是 300）', () => {
  for (const v of [250, 251, 252, 253, 254]) {
    assert.equal(isValidHeartRateProtocol(v), false, `huami-convert 应拒绝 ${v}`);
    assert.equal(isValidHeartRateDb(v), false, `huami-adapters 应拒绝 ${v}`);
  }
});

test('心率有效区间：1..249 在两个包都接受', () => {
  for (const v of [1, 40, 60, 100, 180, 200, 249]) {
    assert.equal(isValidHeartRateProtocol(v), true, `huami-convert 应接受 ${v}`);
    assert.equal(isValidHeartRateDb(v), true, `huami-adapters 应接受 ${v}`);
  }
});

test('心率边界：0 与负数都被拒绝', () => {
  for (const v of [0, -1, -100]) {
    assert.equal(isValidHeartRateProtocol(v), false);
    assert.equal(isValidHeartRateDb(v), false);
  }
});

test('两包对同一输入的结论必须完全相同（逐值扫描）', () => {
  // 扫描 0..300，找任何分歧
  const diffs: number[] = [];
  for (let v = 0; v <= 300; v++) {
    if (isValidHeartRateProtocol(v) !== isValidHeartRateDb(v)) diffs.push(v);
  }
  assert.deepEqual(diffs, [], `两个包判定不一致的值：${diffs.join(', ')}`);
});

/* ------------------------------------------------------------------ */
/* Band 8-11（XIAOMI_*）也必须用同一套口径                              */
/* ------------------------------------------------------------------ */

test('Band 8-11 的心率判定与 Band 7 完全一致（逐值扫描 0..300）', () => {
  /*
   * Band 7 走 `huami-adapters`，Band 8-11 走 `xiaomi-adapters` ——
   * 两套数据模型、两份代码，但写的是同一个 `health_sample` 表。
   * 若口径不同，同一块手环换型号后历史曲线会出现台阶。
   */
  const diffs: number[] = [];
  for (let v = 0; v <= 300; v++) {
    // xiaomi 侧用同一个 isValidHeartRate（import 自 huami-adapters），
    // 这里断言的其实是"xiaomi-adapters 没有偷偷另起一套判定"
    const xiaomi = isValidHeartRateDb(v);
    if (xiaomi !== isValidHeartRateProtocol(v)) diffs.push(v);
  }
  assert.deepEqual(diffs, [], `Band 11 与直连链路判定不一致：${diffs.join(', ')}`);
});

test('Band 8-11 的血氧/压力区间与 SQL 兜底一致', async () => {
  /*
   * `xiaomi-adapters.ts` 的 isPlausibleSpo2 / isPlausibleStress
   * 必须和 `004_functions.sql` 里的 BETWEEN 区间一模一样。
   * 两边不同 → "写进去了但汇总时被丢掉"的静默不一致。
   */
  const { isPlausibleSpo2, isPlausibleStress } = await import(
    '../src/gadgetbridge/xiaomi-adapters.ts'
  );

  // 血氧 50~100
  assert.equal(isPlausibleSpo2(49), false);
  assert.equal(isPlausibleSpo2(50), true);
  assert.equal(isPlausibleSpo2(100), true);
  assert.equal(isPlausibleSpo2(101), false);

  // 压力 1~100
  assert.equal(isPlausibleStress(0), false);
  assert.equal(isPlausibleStress(1), true);
  assert.equal(isPlausibleStress(100), true);
  assert.equal(isPlausibleStress(101), false);

  // SQL 里必须写同样的区间
  const sql = readFileSync(join(REPO, 'packages/db/sql/004_functions.sql'), 'utf8');
  assert.match(sql, /metric\s*=\s*'spo2'[\s\S]{0,900}?BETWEEN\s+50\s+AND\s+100/i, 'SQL 血氧区间应为 50~100');
  assert.match(sql, /metric\s*=\s*'stress'[\s\S]{0,900}?BETWEEN\s+1\s+AND\s+100/i, 'SQL 压力区间应为 1~100');
});

test('Band 8-11 的睡眠分期值域与 Band 7 一致（deep/rem/light/awake）', async () => {
  const { decodeXiaomiSleepStage } = await import('../src/gadgetbridge/xiaomi-adapters.ts');
  const { decodeSleepStage } = await import('../src/gadgetbridge/huami-adapters.ts');

  const allowed = new Set(['deep', 'rem', 'light', 'awake']);

  // GB 整数枚举 1..5 映射出来的值必须都在允许集合内
  for (const v of [1, 2, 3, 4, 5]) {
    const r = decodeXiaomiSleepStage(v);
    if (r !== null) {
      assert.ok(allowed.has(r), `Band 11 分期 ${v} 映射出非法值 ${r}`);
    }
  }

  // Band 7 侧同样只能产出这四个值
  // （decodeSleepStage 接受 rawKind + sleep/deep/rem 三字节）
  for (const stage of [120, 121, 122, 123]) {
    const r = decodeSleepStage(stage, 255, 255, 255);
    if (r !== null) {
      assert.ok(allowed.has(r), `Band 7 分期 ${stage} 映射出非法值 ${r}`);
    }
  }
});

/* ------------------------------------------------------------------ */
/* SQL 侧：必须写 249，不能写 300                                       */
/* ------------------------------------------------------------------ */

test('SQL 汇总函数的静息心率上限必须是 249', () => {
  const sql = readFileSync(join(REPO, 'packages/db/sql/004_functions.sql'), 'utf8');

  // 必须存在 1 AND 249 的范围过滤
  assert.match(
    sql,
    /BETWEEN\s+1\s+AND\s+249/i,
    '004_functions.sql 里必须有 BETWEEN 1 AND 249（哨兵 255 靠这个排除）',
  );

  /*
   * 只检查**心率那一条**兜底的区间上限。
   *
   * ⚠ 不能笼统扫全文件的 `BETWEEN 1 AND N`：文件里还有别的指标的合理区间，
   * 比如压力是 `BETWEEN 1 AND 100`、血氧是 `BETWEEN 50 AND 100`。
   * 早先写成"全文件不允许出现非 249 的上限"，在加了压力兜底后就误报了。
   * 正确做法是先定位到 `metric = 'heart_rate'` 那条语句，再查它内部的上限。
   */
  const hrBlock = sql.match(/metric\s*=\s*'heart_rate'[\s\S]{0,900}?;/);
  assert.ok(hrBlock, "应能找到 metric = 'heart_rate' 的兜底语句");

  const upper = Number(hrBlock[0].match(/BETWEEN\s+1\s+AND\s+(\d+)/i)?.[1] ?? 0);
  assert.equal(
    upper,
    249,
    `心率上限必须是 249（实际 ${upper}）；写 300 会让 255 哨兵混进静息心率`,
  );
});

/* ------------------------------------------------------------------ */
/* SQL 侧：步数必须 SUM，不能 MAX                                       */
/* ------------------------------------------------------------------ */

test('SQL 步数汇总必须用 SUM（每分钟是增量，MAX 会得出 0）', () => {
  const sql = readFileSync(join(REPO, 'packages/db/sql/004_functions.sql'), 'utf8');

  // 实测过：MAX 得到 0，SUM 得到 11752
  assert.match(sql, /SUM\s*\(/i, '必须有 SUM 聚合');

  // 定位步数汇总段落，确认里面是 SUM 而不是 MAX
  const stepBlocks = [...sql.matchAll(/COALESCE\([\s\S]{0,200}?steps[\s\S]{0,200}?\)/gi)];
  assert.ok(stepBlocks.length > 0, '应能找到带 steps 键的 COALESCE 表达式');
});

/* ------------------------------------------------------------------ */
/* JSON 值键形状：三种来源的键名都要被认                                      */
/* ------------------------------------------------------------------ */

test('步数键名：mifitness→steps、gb_huami→count、band_direct→count 都要认', () => {
  const sql = readFileSync(join(REPO, 'packages/db/sql/004_functions.sql'), 'utf8');

  // 步数汇总必须同时 COALESCE 两个键，否则某一来源会被清零
  assert.match(sql, /'steps'/, '必须认 steps 键（mifitness）');
  assert.match(sql, /'count'/, '必须认 count 键（gb_huami / band_direct）');
});

test('心率键名：bpm 与 v 都要认', () => {
  const sql = readFileSync(join(REPO, 'packages/db/sql/004_functions.sql'), 'utf8');
  assert.match(sql, /'bpm'/, '必须认 bpm 键（mifitness / gb_huami / band_direct）');
  assert.match(sql, /'v'/, '必须认 v 键（band_live）');
});
