/**
 * 时序解码器单测：全部用**人工构造的最小帧**（docs/设备桥-时序格式.md §7 的表 + §10.7 的清单）。
 *
 * 这些测试证明"解码器与文档表格自洽"，**证明不了真机字节**——真机样本到了要按 doc §9 逐项回归。
 * 构造器在 src/fitness/testkit.ts（纯函数）；本文件另按文档表格手写各数据结构的 body。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CRC32_CHECK_VALUE,
  assembleFitnessChunks,
  crc32,
  dailyReportRecordLength,
  decodeContainer,
  decodeFitnessFile,
  parseFitnessHeader,
  parseFitnessLocalId,
} from '../fitness/index.ts';
import * as kit from '../fitness/testkit.ts';

/** 2024-01-15T08:30:00Z（+08:00 设备本地 08:30），doc §4 推荐公式下 UTC = 00:30 */
const FILE_TS = 1_705_307_400;
const TZ_IN_15MIN = 32; // +08:00
const TZ_SEC = TZ_IN_15MIN * 900;
const SLEEP_START_TS = FILE_TS - 8 * 3600;
const SLEEP_WAKE_TS = FILE_TS;
const U32_MAX = 0xff_ff_ff_ff;

/** doc §4 推荐公式：文件时间戳（设备本地墙钟 epoch）→ UTC epoch 秒 */
function recommendedUtcSec(fileTsSec: number): number {
  return fileTsSec - TZ_SEC;
}

/** 造一个 data_valid 位图：只把给定下标置 1（MSB→LSB，doc §6） */
function validityWithBits(byteLength: number, ...bitIndexes: number[]): Uint8Array {
  const out = new Uint8Array(byteLength);
  for (const index of bitIndexes) {
    out[index >> 3] = (out[index >> 3] ?? 0) | (1 << (7 - (index & 7)));
  }
  return out;
}

/** 本地 id 形态的 daily 文件（无 CRC） */
function localDailyFile(input: {
  version: number;
  dataValid: Uint8Array;
  body: Uint8Array;
  dailyType?: number;
  fileType?: number;
  timestampSec?: number;
  tzIn15Min?: number;
}): Uint8Array {
  return kit.buildLocalFile({
    id: {
      timestampSec: input.timestampSec ?? FILE_TS,
      tzIn15Min: input.tzIn15Min ?? TZ_IN_15MIN,
      version: input.version,
      dataType: 0,
      type: input.dailyType ?? 0,
      fileType: input.fileType ?? 0,
    },
    dataValid: input.dataValid,
    body: input.body,
  });
}

/** 日记录 v2 单条（13B）的默认字段值 */
function dailyRecordFields(overrides: Partial<kit.DailyRecordFields> = {}): kit.DailyRecordFields {
  return {
    steps: 10_940, // 0x2ABC，覆盖 14-bit 高位
    includeAbnormalHeartRate: false,
    activityType: 1,
    calories: 42,
    activityHILevel: 3,
    sportType: 5,
    distance: 1234,
    heartRate: 72,
    energy: 200,
    sleepMode: 7,
    energyState: 2,
    energyStateValue: 250,
    totalCal: 88,
    spo2: 98,
    stress: 33,
    ...overrides,
  };
}

/** 日汇总 body（按 doc §7.2 表格手写；version 决定尾部字段） */
function dailyReportBody(version: number): Uint8Array {
  const parts: Uint8Array[] = [
    kit.u32le(12_345), // type0 步数
    kit.u16le(300), // type1 卡路里
    kit.u8(72), // type2 当前心率
    kit.u8(55), // type3 静息心率
    kit.u8(140), // type4 最高心率
    kit.u32le(FILE_TS - 1000), // type5 最高心率时间
    kit.u8(48), // type6 最低心率
    kit.u32le(FILE_TS - 8000), // type7 最低心率时间
    kit.u8(80), // type8 平均心率
    kit.u8(30), // type9 平均压力
    kit.u8(50), // type10 最高压力
    kit.u8(10), // type11 最低压力
    Uint8Array.from([0xaa, 0xbb, 0xcc]), // type12 validStand 位图
  ];
  if (version >= 2) parts.push(kit.u16le(1800), kit.u16le(25));
  if (version >= 3) parts.push(kit.u8(97), kit.u8(99), kit.u32le(FILE_TS - 300), kit.u8(90), kit.u32le(FILE_TS - 500), kit.u8(95));
  if (version >= 4) parts.push(kit.u16le(11), kit.u16le(22), kit.u8(3));
  if (version >= 5) parts.push(kit.u8(20), kit.u8(15), kit.u8(5), kit.u16le(40), kit.u8(8), kit.u8(45));
  if (version >= 6) parts.push(kit.u16le(1), kit.u16le(2), kit.u16le(3), kit.u16le(4));
  return kit.concatBytes(...parts);
}

/** 夜间睡眠报告 body（doc §7.3；v1=26B，v2=27B） */
function nightSleepReportBody(version: number): Uint8Array {
  const parts: Uint8Array[] = [
    kit.u8(80), // type0 总分
    kit.u8(70), // type1 质量分
    kit.u8(60), // type2 时长分
    kit.u8(1), // type3 摘要码
    kit.u8(2), // type4 建议码
    kit.u16le(480), // type5 睡眠时长分钟
    kit.u32le(SLEEP_START_TS), // type6 入睡时间
    kit.u32le(SLEEP_WAKE_TS), // type7 起床时间
    kit.u8(50), // type8 恢复分
    kit.u8(40), // type9 神经分
    kit.u8(3), // type10 清醒次数
    kit.u16le(90), // type11 深睡分钟
    kit.u16le(250), // type12 浅睡分钟
    kit.u16le(100), // type13 REM 分钟
    kit.u16le(40), // type14 清醒分钟
  ];
  if (version >= 2) parts.push(kit.u8(88)); // type15 友好总分
  return kit.concatBytes(...parts);
}

