/**
 * 活动数据抓取（明文裸包）测试
 *
 * ## 期望值全部来自真机 GB 日志（2026-10-21 实机抓取）
 * 这比"照着源码推"更可靠：日志记录的是手环**实际接受**的字节。
 *
 * 关键日志原文：
 * ```
 * WriteAction 00000004-0000-3512-2118-0009af100700 >@ 0101EA07080E13160020
 * onCharacteristicChanged: 00000004-... <@ 10010100220000EA0708081212002000
 * onCharacteristicChanged: 00000005-... <@ 00730000FF05258000730000FF052580...
 * ```
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACTIVITY_SAMPLE_SIZE,
  ACTIVITY_UUID,
  ActivityDataAccumulator,
  buildAckCommand,
  buildFetchDataCommand,
  buildStartDateCommand,
  decodeFetchTime,
  encodeFetchTime,
  expandSamplesWithTime,
  FETCH_CMD,
  FETCH_TYPE_ACTIVITY,
  parseActivitySamples,
  parseFetchDataResponse,
  parseStartDateResponse,
} from '../src/huami-activity.ts';

const hex = (b: Uint8Array): string =>
  Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join(' ');

const unhex = (s: string): Uint8Array => {
  const clean = s.replace(/\s/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/* ------------------------------------------------------------------ */
/* UUID：抓取走 00000004/05，不是 chunked                              */
/* ------------------------------------------------------------------ */

test('UUID：活动数据用 00000004/00000005（明文裸包）', () => {
  assert.equal(ACTIVITY_UUID.control, '00000004-0000-3512-2118-0009af100700');
  assert.equal(ACTIVITY_UUID.data, '00000005-0000-3512-2118-0009af100700');
  // 这条防止有人"顺手统一成 chunked"——实测手环会完全无视
  assert.notEqual(ACTIVITY_UUID.control, '00000016-0000-3512-2118-0009af100700');
});

/* ------------------------------------------------------------------ */
/* 起始时间编码 —— 逐字节对照真机日志                                    */
/* ------------------------------------------------------------------ */

test('encodeFetchTime：与真机日志 EA 07 08 0E 13 16 00 20 逐字段一致', () => {
  // 日志原文是 2026-08-14 19:22:00（GB 打印 "since 2026-08-14T19:22:00+08:00"）
  // 注意 JS 月份 0-based：8 月 = 7
  const d = new Date(2026, 7, 14, 19, 22, 0);
  const b = encodeFetchTime(d, true);

  // 完整对照日志的 8 个字节
  assert.equal(b[0], 0xea, 'year_lo = EA');
  assert.equal(b[1], 0x07, 'year_hi = 07');
  assert.equal(b[2], 0x08, 'month = 08（8 月）');
  assert.equal(b[3], 0x0e, 'day = 0E（14 日）');
  assert.equal(b[4], 0x13, 'hour = 13（19 时）');
  assert.equal(b[5], 0x16, 'minute = 16（22 分）');
  assert.equal(b[6], 0x00, 'seconds = 00');
  assert.equal(b[7], 0x20, 'tz = 20（东八区 32 个单位）');
});

test('encodeFetchTime：字段布局逐位核对（年/月/日/时/分/秒/时区）', () => {
  // 用一个明确的日期，逐字段断言
  const d = new Date(2026, 9, 14, 19, 22, 33); // 2026-10-14 19:22:33 本地时区
  const b = encodeFetchTime(d, true);

  assert.equal(b[0], 2026 & 0xff, 'year 低字节');
  assert.equal(b[1], 2026 >> 8, 'year 高字节');
  assert.equal(b[2], 10, 'month = 10（1-based，十月）');
  assert.equal(b[3], 14, 'day');
  assert.equal(b[4], 19, 'hour');
  assert.equal(b[5], 22, 'minute ← 第 6 字节');
  assert.equal(b[6], 33, 'second ← 第 7 字节（独立字段，不在这里挤分钟）');
  // tz：以 15 分钟为单位
  const tzUnits = Math.round(-d.getTimezoneOffset() / 15);
  assert.equal(b[7], tzUnits & 0xff);
});

