/**
 * ①日记录 `DailyRecordParser`（dailyType=0, fileType=0，doc §7.1）。
 *
 * 已确证的边界（不要外推）：
 *  - body = 连续记录，**每条 60 秒**，起始 = 头部时间戳向下取整到分钟，最多 1440 条；
 *    没有条数字段，靠 `bodyLen / recordLen` 推断，**除不尽整条拒收**（doc §7.1/§8.5）；
 *  - 版本 `< 2` 的 v1 字段表**未逐位展开**（doc §9-5），一律 unsupported，不猜；
 *  - v2/v3 记录长 13B（动态字段 type16 存在时 14B）；v4+ 再加 4B（type17/18 各 2B）→ 17/18B。
 *    动态字段的"存在"由 data_valid 对应位决定（槽位下标按 doc §7.1 表顺序，见下）；
 *  - 只逐位核对过 v2 表前 3 槽；其余槽位的宽度/位置来自表格，**单位/语义尚未真机核对**（§9-5）。
 *
 * 位分配（doc §7.1 v2 表）：
 *   槽0 u16LE：bits0..13 steps(14bit)；bit14 includeAbHr；bit15 未用
 *   槽1 u8   ：bits6..7 activityType；bits0..5 calories
 *   槽2 u8   ：bits5..7 activityHILevel；bits0..4 sportType
 *   槽3 u16  ：distance（原始值）
 *   槽4 u8   ：heart rate
 *   槽5 u8   ：energy（原始值）
 *   槽6 u16  ：bits10..15 sleepMode；bits8..9 energyState；bits0..7 energyStateValue（最高位符号）
 *   槽7 u8   ：totalCal（原始值）
 *   槽8 u8   ：血氧
 *   槽9 u8   ：压力
 *   槽10 动态：type16 异常前心率（存在时 +1B）
 *   槽11 u16 ：v4+ 光感值；槽12 u16：v4+ bodyMomentum
 */

import { failInvalid, failUnsupported } from '../errors.ts';
import { readU8, readU16LE, validityBit } from '../bytes.ts';
import { assertTimestampSec, makeRecordBase } from '../time.ts';
import { requireNonEmptyBody } from './common.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, NormalizedRecord, ParserOutput, RecordValue } from '../types.ts';

/**
 * 动态字段 type16（异常前心率）在 `data_valid` 里的下标。
 * 假设：位序 = doc §7.1 表里的槽位顺序（槽 0..9 在 v2 下都适用，动态槽排第 11 个 → 下标 10）。
 * 文档没有逐位核对（§9-5），所以下方用"位 + 长度整除"双保险，并对降级给出 issue。
 */
export const DAILY_ACTIVITY_DYNAMIC_SLOT = 10;

/** 每条日记录覆盖 60 秒（doc §7.1） */
export const DAILY_RECORD_INTERVAL_SEC = 60;

/** 单文件最多 1440 条（doc §7.1） */
export const DAILY_RECORD_MAX_COUNT = 1440;