/** 全天睡眠报告 body（doc §7.5；v1-3=9B，v4=10B，v5=27B） */
function allDaySleepReportBody(version: number): Uint8Array {
  const parts: Uint8Array[] = [
    kit.u8(1), // type-1 isSleepFinish
    kit.u32le(FILE_TS - 3600), // type0 deviceBedTime
    kit.u32le(FILE_TS), // type1 deviceWakeupTime
  ];
  if (version >= 4) parts.push(kit.u8(85)); // type2 sleepQuality
  if (version >= 5) {
    parts.push(
      kit.u8(92), // type6 sleepEfficiency
      kit.u32le(3600), // type7 entrySleepDuration
      kit.u32le(4000), // type8 linBedDuration
      kit.u32le(FILE_TS - 3600), // type9 goBedTime
      kit.u32le(FILE_TS), // type10 leaveBedTime
    );
  }
  return kit.concatBytes(...parts);
}

// ---------------------------------------------------------------------------
// CRC32
// ---------------------------------------------------------------------------

test('CRC32：标准反射算法（"123456789" 自检值 + 空输入）', () => {
  assert.equal(CRC32_CHECK_VALUE, 0xcbf43926);
  assert.equal(crc32(new TextEncoder().encode('123456789')), CRC32_CHECK_VALUE);
  assert.equal(crc32(new Uint8Array(0)), 0);
  // 与 testkit 的 appendCrc32 自洽（LE 尾部）
  const content = Uint8Array.from([1, 2, 3, 4, 5]);
  const withCrc = kit.appendCrc32(content);
  assert.equal(withCrc.length, 9);
  assert.equal(crc32(withCrc, 0, 5), crc32(content));
  const tail = withCrc[5]! | (withCrc[6]! << 8) | (withCrc[7]! << 16) | (withCrc[8]! << 24);
  assert.equal(tail >>> 0, crc32(content));
});

// ---------------------------------------------------------------------------
// 分片拼装（doc §2 / §10.7）
// ---------------------------------------------------------------------------

test('分片拼装：多片按到达顺序成功，CRC 通过后切出 7B 本地 id + body', () => {
  const file = kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body: kit.concatBytes(kit.packDailyRecord(2, dailyRecordFields()), kit.packDailyRecord(2, dailyRecordFields({ steps: 1 }))),
  });
  const chunks = kit.chunkFile(file, [10, 12, 20]); // 42B
  const assembled = assembleFitnessChunks(chunks);
  assert.equal(assembled.kind, 'ok');
  if (assembled.kind !== 'ok') return;
  assert.equal(assembled.totalChunks, 3);
  assert.equal(assembled.chunkCount, 3);
  assert.equal(assembled.localId.version, 2);
  assert.equal(assembled.localId.typeByte, 0x00);
  assert.equal(assembled.bytes.length, file.length - 4);
  assert.equal(assembled.bytes[0], FILE_TS & 0xff);
  assert.equal(assembled.bytes[7], 0x00); // 跳过字节
  assert.equal(assembled.body.length, assembled.bytes.length - 7);
  // 拼装结果可直接解码
  const decoded = decodeFitnessFile(assembled.bytes);
  assert.equal(decoded.status, 'ok');
  assert.equal(decoded.records.length, 2);
});

test('分片拼装：单片 total=1 也合法', () => {
  const file = kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body: kit.packDailyRecord(2, dailyRecordFields()),
  });
  const assembled = assembleFitnessChunks(kit.chunkFile(file, [file.length]));
  assert.equal(assembled.kind, 'ok');
  if (assembled.kind !== 'ok') return;
  assert.equal(assembled.totalChunks, 1);
  assert.equal(assembled.crc32, crc32(file, 0, file.length - 4));
});

test('分片拼装：乱序/跳号按到达顺序拒绝（不排序）', () => {
  const file = kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body: kit.packDailyRecord(2, dailyRecordFields()),
  });
  const chunks = kit.chunkFile(file, [8, 10, 11]);
  const reordered = assembleFitnessChunks([chunks[0]!, chunks[2]!, chunks[1]!]);
  assert.equal(reordered.kind, 'invalid');
  if (reordered.kind !== 'invalid') return;
  assert.equal(reordered.code, 'sequence-gap');

  const firstNotOne = assembleFitnessChunks([chunks[1]!, chunks[0]!, chunks[2]!]);
  assert.equal(firstNotOne.kind, 'invalid');
  if (firstNotOne.kind !== 'invalid') return;
  assert.equal(firstNotOne.code, 'bad-first-sequence');
});

test('分片拼装：total 与首片不一致 / 未收齐最后一片 → 整条拒收', () => {
  const file = kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body: kit.packDailyRecord(2, dailyRecordFields()),
  });
  const chunks = kit.chunkFile(file, [8, 10, 11]);
  const tampered = chunks.map((chunk, index) => {
    if (index !== 1) return chunk;
    const copy = Uint8Array.from(chunk);
    copy[0] = 99; // total 改成 99
    return copy;
  });
  const mismatch = assembleFitnessChunks(tampered);
  assert.equal(mismatch.kind, 'invalid');
  if (mismatch.kind !== 'invalid') return;
  assert.equal(mismatch.code, 'total-mismatch');

  const incomplete = assembleFitnessChunks([chunks[0]!, chunks[1]!]);
  assert.equal(incomplete.kind, 'invalid');
  if (incomplete.kind !== 'invalid') return;
  assert.equal(incomplete.code, 'incomplete');
});

test('分片拼装：CRC32 错 → 整条拒绝（给期望/实际 CRC，不解析）', () => {
  const file = kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body: kit.packDailyRecord(2, dailyRecordFields()),
  });
  const corrupted = Uint8Array.from(file);
  corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0xff;
  const chunks = kit.chunkFile(corrupted, [11, 12, corrupted.length - 23]);
  const assembled = assembleFitnessChunks(chunks);
  assert.equal(assembled.kind, 'invalid');
  if (assembled.kind !== 'invalid') return;
  assert.equal(assembled.code, 'crc-mismatch');
  assert.notEqual(assembled.expectedCrc, assembled.actualCrc);
  assert.equal(assembled.bytes?.length, file.length - 4);
});