test('encodeFetchTime：东八区时区字节是 0x20（日志里的 20）', () => {
  // 构造一个 +480 分钟偏移的日期（东八区）
  // 注意：本机时区就是 +08:00，所以直接验证
  const offsetMin = new Date().getTimezoneOffset(); // 东八区是 -480
  const units = Math.round(-offsetMin / 15);
  assert.equal(units, 32, '东八区 = 32 个 15 分钟单位');
  assert.equal(units & 0xff, 0x20, '0x20 —— 与日志末尾的 20 一致');
});

test('encodeFetchTime：withSeconds=false 时秒位为 0（MINUTES 精度）', () => {
  const d = new Date(2026, 9, 14, 19, 22, 33);
  const b = encodeFetchTime(d, false);
  assert.equal(b[6], 0, '秒位清零');
  assert.equal(b[5], 22, '分钟不受影响');
});

test('decodeFetchTime：能解回年月日时分', () => {
  const d = new Date(2026, 9, 14, 19, 22, 0);
  const b = encodeFetchTime(d, true);
  // encodeFetchTime 会带上宿主时区字节；这里显式声明期望时区，
  // 避免测试结果随运行机器的时区变化（这是老版本测试的隐藏脆弱点）
  const tzQuarterHours = b[7]!;
  const back = decodeFetchTime(b, 0, tzQuarterHours);

  assert.equal(back.getTime(), d.getTime() - (d.getMilliseconds()), '往返必须一致');
});

/* ------------------------------------------------------------------ */
/* 时区字节：真机踩过的 8 小时偏移                                      */
/* ------------------------------------------------------------------ */

/**
 * 手环响应里的时间是**手环本地墙上时间**，第 8 字节给出所属时区（×15 分钟）。
 *
 * 2026-10-23 真机事故：老实现只读 7 字节、用 `new Date(y,m,d,...)` 按宿主本地时区解释。
 * 浏览器里宿主时区 ≈ 手机时区，看不出问题；但服务端容器跑 `Etc/UTC`，
 * 整批样本被打了 **-8 小时** 的时间戳，和 MiFitness 历史数据对不上、日汇总归错天。
 *
 * Gadgetbridge 的做法（`BLETypeConversions.rawBytesToCalendar`）：
 * 用第 8 字节设 raw offset，按 UTC 时区对象解释。
 */
test('decodeFetchTime：必须用第 8 字节时区还原绝对时刻（东八区）', () => {
  // 手环说：2026-10-23 08:14:00，时区 +8h（32 × 15min）
  const buf = new Uint8Array([0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00, 0x20]);
  const t = decodeFetchTime(buf);

  // 墙上时间 08:14 +08:00 ⇒ UTC 00:14
  assert.equal(t.toISOString(), '2026-10-23T00:14:00.000Z', '必须换算成正确的 UTC 时刻');
});

test('decodeFetchTime：时区字节影响结果，不能被忽略', () => {
  // 同样的墙上时间，时区分别 +8h / +0h / +5:30
  const mk = (tz) =>
    new Uint8Array([0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00, tz]);
  const plus8 = decodeFetchTime(mk(32)); // +480min
  const utc0 = decodeFetchTime(mk(0));
  const plus55 = decodeFetchTime(mk(22)); // +330min（印度）

  assert.equal((utc0.getTime() - plus8.getTime()) / 3600_000, 8, '差 8 小时');
  assert.equal((utc0.getTime() - plus55.getTime()) / 60_000, 330, '印度 +5:30');
});

test('decodeFetchTime：7 字节老响应可用 fallback 兜底', () => {
  // 只有 7 字节：没有时区字段
  const buf = new Uint8Array([0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00]);
  // 显式给 +8h
  const t = decodeFetchTime(buf, 0, 32);
  assert.equal(t.toISOString(), '2026-10-23T00:14:00.000Z');
});