export function parseDailyRecord(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  const version = header.formatVersion;
  if (version < 2) {
    failUnsupported(
      'daily-record-v1-unsupported',
      `日记录 v${String(version)} 字段表未逐位展开（doc §7.1/§9-5），不尝试解码`,
    );
  }
  requireNonEmptyBody(header, '日记录（dailyType=0 fileType=0）');

  const body = header.body;
  const dynamicByValidity = validityBit(header.dataValid, DAILY_ACTIVITY_DYNAMIC_SLOT);
  const baseLength = version >= 4 ? 17 : 13;
  // 先按 data_valid 位选长度；若它不能整除 body，再试另一种（真机位序/位语义与本假设不符时的降级路径）
  const candidates = dynamicByValidity ? [baseLength + 1, baseLength] : [baseLength, baseLength + 1];
  let recordLength: number | undefined;
  for (const candidate of candidates) {
    if (candidate > 0 && body.length % candidate === 0 && body.length / candidate <= DAILY_RECORD_MAX_COUNT) {
      recordLength = candidate;
      break;
    }
  }
  if (recordLength === undefined) {
    failInvalid(
      'daily-record-length',
      `日记录 body=${String(body.length)}B 不能被候选记录长度 ${candidates.join('/')}B 整除（或条数超过 ${String(DAILY_RECORD_MAX_COUNT)}），除不尽整条拒收（doc §8.5）`,
    );
  }
  const dynamicFieldPresent = recordLength === baseLength + 1;

  const issues: string[] = [
    '日记录字段单位/语义按 doc §7.1 表，仅 v2 前 3 槽逐位核对过，其余未真机验证（§9-5）；Raw 结尾的字段是原始整数',
  ];
  if (dynamicFieldPresent !== dynamicByValidity) {
    issues.push(
      `data_valid 第 ${String(DAILY_ACTIVITY_DYNAMIC_SLOT)} 位（动态 type16）与记录长度不吻合：按能整除 body 的 ${String(recordLength)}B 解析，真机需核对位序（§9-5）`,
    );
  }

  const recordCount = body.length / recordLength;
  const startFileSec = Math.floor(header.timestampSec / DAILY_RECORD_INTERVAL_SEC) * DAILY_RECORD_INTERVAL_SEC;
  const records: NormalizedRecord[] = [];

  for (let index = 0; index < recordCount; index++) {
    const rawOffset = index * recordLength;
    const fileTsSec = assertTimestampSec(
      startFileSec + index * DAILY_RECORD_INTERVAL_SEC,
      `日记录第 ${String(index)} 条时间戳`,
    );
    const slot0 = readU16LE(body, rawOffset, '日记录槽0（步数/异常心率位）');
    const slot1 = readU8(body, rawOffset + 2, '日记录槽1（活动类型/卡路里）');
    const slot2 = readU8(body, rawOffset + 3, '日记录槽2（活动强度/运动类型）');
    const slot6 = readU16LE(body, rawOffset + 8, '日记录槽6（睡眠/能量状态）');

    const values: Record<string, RecordValue> = {
      recordIndex: index,
      steps: slot0 & 0x3fff,
      includeAbnormalHeartRate: (slot0 & 0x4000) !== 0,
      reservedBit15: (slot0 & 0x8000) !== 0,
      activityType: (slot1 >>> 6) & 0x03,
      caloriesRaw: slot1 & 0x3f,
      activityHILevel: (slot2 >>> 5) & 0x07,
      sportType: slot2 & 0x1f,
      distanceRaw: readU16LE(body, rawOffset + 4, '日记录槽3（距离）'),
      heartRate: readU8(body, rawOffset + 6, '日记录槽4（心率）'),
      energyRaw: readU8(body, rawOffset + 7, '日记录槽5（energy）'),
      sleepMode: (slot6 >>> 10) & 0x3f,
      energyState: (slot6 >>> 8) & 0x03,
      // 最高位为符号（doc §7.1 槽6）：按 int8 语义给出有符号值，同时保留原始 u8
      energyStateValueSigned: (slot6 & 0x80) !== 0 ? (slot6 & 0xff) - 0x100 : slot6 & 0xff,
      energyStateValueRaw: slot6 & 0xff,
      totalCalRaw: readU8(body, rawOffset + 10, '日记录槽7（totalCal）'),
      spo2: readU8(body, rawOffset + 11, '日记录槽8（血氧）'),
      stress: readU8(body, rawOffset + 12, '日记录槽9（压力）'),
    };

    if (dynamicFieldPresent) {
      values.preAbnormalHeartRate = readU8(body, rawOffset + 13, '日记录槽10（异常前心率 type16）');
    }
    if (version >= 4) {
      const v4Offset = rawOffset + 13 + (dynamicFieldPresent ? 1 : 0);
      values.lightSensorRaw = readU16LE(body, v4Offset, '日记录槽11（光感值 type17，v4+）');
      values.bodyMomentumRaw = readU16LE(body, v4Offset + 2, '日记录槽12（bodyMomentum type18，v4+）');
    }

    const record = makeRecordBase({
      kind: 'daily_activity',
      container: header,
      ctx,
      rawFileTsSec: fileTsSec,
      rawOffset,
      rawLength: recordLength,
      values,
      endTs: undefined,
    });
    // 每条覆盖 60 秒（doc §7.1），记录间隔有明确代码依据
    record.endTs = record.startTs + DAILY_RECORD_INTERVAL_SEC * 1000;
    records.push(record);
  }

  return { records, issues, unparsed: [] };
}