test('分片拼装：空分片列表 / 分片头不足 4B / 文件过短', () => {
  const empty = assembleFitnessChunks([]);
  assert.equal(empty.kind, 'invalid');
  if (empty.kind === 'invalid') assert.equal(empty.code, 'no-chunks');

  const shortHeader = assembleFitnessChunks([Uint8Array.from([1, 0])]);
  assert.equal(shortHeader.kind, 'invalid');
  if (shortHeader.kind === 'invalid') assert.equal(shortHeader.code, 'chunk-header-truncated');

  // 拼接 8B：7B id + 4B CRC 都不够
  const tiny = assembleFitnessChunks([kit.makeChunk(1, 1, kit.zeros(8))]);
  assert.equal(tiny.kind, 'invalid');
  if (tiny.kind === 'invalid') assert.equal(tiny.code, 'file-too-short');
});

// ---------------------------------------------------------------------------
// 本地 id（doc §3.2）与容器（doc §3/§10）
// ---------------------------------------------------------------------------

test('本地 id：字节 4/5/6 的位分配（bit7=dataType / bit2..6=type / bit0..1=fileType）', () => {
  const dailyRecordId = parseFitnessLocalId(kit.buildLocalIdBytes({ timestampSec: FILE_TS, tzIn15Min: -20, version: 3, dataType: 0, type: 0, fileType: 0 }));
  assert.equal(dailyRecordId.timestampSec, FILE_TS);
  assert.equal(dailyRecordId.tzIn15Min, -20); // int8
  assert.equal(dailyRecordId.version, 3);
  assert.equal(dailyRecordId.typeByte, 0x00);
  assert.equal(dailyRecordId.dataType, 0);
  assert.equal(dailyRecordId.type, 0);
  assert.equal(dailyRecordId.fileType, 0);

  const nightSleepId = parseFitnessLocalId(kit.buildLocalIdBytes({ timestampSec: FILE_TS, tzIn15Min: 32, version: 2, dataType: 0, type: 3, fileType: 0 }));
  assert.equal(nightSleepId.typeByte, 0x0c); // doc §5.2
  assert.equal(nightSleepId.type, 3);

  const sportGpsId = parseFitnessLocalId(kit.buildLocalIdBytes({ timestampSec: FILE_TS, tzIn15Min: 32, version: 2, dataType: 1, type: 1, fileType: 2 }));
  assert.equal(sportGpsId.typeByte, 0x86); // 0x80 | 1<<2 | 2（doc §5.3）
  assert.equal(sportGpsId.dataType, 1);
  assert.equal(sportGpsId.type, 1);
  assert.equal(sportGpsId.fileType, 2);
});

test('本地 id：长度不足 7B 抛 FitnessDecodeError("invalid")', () => {
  assert.throws(
    () => parseFitnessLocalId(kit.zeros(3)),
    (error: unknown) => error instanceof Error && error.name === 'FitnessDecodeError',
  );
});

test('容器：本地 id 形态解析出 dataStart = 7 + 1 + validityLen（daily）', () => {
  const body = kit.packDailyRecord(2, dailyRecordFields());
  const file = localDailyFile({ version: 2, dataValid: kit.zeros(4), body });
  const header = parseFitnessHeader(file);
  assert.equal(header.kind, 'ok');
  if (header.kind !== 'ok') return;
  assert.equal(header.form, 'local');
  assert.equal(header.dataValidLen, 4);
  assert.equal(header.dataStart, 7 + 1 + 4);
  assert.equal(header.body.length, body.length);
  assert.equal(header.skipByte, 0);
});

test('容器：server id 形态入口（daily 需显式 dailyType/fileType，doc §3.3）', () => {
  const body = dailyReportBody(2);
  const serverBytes = kit.buildServerDailyFile({ timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataValid: kit.zeros(2), body });
  const container = decodeContainer(serverBytes, { form: 'server', dataType: 0, dailyType: 0, fileType: 1 });
  assert.equal(container.kind, 'ok');
  if (container.kind !== 'ok') return;
  assert.equal(container.form, 'server');
  assert.equal(container.dataType, 0);
  assert.equal(container.dailyType, 0);
  assert.equal(container.fileType, 1);
  assert.equal(container.localId.typeByte, 0x01);
  assert.equal(container.dataStart, 6 + 1 + 2);
  assert.equal(container.body.length, body.length);

  // 同一份字节用本地 id 形态构造时解码结果应一致
  const localBytes = localDailyFile({ version: 2, dailyType: 0, fileType: 1, dataValid: kit.zeros(2), body });
  const local = decodeFitnessFile(localBytes);
  const server = decodeFitnessFile(serverBytes, { form: 'server', dataType: 0, dailyType: 0, fileType: 1 });
  assert.equal(local.status, 'ok');
  assert.equal(server.status, 'ok');
  assert.deepEqual(server.records, local.records);
});

test('容器：server 形态缺少 dataType/dailyType/fileType → unsupported（不猜）', () => {
  const serverBytes = kit.buildServerDailyFile({ timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataValid: kit.zeros(2), body: dailyReportBody(2) });
  const noDataType = decodeContainer(serverBytes, { form: 'server' });
  assert.equal(noDataType.kind, 'unsupported');
  if (noDataType.kind === 'unsupported') assert.equal(noDataType.code, 'server-form-needs-datatype');

  const noHints = decodeContainer(serverBytes, { form: 'server', dataType: 0 });
  assert.equal(noHints.kind, 'unsupported');
  if (noHints.kind === 'unsupported') assert.equal(noHints.code, 'server-daily-needs-hints');

  const sport = decodeContainer(serverBytes, { form: 'server', dataType: 1 });
  assert.equal(sport.kind, 'unsupported');
  if (sport.kind === 'unsupported') assert.equal(sport.code, 'sport-validity-table-missing');
});