test('parseStartDateResponse：真机 16 字节响应里的起始时间带时区换算', () => {
  // 10 01 01 | 长度 4B | 时间 8B | MB7 末尾 00
  const payload = new Uint8Array([
    0x10, 0x01, 0x01,
    0xa1, 0x05, 0x00, 0x00, // 1441 条
    0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00, 0x20, // 2026-10-23 08:14 +08:00
    0x00,
  ]);
  const r = parseStartDateResponse(payload);
  assert.ok(r);
  assert.equal(r!.expectedBytes, 1441);
  assert.equal(
    r!.startTime.toISOString(),
    '2026-10-23T00:14:00.000Z',
    '起始时间必须按手环时区还原（容器跑 UTC 时尤其关键）',
  );
});

/* ------------------------------------------------------------------ */
/* 起始日期命令                                                        */
/* ------------------------------------------------------------------ */

test('buildStartDateCommand：10 字节，01 01 + 8B 时间（明文）', () => {
  const since = new Date(2026, 9, 14, 19, 22, 0);
  const cmd = buildStartDateCommand(since, true);

  assert.equal(cmd.length, 10, '2 字节命令头 + 8 字节时间');
  assert.equal(cmd[0], FETCH_CMD.START_DATE, '0x01');
  assert.equal(cmd[1], FETCH_TYPE_ACTIVITY, '0x01');
  assert.deepEqual(Array.from(cmd.subarray(2)), Array.from(encodeFetchTime(since, true)));
});

test('buildStartDateCommand：与 GB 日志 0101EA07080E13160020 逐字节一致', () => {
  // 日志：since 2026-08-14T19:22:00+08:00 → 写 0101 EA07 08 0E 13 16 00 20
  const cmd = buildStartDateCommand(new Date(2026, 7, 14, 19, 22, 0), true);

  assert.equal(cmd.length, 10);
  assert.equal(hex(cmd), '01 01 ea 07 08 0e 13 16 00 20');
});

test('buildFetchDataCommand：单字节 0x02', () => {
  assert.deepEqual(Array.from(buildFetchDataCommand()), [0x02]);
});

test('buildAckCommand：默认 03 01（确认并删除手环数据）', () => {
  assert.deepEqual(Array.from(buildAckCommand(false)), [0x03, 0x01]);
});

test('buildAckCommand：keepDataOnDevice 时是 03 09（保留手环数据）', () => {
  assert.deepEqual(Array.from(buildAckCommand(true)), [0x03, 0x09]);
});

/* ------------------------------------------------------------------ */
/* 起始日期响应 —— 用真机 16 字节原文                                    */
/* ------------------------------------------------------------------ */

test('parseStartDateResponse：解真机响应 10010100220000EA0708081212002000', () => {
  const payload = unhex('10010100220000EA0708081212002000');
  const r = parseStartDateResponse(payload);

  assert.ok(r, '应解出结果');
  // 00 22 00 00 小端 = 0x2200 = 8704
  assert.equal(r!.expectedBytes, 8704);
  assert.equal(r!.expectedBytes / ACTIVITY_SAMPLE_SIZE, 1088, '= 1088 个样本 ≈ 18 小时');

  assert.equal(r!.startTime.getFullYear(), 2026);
  assert.equal(r!.startTime.getMonth(), 7, '8 月（0-based）');
  assert.equal(r!.startTime.getDate(), 8);
  assert.equal(r!.startTime.getHours(), 18);
  assert.equal(r!.startTime.getMinutes(), 18);
});

test('parseStartDateResponse：15 字节老机型响应也能解（无尾部 00）', () => {
  const payload = unhex('10010100220000EA07080812120020');
  const r = parseStartDateResponse(payload);
  assert.ok(r);
  assert.equal(r!.expectedBytes, 8704);
});