test('容器：未知 dailyType / 未知版本(validityLen=-1) / 未知 sport id → unsupported 且保留 raw', () => {
  const unknownIdFile = localDailyFile({ version: 2, dailyType: 20, fileType: 0, dataValid: kit.zeros(4), body: kit.zeros(13) });
  const unknown = decodeFitnessFile(unknownIdFile);
  assert.equal(unknown.status, 'unsupported');
  assert.equal(unknown.unsupported, true);
  assert.equal(unknown.records.length, 0);
  assert.equal(unknown.id, 0x50); // 20<<2
  assert.equal(unknown.rawBytes, unknownIdFile);
  assert.ok(unknown.issues.some((issue) => issue.includes('unknown-daily-id')));

  const badVersionFile = localDailyFile({ version: 6, dataValid: kit.zeros(6), body: kit.zeros(13) });
  const badVersion = decodeFitnessFile(badVersionFile);
  assert.equal(badVersion.status, 'unsupported');
  assert.ok(badVersion.issues.some((issue) => issue.includes('unsupported-version')));

  const sportFile = kit.buildLocalFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 1, type: 1, fileType: 0 },
    body: kit.zeros(10),
  });
  const sport = decodeFitnessFile(sportFile);
  assert.equal(sport.status, 'unsupported');
  assert.equal(sport.id, 0x84);
  assert.ok(sport.issues.some((issue) => issue.includes('sport-validity-table-missing')));
});

test('容器：空文件 / 文件头截断 / 只有头 → invalid（不产出记录）', () => {
  const empty = decodeFitnessFile(new Uint8Array(0));
  assert.equal(empty.status, 'invalid');
  assert.equal(empty.records.length, 0);
  assert.equal(empty.id, -1);
  assert.equal(empty.rawBytes.length, 0);

  // 7B id + 1B 跳过位，但 v2 日记录还需要 4B validity
  const truncatedHeader = decodeFitnessFile(
    kit.concatBytes(kit.buildLocalIdBytes({ timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 }), kit.u8(0)),
  );
  assert.equal(truncatedHeader.status, 'invalid');
  assert.ok(truncatedHeader.issues.some((issue) => issue.includes('header-truncated')));

  // 只有头（12B），body 为空
  const headerOnly = localDailyFile({ version: 2, dataValid: kit.zeros(4), body: new Uint8Array(0) });
  const onlyHeader = decodeFitnessFile(headerOnly);
  assert.equal(onlyHeader.status, 'invalid');
  assert.ok(onlyHeader.issues.some((issue) => issue.includes('empty-body')));
});

// ---------------------------------------------------------------------------
// 时间戳与时区（doc §4 / §10.7）
// ---------------------------------------------------------------------------

test('时间戳：文件头 u32 上限（0xFFFFFFFF）→ invalid 整条拒收', () => {
  const file = localDailyFile({ version: 2, dataValid: kit.zeros(4), body: kit.packDailyRecord(2, dailyRecordFields()), timestampSec: U32_MAX });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'invalid');
  assert.equal(decoded.records.length, 0);
  assert.ok(decoded.issues.some((issue) => issue.includes('timestamp-out-of-range')));
});

test('时区换算：推荐公式（默认）/ file-epoch / 展示时区/负时区都可配置（doc §4 未定稿）', () => {
  const body = kit.packDailyRecord(2, dailyRecordFields());
  const file = localDailyFile({ version: 2, dataValid: kit.zeros(4), body });
  const defaultDecoded = decodeFitnessFile(file);
  assert.equal(defaultDecoded.status, 'ok');
  if (defaultDecoded.status !== 'ok') return;
  const record = defaultDecoded.records[0]!;
  assert.equal(record.rawFileTsSec, FILE_TS);
  assert.equal(record.tzIn15Min, TZ_IN_15MIN);
  assert.equal(record.timestampUtcSec, recommendedUtcSec(FILE_TS));
  assert.equal(record.startTs, recommendedUtcSec(FILE_TS) * 1000);
  assert.equal(record.displayTzOffsetMin, TZ_IN_15MIN * 15);
  assert.equal(record.localEpochMs, undefined); // 没给 ctx.tzOffsetMin 不输出展示墙钟

  const fileEpoch = decodeFitnessFile(file, { timestampMode: 'file-epoch' });
  assert.equal(fileEpoch.status, 'ok');
  if (fileEpoch.status === 'ok') assert.equal(fileEpoch.records[0]!.startTs, FILE_TS * 1000);

  const withDisplayTz = decodeFitnessFile(file, { tzOffsetMin: 480 });
  assert.equal(withDisplayTz.status, 'ok');
  if (withDisplayTz.status === 'ok') {
    assert.equal(withDisplayTz.records[0]!.localEpochMs, FILE_TS * 1000); // +08:00 墙钟 = 原文件时间戳
  }
  const utcDisplay = decodeFitnessFile(file, { tzOffsetMin: 0 });
  assert.equal(utcDisplay.status, 'ok');
  if (utcDisplay.status === 'ok') {
    assert.equal(utcDisplay.records[0]!.localEpochMs, recommendedUtcSec(FILE_TS) * 1000);
  }

  // 负时区（UTC-05:00，tzIn15Min=-20）：推荐公式下 UTC = fileTs + 18000
  const negativeTzFile = localDailyFile({ version: 2, tzIn15Min: -20, dataValid: kit.zeros(4), body });
  const negativeTz = decodeFitnessFile(negativeTzFile);
  assert.equal(negativeTz.status, 'ok');
  if (negativeTz.status === 'ok') {
    assert.equal(negativeTz.records[0]!.timestampUtcSec, FILE_TS + 20 * 900);
    assert.equal(negativeTz.records[0]!.displayTzOffsetMin, -20 * 15);
  }
});

// ---------------------------------------------------------------------------
// ①日记录（doc §7.1）
// ---------------------------------------------------------------------------