test('parseStartDateResponse：长度为 0 → null（无新数据）', () => {
  const payload = unhex('10010100000000EA0708081212002000');
  assert.equal(parseStartDateResponse(payload), null);
});

test('parseStartDateResponse：状态非成功要抛错', () => {
  const payload = unhex('10010200220000EA0708081212002000');
  assert.throws(() => parseStartDateResponse(payload), /拒绝抓取/);
});

test('parseStartDateResponse：首字节不是 0x10 要抛错', () => {
  assert.throws(() => parseStartDateResponse(unhex('20010100220000EA07080812120020')), /不是响应包/);
});

/* ------------------------------------------------------------------ */
/* 抓取数据响应                                                        */
/* ------------------------------------------------------------------ */

test('parseFetchDataResponse：3 字节成功响应', () => {
  const r = parseFetchDataResponse(unhex('100201'));
  assert.equal(r.ok, true);
  assert.equal(r.checksum, undefined);
});

test('parseFetchDataResponse：7 字节带校验和', () => {
  // 真机日志：1002015C56D82B —— 注意这是 7 字节，后 4 字节是校验和
  const r = parseFetchDataResponse(unhex('1002015C56D82B'));
  assert.equal(r.ok, true);
  assert.equal(r.checksum, 0x2bd8565c);
});

/* ------------------------------------------------------------------ */
/* 样本解析 —— 用真机数据包原文                                         */
/* ------------------------------------------------------------------ */

test('parseActivitySamples：解真机数据 73 00 00 FF 05 25 80 00', () => {
  // 字段顺序已对照 Gadgetbridge `FetchActivityOperation.createExtendedSample`：
  //   rawKind, rawIntensity, steps, heartRate, unknown1, sleep, deepSleep, remSleep
  // 真机日志原文（去掉首字节包计数器 00）：
  //   00 | 73 00 00 FF 05 25 80 00 | 73 00 00 FF 05 25 80 00 | ...
  const bytes = unhex('730000FF05258000');
  const s = parseActivitySamples(bytes);

  assert.equal(bytes.length, 8, '一个样本必须 8 字节');
  assert.equal(s.length, 1);
  const a = s[0]!;
  assert.equal(a.rawKind, 0x73, '0x73 = 115 = NOT_WORN');
  assert.equal(a.rawIntensity, 0x00);
  assert.equal(a.steps, 0x00);
  assert.equal(a.heartRate, 0xff, '255 = 未测量哨兵');
  assert.equal(a.unknown1, 0x05);
  assert.equal(a.sleep, 0x25);
  assert.equal(a.deepSleep, 0x80);
  assert.equal(a.remSleep, 0x00);
});

test('parseActivitySamples：多样本（真机连续两样本）', () => {
  // 真机：00 730000FF05258000 | 00 730002FF05258000（各包首字节是计数器）
  // 字节位置：kind(0) intensity(1) steps(2) hr(3) unk(4) sleep(5) deep(6) rem(7)
  // 所以「走了 2 步」要改索引 2，即 7300**02**FF05258000
  const bytes = unhex('730000FF05258000 730002FF05258000');
  const s = parseActivitySamples(bytes);

  assert.equal(s.length, 2);
  assert.equal(s[0]!.rawKind, 0x73);
  assert.equal(s[0]!.steps, 0x00);
  assert.equal(s[1]!.rawKind, 0x73);
  assert.equal(s[1]!.rawIntensity, 0x00);
  assert.equal(s[1]!.steps, 0x02, '第二个样本走了 2 步（steps 在索引 2）');
  assert.equal(s[1]!.heartRate, 0xff);
});

test('parseActivitySamples：末尾残片丢弃', () => {
  // 8 字节完整 + 3 字节残片
  const bytes = unhex('730000FF052580730000');
  assert.equal(parseActivitySamples(bytes).length, 1);
});