test('日记录 v2 正常帧：60s/条、14-bit 步数、心率/血氧、rawOffset 可回溯', () => {
  const body = kit.concatBytes(
    kit.packDailyRecord(2, dailyRecordFields()),
    kit.packDailyRecord(2, dailyRecordFields({ steps: 1, heartRate: 80, spo2: 97, includeAbnormalHeartRate: true })),
  );
  const file = localDailyFile({ version: 2, dataValid: kit.zeros(4), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.id, 0x00);
  assert.equal(decoded.formatVersion, 2);
  assert.equal(decoded.records.length, 2);

  const first = decoded.records[0]!;
  assert.equal(first.kind, 'daily_activity');
  assert.equal(first.values.steps, 10_940); // 14-bit 0x2ABC
  assert.equal(first.values.includeAbnormalHeartRate, false);
  assert.equal(first.values.activityType, 1);
  assert.equal(first.values.caloriesRaw, 42);
  assert.equal(first.values.activityHILevel, 3);
  assert.equal(first.values.sportType, 5);
  assert.equal(first.values.distanceRaw, 1234);
  assert.equal(first.values.heartRate, 72);
  assert.equal(first.values.energyRaw, 200);
  assert.equal(first.values.sleepMode, 7);
  assert.equal(first.values.energyState, 2);
  assert.equal(first.values.energyStateValueRaw, 250);
  assert.equal(first.values.energyStateValueSigned, -6); // 最高位为符号
  assert.equal(first.values.totalCalRaw, 88);
  assert.equal(first.values.spo2, 98);
  assert.equal(first.values.stress, 33);
  assert.equal(first.rawOffset, 0);
  assert.equal(first.rawLength, 13);
  assert.equal(first.startTs, recommendedUtcSec(FILE_TS) * 1000);
  assert.equal(first.endTs, (recommendedUtcSec(FILE_TS) + 60) * 1000);
  assert.equal(first.sourceIdByte, 0x00);
  assert.equal(first.sourceId.version, 2);

  const second = decoded.records[1]!;
  assert.equal(second.values.steps, 1);
  assert.equal(second.values.heartRate, 80);
  assert.equal(second.values.spo2, 97);
  assert.equal(second.values.includeAbnormalHeartRate, true);
  assert.equal(second.rawOffset, 13);
  assert.equal(second.startTs, recommendedUtcSec(FILE_TS) * 1000 + 60_000);
});

test('日记录：动态字段 type16 存在时记录 14B（data_valid 第 10 位）', () => {
  const body = kit.concatBytes(
    kit.packDailyRecord(2, dailyRecordFields({ preAbnormalHeartRate: 146 })),
    kit.packDailyRecord(2, dailyRecordFields({ preAbnormalHeartRate: 150 })),
  );
  assert.equal(body.length, 28);
  const file = localDailyFile({ version: 2, dataValid: validityWithBits(4, 10), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 2);
  assert.equal(decoded.records[0]!.rawLength, 14);
  assert.equal(decoded.records[0]!.values.preAbnormalHeartRate, 146);
  assert.equal(decoded.records[1]!.rawOffset, 14);
});

test('日记录：data_valid 动态位与长度不吻合时按能整除的长度解并给 issue（降级路径）', () => {
  const body = kit.packDailyRecord(2, dailyRecordFields());
  const file = localDailyFile({ version: 2, dataValid: validityWithBits(4, 10), body }); // 位说 14B，实际 13B
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 1);
  assert.equal(decoded.records[0]!.rawLength, 13);
  assert.ok(decoded.issues.some((issue) => issue.includes('不吻合')));
});

test('日记录：v4+ 记录 17B（type17/18 各 2B）', () => {
  const body = kit.packDailyRecord(4, dailyRecordFields({ lightSensor: 0x1234, bodyMomentum: 0x0abc }));
  const file = localDailyFile({ version: 4, dataValid: kit.zeros(6), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  const record = decoded.records[0]!;
  assert.equal(record.rawLength, 17);
  assert.equal(record.values.lightSensorRaw, 0x1234);
  assert.equal(record.values.bodyMomentumRaw, 0x0abc);
});

test('日记录：v1 字段表未逐位展开 → unsupported（doc §9-5）；长度除不尽/超过 1440 条 → invalid', () => {
  const v1File = localDailyFile({ version: 1, dataValid: kit.zeros(4), body: kit.zeros(13) });
  const v1 = decodeFitnessFile(v1File);
  assert.equal(v1.status, 'unsupported');
  assert.equal(v1.records.length, 0);
  assert.ok(v1.issues.some((issue) => issue.includes('daily-record-v1-unsupported')));

  const misaligned = localDailyFile({ version: 2, dataValid: kit.zeros(4), body: kit.zeros(13 + 5) });
  const bad = decodeFitnessFile(misaligned);
  assert.equal(bad.status, 'invalid');
  assert.ok(bad.issues.some((issue) => issue.includes('daily-record-length')));

  const tooMany = localDailyFile({ version: 2, dataValid: kit.zeros(4), body: kit.zeros(13 * 1441) });
  const over = decodeFitnessFile(tooMany);
  assert.equal(over.status, 'invalid');
  assert.ok(over.issues.some((issue) => issue.includes('daily-record-length')));
});

// ---------------------------------------------------------------------------
// ④日汇总（doc §7.2）
// ---------------------------------------------------------------------------

test('日汇总 v1/v2：version 占位差 4B，字段按表解码', () => {
  const v1Body = dailyReportBody(1);
  assert.equal(v1Body.length, 25); // 与 doc §7.2 宽度之和一致
  const v1 = decodeFitnessFile(localDailyFile({ version: 1, dailyType: 0, fileType: 1, dataValid: kit.zeros(2), body: v1Body }));
  assert.equal(v1.status, 'ok');
  if (v1.status !== 'ok') return;
  const record = v1.records[0]!;
  assert.equal(record.kind, 'daily_report');
  assert.equal(record.values.steps, 12_345);
  assert.equal(record.values.caloriesRaw, 300);
  assert.equal(record.values.currentHeartRate, 72);
  assert.equal(record.values.restingHeartRate, 55);
  assert.equal(record.values.maxHeartRate, 140);
  assert.equal(record.values.maxHeartRateTimeSec, FILE_TS - 1000);
  assert.equal(record.values.validStandRawHex, 'aabbcc');
  assert.equal(record.values.totalCaloriesRaw, undefined); // v1 没有 type13
  assert.equal(record.rawLength, 25);

  const v2Body = dailyReportBody(2);
  assert.equal(v2Body.length, 29);
  const v2 = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 0, fileType: 1, dataValid: kit.zeros(2), body: v2Body }));
  assert.equal(v2.status, 'ok');
  if (v2.status !== 'ok') return;
  assert.equal(v2.records[0]!.values.totalCaloriesRaw, 1800);
  assert.equal(v2.records[0]!.values.recoveryTimeRaw, 25);
  assert.equal(v2.records[0]!.rawLength, 29);
  // 时间戳字段同时给原始秒与换算后 epoch ms
  assert.equal(v2.records[0]!.values.maxHeartRateTs, recommendedUtcSec(FILE_TS - 1000) * 1000);
});