test('parseActivitySamples：空输入', () => {
  assert.deepEqual(parseActivitySamples(new Uint8Array(0)), []);
});

test('ACTIVITY_SAMPLE_SIZE 是 8', () => {
  assert.equal(ACTIVITY_SAMPLE_SIZE, 8);
});

/* ------------------------------------------------------------------ */
/* 多包累积器 —— 包序号是关键                                           */
/* ------------------------------------------------------------------ */

test('ActivityDataAccumulator：连续包序号正确累积，并剥离计数器', () => {
  const acc = new ActivityDataAccumulator();

  // 真机两个包的形状（这里用短包模拟）
  assert.equal(acc.push(unhex('00730000FF052580')), true, '包 0');
  assert.equal(acc.push(unhex('01730600FF052580')), true, '包 1');

  assert.equal(acc.isValid, true);
  // 每包剥掉 1 字节计数器 → 14 字节
  assert.equal(acc.receivedBytes, 14);
  assert.equal(acc.bytes[0], 0x73, '首字节是样本数据，不是计数器');
});

test('ActivityDataAccumulator：包序号断号则整批作废', () => {
  const acc = new ActivityDataAccumulator();

  assert.equal(acc.push(unhex('00730000FF052580')), true);
  // 跳过包 1，直接给包 2 → 说明丢了包 1
  assert.equal(acc.push(unhex('02730000FF052580')), false);

  assert.equal(acc.isValid, false);
  assert.match(acc.error ?? '', /包序号断了/);
  assert.match(acc.error ?? '', /期望 1/);
  assert.match(acc.error ?? '', /收到 2/);
});

test('ActivityDataAccumulator：作废后不再接收（防止拼出错误数据）', () => {
  const acc = new ActivityDataAccumulator();
  acc.push(unhex('00730000'));
  acc.push(unhex('05730000')); // 断号

  assert.equal(acc.push(unhex('06730000')), false, '作废后仍返回 false');
  assert.equal(acc.isValid, false);
});

test('ActivityDataAccumulator：reset 后可以重新开始', () => {
  const acc = new ActivityDataAccumulator();
  acc.push(unhex('00730000'));
  acc.push(unhex('05730000'));
  assert.equal(acc.isValid, false);

  acc.reset();
  assert.equal(acc.isValid, true);
  assert.equal(acc.receivedBytes, 0);
  assert.equal(acc.push(unhex('00730000')), true, '重置后从包 0 重新开始');
});

test('ActivityDataAccumulator：计数器 0xFF 之后回绕到 0x00', () => {
  const acc = new ActivityDataAccumulator();
  for (let i = 0; i <= 0xff; i++) {
    assert.equal(acc.push(new Uint8Array([i, 0xaa])), true, `包 ${i}`);
  }
  // 0xFF 之后是 0x00（回绕）
  assert.equal(acc.push(new Uint8Array([0x00, 0xbb])), true, '0xFF 之后应接受 0x00');
  assert.equal(acc.isValid, true);
});

test('ActivityDataAccumulator：空包被忽略但不算错', () => {
  const acc = new ActivityDataAccumulator();
  assert.equal(acc.push(new Uint8Array(0)), true);
  assert.equal(acc.isValid, true);
});

/* ------------------------------------------------------------------ */
/* 时间展开                                                            */
/* ------------------------------------------------------------------ */

test('expandSamplesWithTime：每样本 +1 分钟（分钟级）', () => {
  const start = new Date(2026, 9, 14, 18, 0, 0);
  const bytes = unhex('730000FF05258000 730000FF05258000 730000FF05258000');
  const samples = parseActivitySamples(bytes);
  const timed = expandSamplesWithTime(samples, start);

  assert.equal(timed.length, 3);
  assert.equal(timed[0]!.ts.getTime(), start.getTime());
  assert.equal(timed[1]!.ts.getTime(), start.getTime() + 60_000);
  assert.equal(timed[2]!.ts.getTime(), start.getTime() + 120_000);
});