test('日汇总：各版本宽度与 doc §7.2 表一致；截断 → invalid', () => {
  assert.equal(dailyReportRecordLength(1), 25);
  assert.equal(dailyReportRecordLength(2), 29);
  assert.equal(dailyReportRecordLength(3), 41);
  assert.equal(dailyReportRecordLength(4), 46);
  assert.equal(dailyReportRecordLength(5), 53);
  assert.equal(dailyReportRecordLength(6), 61);

  const truncated = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 0, fileType: 1, dataValid: kit.zeros(2), body: dailyReportBody(2).subarray(0, 28) }));
  assert.equal(truncated.status, 'invalid');
  assert.ok(truncated.issues.some((issue) => issue.includes('daily-report-length')));
});

test('日汇总：data_valid 位为 0 只标记值不可信、不改变字节数（MSB→LSB，doc §6）', () => {
  const body = dailyReportBody(2);
  // v2 的 15 个字段占 bit0..14；清掉 bit0（steps 的 MSB 位）→ steps 值不可信
  const dataValid = Uint8Array.from([0x7f, 0xff]);
  const decoded = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 0, fileType: 1, dataValid, body }));
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  const record = decoded.records[0]!;
  assert.equal(record.values.steps, 12_345); // 字节仍被读取
  assert.deepEqual(record.invalidFields, ['steps']);
  assert.equal(record.rawLength, 29);
});

// ---------------------------------------------------------------------------
// ②夜间睡眠（doc §7.3）
// ---------------------------------------------------------------------------

test('夜间睡眠 v2：报告 + 切换点连段，最后一个点不成段', () => {
  const report = nightSleepReportBody(2);
  assert.equal(report.length, 27);
  const points: Array<[number, number]> = [
    [SLEEP_START_TS, 2], // 深睡
    [SLEEP_START_TS + 3600, 3], // 浅睡
    [SLEEP_START_TS + 7200, 4], // REM
    [SLEEP_WAKE_TS, 5], // 清醒（最后一点，不单独成段）
  ];
  const pointBytes = pieces(points);
  const file = localDailyFile({ version: 2, dailyType: 3, dataValid: kit.zeros(2), body: kit.concatBytes(report, pointBytes) });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  // 1 条报告 + (4 点 - 1) 段 = 4 条
  assert.equal(decoded.records.length, 4);
  const reportRecord = decoded.records[0]!;
  assert.equal(reportRecord.kind, 'night_sleep_report');
  assert.equal(reportRecord.values.score, 80);
  assert.equal(reportRecord.values.sleepDurationMin, 480);
  assert.equal(reportRecord.values.sleepStartTimeSec, SLEEP_START_TS);
  assert.equal(reportRecord.values.friendlyScore, 88);
  assert.equal(reportRecord.startTs, recommendedUtcSec(SLEEP_START_TS) * 1000);
  assert.equal(reportRecord.endTs, recommendedUtcSec(SLEEP_WAKE_TS) * 1000);
  assert.equal(reportRecord.rawLength, 27);

  const stages = decoded.records.slice(1);
  assert.equal(stages.length, 3);
  assert.deepEqual(stages.map((stage) => stage.values.sleepState), [2, 3, 4]);
  assert.deepEqual(stages.map((stage) => stage.values.sleepStateName), ['deep_sleep', 'light_sleep', 'rapid_eye_movement']);
  assert.equal(stages[0]!.startTs, recommendedUtcSec(SLEEP_START_TS) * 1000);
  assert.equal(stages[0]!.endTs, recommendedUtcSec(SLEEP_START_TS + 3600) * 1000);
  assert.equal(stages[2]!.startTs, recommendedUtcSec(SLEEP_START_TS + 7200) * 1000);
  assert.equal(stages[2]!.endTs, recommendedUtcSec(SLEEP_WAKE_TS) * 1000);
  // 最后一点（清醒）没有成为段的起点
  assert.equal(stages.some((stage) => stage.startTs === recommendedUtcSec(SLEEP_WAKE_TS) * 1000), false);
  assert.deepEqual(
    stages.map((stage) => stage.rawOffset),
    [27, 32, 37],
  );
  assert.ok(decoded.issues.some((issue) => issue.includes('不单独成段')));
});

test('夜间睡眠 v1（26B 报告）：无 type15 字段；切换点区不成 5B 整数倍 → invalid', () => {
  const report = nightSleepReportBody(1);
  assert.equal(report.length, 26);
  const points = pieces([[SLEEP_START_TS, 2], [SLEEP_START_TS + 1800, 3], [SLEEP_WAKE_TS, 5]]);
  const ok = decodeFitnessFile(localDailyFile({ version: 1, dailyType: 3, dataValid: kit.zeros(2), body: kit.concatBytes(report, points) }));
  assert.equal(ok.status, 'ok');
  if (ok.status === 'ok') {
    assert.equal(ok.records.length, 3); // 1 报告 + 2 段
    assert.equal(ok.records[0]!.values.friendlyScore, undefined);
  }

  const broken = decodeFitnessFile(
    localDailyFile({ version: 1, dailyType: 3, dataValid: kit.zeros(2), body: kit.concatBytes(report, points, kit.zeros(3)) }),
  );
  assert.equal(broken.status, 'invalid');
  assert.ok(broken.issues.some((issue) => issue.includes('night-sleep-point-length')));
});

test('夜间睡眠：切换点时间非严格递增 / 越界 → invalid', () => {
  const report = nightSleepReportBody(2);
  const nonMonotonic = pieces([[SLEEP_START_TS + 100, 2], [SLEEP_START_TS + 100, 3], [SLEEP_WAKE_TS, 5]]);
  const bad = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 3, dataValid: kit.zeros(2), body: kit.concatBytes(report, nonMonotonic) }));
  assert.equal(bad.status, 'invalid');
  assert.ok(bad.issues.some((issue) => issue.includes('night-sleep-point-order')));

  const outOfRange = pieces([[SLEEP_START_TS, 2], [U32_MAX, 3]]);
  const badTs = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 3, dataValid: kit.zeros(2), body: kit.concatBytes(report, outOfRange) }));
  assert.equal(badTs.status, 'invalid');
  assert.ok(badTs.issues.some((issue) => issue.includes('timestamp-out-of-range')));
});

/** 夜间睡眠切换点列表 → 字节 */
function pieces(points: ReadonlyArray<readonly [number, number]>): Uint8Array {
  return kit.concatBytes(...points.map(([timeSec, state]) => kit.concatBytes(kit.u32le(timeSec), kit.u8(state))));
}

// ---------------------------------------------------------------------------
// ③全天睡眠（doc §7.5）
// ---------------------------------------------------------------------------

test('全天睡眠 v2：报告 + HR/SpO2 嵌套采样块 + 剩余睡眠源数据保留为 unparsed', () => {
  const report = allDaySleepReportBody(2); // 9B
  assert.equal(report.length, 9);
  const tail = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
  const body = kit.concatBytes(
    report,
    // HR 块：sampleUnit=60, count=3, firstRecordTime, values
    kit.i16le(60),
    kit.i16le(3),
    kit.u32le(FILE_TS - 3000),
    Uint8Array.from([60, 62, 58]),
    // SpO2 块：sampleUnit=120, count=2, firstRecordTime, values
    kit.i16le(120),
    kit.i16le(2),
    kit.u32le(FILE_TS - 2000),
    Uint8Array.from([97, 96]),
    tail,
  );
  // v2 位下标：-1=0,0=1,1=2,HR=3,SpO2=4（报告全有效 + 两块存在）
  const file = localDailyFile({ version: 2, dailyType: 7, dataValid: validityWithBits(1, 0, 1, 2, 3, 4), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 3);

  const reportRecord = decoded.records[0]!;
  assert.equal(reportRecord.kind, 'all_day_sleep_report');
  assert.equal(reportRecord.values.isSleepFinish, 1);
  assert.equal(reportRecord.values.sleepFinished, true);
  assert.equal(reportRecord.values.deviceBedTimeSec, FILE_TS - 3600);
  assert.equal(reportRecord.startTs, recommendedUtcSec(FILE_TS - 3600) * 1000);
  assert.equal(reportRecord.endTs, recommendedUtcSec(FILE_TS) * 1000);

  const hr = decoded.records[1]!;
  assert.equal(hr.kind, 'sleep_heart_rate_sample');
  assert.equal(hr.values.sampleUnitRaw, 60);
  assert.equal(hr.values.count, 3);
  assert.equal(hr.values.firstRecordTimeSec, FILE_TS - 3000);
  assert.deepEqual(hr.values.samples, [60, 62, 58]);
  assert.equal(hr.startTs, recommendedUtcSec(FILE_TS - 3000) * 1000);
  assert.equal(hr.rawOffset, 9);
  assert.equal(hr.rawLength, 4 + 4 + 3);
  assert.ok(hr.unsupportedFields?.includes('sampleUnit.unit'));

  const spo2 = decoded.records[2]!;
  assert.equal(spo2.kind, 'sleep_spo2_sample');
  assert.deepEqual(spo2.values.samples, [97, 96]);
  assert.equal(spo2.rawOffset, 9 + 11);

  // 剩余 4B 睡眠源数据必须保留（doc §7.5/§9-6，不吞字节）
  assert.equal(decoded.unparsed?.length, 1);
  const region = decoded.unparsed![0]!;
  assert.equal(region.label, 'allDaySleep.srcData');
  assert.equal(region.length, 4);
  assert.equal(region.hexPrefix, 'deadbeef');
  assert.equal(region.rawOffset, 9 + 11 + 10);
  assert.equal(region.rawOffsetInFile, 9 + region.rawOffset); // v2 dailyType7 validityLen=1 → bodyOffset=9
});

test('全天睡眠 v3：鼾声块每点 float32；未置位的 HR/SpO2 块不存在', () => {
  const report = allDaySleepReportBody(3);
  assert.equal(report.length, 9);
  const snore = kit.concatBytes(
    kit.i16le(30),
    kit.i16le(2),
    kit.u32le(FILE_TS - 1000),
    kit.f32le(1.5),
    kit.f32le(-0.25),
  );
  const file = localDailyFile({ version: 3, dailyType: 8, dataValid: validityWithBits(1, 0, 1, 2, 5), body: kit.concatBytes(report, snore) });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 2); // 报告 + 鼾声块
  assert.equal(decoded.records[1]!.kind, 'sleep_snore_sample');
  assert.deepEqual(decoded.records[1]!.values.samples, [1.5, -0.25]);
  assert.equal(decoded.unparsed, undefined);
  assert.ok(decoded.issues.some((issue) => issue.includes('heartRateSamples')));
});

test('全天睡眠 v1：采样块没有 firstRecordTime → startTs 退化文件头并标记 unsupportedFields', () => {
  const report = allDaySleepReportBody(1);
  const hr = kit.concatBytes(kit.i16le(60), kit.i16le(2), Uint8Array.from([70, 71]));
  const file = localDailyFile({ version: 1, dailyType: 7, dataValid: validityWithBits(1, 0, 1, 2, 3), body: kit.concatBytes(report, hr) });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  const sample = decoded.records[1]!;
  assert.equal(sample.values.firstRecordTimeSec, null);
  assert.equal(sample.startTs, recommendedUtcSec(FILE_TS) * 1000);
  assert.deepEqual(sample.values.samples, [70, 71]);
  assert.ok(sample.unsupportedFields?.includes('firstRecordTimeSec'));
});

test('全天睡眠：采样块 count 越界 → invalid；v6（HRV 宽度未知）→ unsupported', () => {
  const report = allDaySleepReportBody(2);
  const truncated = kit.concatBytes(report, kit.i16le(60), kit.i16le(5), kit.u32le(FILE_TS - 1000), Uint8Array.from([70, 71]));
  const bad = decodeFitnessFile(localDailyFile({ version: 2, dailyType: 7, dataValid: validityWithBits(1, 0, 1, 2, 3), body: truncated }));
  assert.equal(bad.status, 'invalid');
  assert.ok(bad.issues.some((issue) => issue.includes('all-day-sleep-sample-truncated')));

  const v6 = decodeFitnessFile(localDailyFile({ version: 6, dailyType: 7, dataValid: kit.zeros(3), body: allDaySleepReportBody(6) }));
  assert.equal(v6.status, 'unsupported');
  assert.ok(v6.issues.some((issue) => issue.includes('all-day-sleep-hrv-width-unknown')));
});

// ---------------------------------------------------------------------------
// ⑤点测（doc §7.6）
// ---------------------------------------------------------------------------

test('点测 v1：固定长度（心率 1B / 体温 4B 含 /100）', () => {
  const body = kit.concatBytes(
    kit.u32le(FILE_TS),
    kit.u8(1),
    kit.u8(72),
    kit.u32le(FILE_TS + 60),
    kit.u8(4),
    kit.i16le(3650),
    kit.i16le(3700),
  );
  const file = localDailyFile({ version: 1, dailyType: 6, dataValid: kit.zeros(1), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 2);
  const hr = decoded.records[0]!;
  assert.equal(hr.kind, 'manual_measure');
  assert.equal(hr.values.measureType, 1);
  assert.equal(hr.values.measureTypeName, 'heart_rate');
  assert.equal(hr.values.heartRate, 72);
  assert.equal(hr.rawOffset, 0);
  assert.equal(hr.rawLength, 6);
  const temp = decoded.records[1]!;
  assert.equal(temp.values.measureType, 4);
  assert.equal(temp.values.skinTempC, 36.5);
  assert.equal(temp.values.coreTempC, 37);
  assert.equal(temp.rawOffset, 6);
});

test('点测 v2：打包字节低 4 位=类型、高 4 位=长度（血氧 / 血压专用解析）', () => {
  const body = kit.concatBytes(
    kit.u32le(FILE_TS),
    kit.u8((1 << 4) | 2), // 类型 2 血氧，长度 1
    kit.u8(98),
    kit.u32le(FILE_TS + 120),
    kit.u8((6 << 4) | 5), // 类型 5 血压，长度 6
    kit.i16le(120),
    kit.i16le(80),
    kit.u8(72),
    kit.u8(1),
  );
  const file = localDailyFile({ version: 2, dailyType: 6, dataValid: new Uint8Array(0), body });
  const decoded = decodeFitnessFile(file);
  assert.equal(decoded.status, 'ok');
  if (decoded.status !== 'ok') return;
  assert.equal(decoded.records.length, 2);
  assert.equal(decoded.records[0]!.values.spo2, 98);
  assert.equal(decoded.records[1]!.values.measureTypeName, 'blood_pressure');
  assert.equal(decoded.records[1]!.values.systolicRaw, 120);
  assert.equal(decoded.records[1]!.values.diastolicRaw, 80);
  assert.equal(decoded.records[1]!.values.pulse, 72);
  assert.equal(decoded.records[1]!.values.measureState, 1);
  assert.equal(decoded.records[1]!.rawOffset, 6);
});

test('点测：v1 未知 dataType（长度未知）→ invalid；截断 → invalid；v4 → unsupported', () => {
  const unknownType = decodeFitnessFile(
    localDailyFile({ version: 1, dailyType: 6, dataValid: kit.zeros(1), body: kit.concatBytes(kit.u32le(FILE_TS), kit.u8(9), kit.u8(1)) }),
  );
  assert.equal(unknownType.status, 'invalid');
  assert.ok(unknownType.issues.some((issue) => issue.includes('manual-measure-unknown-type-v1')));

  const truncated = decodeFitnessFile(
    localDailyFile({ version: 1, dailyType: 6, dataValid: kit.zeros(1), body: kit.concatBytes(kit.u32le(FILE_TS), kit.u8(5), kit.u8(1), kit.u8(2)) }),
  );
  assert.equal(truncated.status, 'invalid');
  assert.ok(truncated.issues.some((issue) => issue.includes('manual-measure')));

  const v4 = decodeFitnessFile(localDailyFile({ version: 4, dailyType: 6, dataValid: kit.zeros(3), body: kit.zeros(10) }));
  assert.equal(v4.status, 'unsupported');
  assert.ok(v4.issues.some((issue) => issue.includes('unsupported-version')));
});

// ---------------------------------------------------------------------------
// 未确证结构：明确 unsupported（宁可少解）
// ---------------------------------------------------------------------------

test('白天小睡 / 用户档案 / 异常心率 / 体重 / 心电 / 体温 / ECG 分支 → unsupported', () => {
  const cases: Array<{ dailyType: number; version: number; validityLen: number; code: string }> = [
    { dailyType: 2, version: 1, validityLen: 1, code: 'daytime-sleep-layout-unconfirmed' },
    { dailyType: 5, version: 1, validityLen: 2, code: 'user-profile-unsupported' },
    { dailyType: 9, version: 1, validityLen: 0, code: 'abnormal-heart-rate-unsupported' },
    { dailyType: 10, version: 1, validityLen: 2, code: 'weight-unsupported' },
    { dailyType: 11, version: 1, validityLen: 1, code: 'ecg-measure-unsupported' },
    { dailyType: 12, version: 1, validityLen: 0, code: 'temperature-unsupported' },
    { dailyType: 31, version: 1, validityLen: 1, code: 'ecg-report-default-unsupported' },
  ];
  for (const testCase of cases) {
    const file = localDailyFile({
      version: testCase.version,
      dailyType: testCase.dailyType,
      dataValid: kit.zeros(testCase.validityLen),
      body: kit.zeros(8),
    });
    const decoded = decodeFitnessFile(file);
    assert.equal(decoded.status, 'unsupported', `dailyType=${testCase.dailyType} 应 unsupported`);
    assert.equal(decoded.records.length, 0);
    assert.ok(
      decoded.issues.some((issue) => issue.includes(testCase.code)),
      `dailyType=${testCase.dailyType} 期望 issue 含 ${testCase.code}，实际：${decoded.issues.join(' | ')}`,
    );
  }
});
