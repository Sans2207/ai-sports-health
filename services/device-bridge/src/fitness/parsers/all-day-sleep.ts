/**
 * ③全天睡眠 `AllDaySleepParser`（dailyType=7/8，doc §7.5）。
 *
 * body = **报告记录** + **若干嵌套采样块** + **一段未解析的睡眠源数据**：
 *  - 报告字段/宽度/最低 version 见 doc §7.5 表（v1=9B，v4=10B，v5=27B）；
 *  - 嵌套采样块（`parseSleepAssistInfo`）：
 *      int16 sampleUnit + int16 recordCount + (version>=2 ? uint32 firstRecordTime) + value[count]
 *    HR/SpO2 每点 1B，鼾声每点 float32(4B)；
 *  - **只有 data_valid 对应位为真的块才存在**（doc §7.5）；块顺序 = 文档表格顺序；
 *  - 剩余字节是设备侧睡眠分期源数据（APK 只拆分不解析，doc §9-6）→ 作为 unparsed 原样保留，
 *    绝不吞掉（doc §8.7）。
 *
 * 未确证项：
 *  - 块的位序假设 = 文档表格顺序（doc 只写"对应位为真"，没有给位下标；§9-5）；
 *  - `sampleUnit` 单位未知（doc §9-8）→ 只输出原始值，不换算采样间隔；
 *  - v6 起含 HRV 采样块，**值宽度未确证** → 整个版本判 unsupported（宁可不解，doc §7.5/§9-5）。
 */

import { failInvalid, failUnsupported } from '../errors.ts';
import { readF32LE, readI16LE, readU32LE, readU8 } from '../bytes.ts';
import { assertTimestampSec, convertFileTimeSec, makeRecordBase, optionalTimestampSec } from '../time.ts';
import { fieldSlotIndex, invalidFieldsByValidity, makeUnparsedRegion } from './common.ts';
import type { VersionedField } from './common.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, NormalizedRecord, ParserOutput, RecordKind, RecordValue } from '../types.ts';

type SampleBlockKind = 'hr' | 'spo2' | 'snore' | 'hrv';

interface AllDaySleepSlot extends VersionedField {
  type: number;
  /** 报告字段的固定宽度；块占位（type3/4/5/11）为 0 */
  width: number;
  kind: 'report' | 'block';
  /** 报告字段读取方式 */
  read?: 'u8' | 'u32';
  block?: SampleBlockKind;
}

/**
 * doc §7.5 `dataTypeArray`：报告字段与块占位按表格顺序排列。
 * 位序假设：位下标 = 该顺序里"version 适用"的槽位序号（doc §6 的版本占位规则）。
 */
const ALL_DAY_SLEEP_SLOTS: readonly AllDaySleepSlot[] = [
  { type: -1, width: 1, minVersion: 1, name: 'isSleepFinish', kind: 'report', read: 'u8' },
  { type: 0, width: 4, minVersion: 1, name: 'deviceBedTimeSec', kind: 'report', read: 'u32' },
  { type: 1, width: 4, minVersion: 1, name: 'deviceWakeupTimeSec', kind: 'report', read: 'u32' },
  { type: 2, width: 1, minVersion: 4, name: 'sleepQuality', kind: 'report', read: 'u8' },
  { type: 6, width: 1, minVersion: 5, name: 'sleepEfficiency', kind: 'report', read: 'u8' },
  { type: 7, width: 4, minVersion: 5, name: 'entrySleepDurationRaw', kind: 'report', read: 'u32' },
  { type: 8, width: 4, minVersion: 5, name: 'linBedDurationRaw', kind: 'report', read: 'u32' },
  { type: 9, width: 4, minVersion: 5, name: 'goBedTimeSec', kind: 'report', read: 'u32' },
  { type: 10, width: 4, minVersion: 5, name: 'leaveBedTimeSec', kind: 'report', read: 'u32' },
  { type: 3, width: 0, minVersion: 1, name: 'heartRateSamples', kind: 'block', block: 'hr' },
  { type: 4, width: 0, minVersion: 1, name: 'spo2Samples', kind: 'block', block: 'spo2' },
  { type: 5, width: 0, minVersion: 3, name: 'snoreSamples', kind: 'block', block: 'snore' },
  { type: 11, width: 0, minVersion: 6, name: 'hrvSamples', kind: 'block', block: 'hrv' },
];

const SAMPLE_VALUE_SIZE: Readonly<Record<SampleBlockKind, number>> = {
  hr: 1,
  spo2: 1,
  snore: 4,
  // HRV 值宽度文档未给（doc §7.5 只写"HRV 采样块"），不猜：v6 整个版本判 unsupported
  hrv: -1,
};

const SAMPLE_RECORD_KIND: Readonly<Record<SampleBlockKind, RecordKind>> = {
  hr: 'sleep_heart_rate_sample',
  spo2: 'sleep_spo2_sample',
  snore: 'sleep_snore_sample',
  hrv: 'sleep_heart_rate_sample', // 不会走到（v6 unsupported）
};

const SAMPLE_BLOCK_LABEL: Readonly<Record<SampleBlockKind, string>> = {
  hr: '心率',
  spo2: '血氧',
  snore: '鼾声',
  hrv: 'HRV',
};

/** 该 version 下报告记录（不含块）的字节数 */
export function allDaySleepReportLength(version: number): number {
  let length = 0;
  for (const slot of ALL_DAY_SLEEP_SLOTS) {
    if (slot.kind !== 'report') continue;
    if (version >= slot.minVersion) length += slot.width;
  }
  return length;
}

export function parseAllDaySleep(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  const version = header.formatVersion;
  if (version >= 6) {
    failUnsupported(
      'all-day-sleep-hrv-width-unknown',
      `全天睡眠 v${String(version)} 含 HRV 采样块（type11，minVersion=6），但 doc §7.5 未给出 HRV 每个采样的值宽度，无法安全切分 body，判 unsupported（宁可不解）`,
    );
  }
  const body = header.body;
  if (body.length === 0) {
    failInvalid('empty-body', '全天睡眠：body 为空（连报告记录都没有），按截断处理');
  }

  const reportLength = allDaySleepReportLength(version);
  if (body.length < reportLength) {
    failInvalid(
      'all-day-sleep-report-truncated',
      `全天睡眠报告应为 ${String(reportLength)}B（v${String(version)}），body 只有 ${String(body.length)}B，截断整条拒收`,
    );
  }

  const issues: string[] = [];
  const unparsed: ParserOutput['unparsed'] = [];
  const records: NormalizedRecord[] = [];

  // ---- 报告记录 ----
  const reportValues: Record<string, RecordValue> = {};
  let offset = 0;
  for (const slot of ALL_DAY_SLEEP_SLOTS) {
    if (slot.kind !== 'report' || version < slot.minVersion) continue;
    if (slot.read === 'u8') {
      reportValues[slot.name] = readU8(body, offset, `全天睡眠报告 ${slot.name}`);
    } else {
      reportValues[slot.name] = readU32LE(body, offset, `全天睡眠报告 ${slot.name}`);
    }
    offset += slot.width;
  }
  const isSleepFinish = reportValues.isSleepFinish;
  reportValues.sleepFinished = isSleepFinish === 1;

  const bedTimeSec = optionalTimestampSec(
    typeof reportValues.deviceBedTimeSec === 'number' ? reportValues.deviceBedTimeSec : 0,
    '全天睡眠 deviceBedTime(type0)',
  );
  const wakeupTimeSec = optionalTimestampSec(
    typeof reportValues.deviceWakeupTimeSec === 'number' ? reportValues.deviceWakeupTimeSec : 0,
    '全天睡眠 deviceWakeupTime(type1)',
  );
  if (bedTimeSec !== undefined) reportValues.deviceBedTimeTs = convertFileTimeSec(bedTimeSec, header.tzIn15Min, ctx).startTs;
  if (wakeupTimeSec !== undefined) reportValues.deviceWakeupTimeTs = convertFileTimeSec(wakeupTimeSec, header.tzIn15Min, ctx).startTs;
  for (const optionalSecName of ['goBedTimeSec', 'leaveBedTimeSec'] as const) {
    const raw = reportValues[optionalSecName];
    if (typeof raw === 'number' && raw !== 0) {
      const checked = assertTimestampSec(raw, `全天睡眠 ${optionalSecName}`);
      reportValues[`${optionalSecName.replace(/Sec$/, '')}Ts`] = convertFileTimeSec(checked, header.tzIn15Min, ctx).startTs;
    }
  }

  const reportRecord = makeRecordBase({
    kind: 'all_day_sleep_report',
    container: header,
    ctx,
    rawFileTsSec: bedTimeSec ?? header.timestampSec,
    rawOffset: 0,
    rawLength: reportLength,
    values: reportValues,
  });
  if (wakeupTimeSec !== undefined) reportRecord.endTs = convertFileTimeSec(wakeupTimeSec, header.tzIn15Min, ctx).startTs;
  const invalidReportFields = invalidFieldsByValidity(header, ALL_DAY_SLEEP_SLOTS);
  if (invalidReportFields.length > 0) reportRecord.invalidFields = invalidReportFields;
  records.push(reportRecord);

  // ---- 嵌套采样块（只有 data_valid 对应位为真才存在，doc §7.5） ----
  let blockOffset = reportLength;
  for (const slot of ALL_DAY_SLEEP_SLOTS) {
    if (slot.kind !== 'block' || version < slot.minVersion || slot.block === undefined) continue;
    const slotIndex = fieldSlotIndex(ALL_DAY_SLEEP_SLOTS, version, slot.name);
    if (slotIndex === undefined) {
      failInvalid('all-day-sleep-slot', `全天睡眠块 ${slot.name} 找不到位下标（实现错误）`);
    }
    const present = ((): boolean => {
      // 位语义：dataValid[slot/8] & (1 << (7 - slot%8))，doc §6
      const byte = header.dataValid[slotIndex >> 3];
      if (byte === undefined) return false;
      return (byte & (1 << (7 - (slotIndex & 7)))) !== 0;
    })();
    if (!present) {
      issues.push(`全天睡眠块 ${slot.name}（type${String(slot.type)}，${SAMPLE_BLOCK_LABEL[slot.block]}）的 data_valid 位为 0，视为不存在`);
      continue;
    }

    const block = slot.block;
    const valueSize = SAMPLE_VALUE_SIZE[block];
    if (valueSize < 0) {
      failUnsupported(
        'all-day-sleep-hrv-width-unknown',
        `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} 采样块（type${String(slot.type)}）的值宽度未确证（doc §7.5/§9-5），无法切分，判 unsupported`,
      );
    }
    const blockStart = blockOffset;
    const sampleUnitRaw = readI16LE(body, blockOffset, `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} sampleUnit`);
    const count = readI16LE(body, blockOffset + 2, `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} recordCount`);
    blockOffset += 4;
    if (count < 0) {
      failInvalid(
        'all-day-sleep-sample-count',
        `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} recordCount=${String(count)} 为负，结构错误`,
      );
    }
    let firstRecordTimeSec: number | undefined;
    if (version >= 2) {
      firstRecordTimeSec = assertTimestampSec(
        readU32LE(body, blockOffset, `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} firstRecordTime`),
        `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} firstRecordTime`,
      );
      blockOffset += 4;
    } else {
      issues.push(
        `全天睡眠 v1 的 ${SAMPLE_BLOCK_LABEL[block]} 采样块没有 firstRecordTime（doc §7.5：仅 version>=2 才有），采样起点未知，startTs 退化为文件头时间戳（未验证，§9-8）`,
      );
    }
    const valuesByteLength = count * valueSize;
    if (blockOffset + valuesByteLength > body.length) {
      failInvalid(
        'all-day-sleep-sample-truncated',
        `全天睡眠 ${SAMPLE_BLOCK_LABEL[block]} 采样块需要 ${String(count)}×${String(valueSize)}=${String(valuesByteLength)}B 值，body 只剩 ${String(body.length - blockOffset)}B，截断整条拒收`,
      );
    }
    const samples: number[] = [];
    for (let index = 0; index < count; index++) {
      const valueOffset = blockOffset + index * valueSize;
      if (valueSize === 1) {
        samples.push(readU8(body, valueOffset, `${SAMPLE_BLOCK_LABEL[block]} 采样值[${String(index)}]`));
      } else {
        const sample = readF32LE(body, valueOffset, `${SAMPLE_BLOCK_LABEL[block]} 采样值[${String(index)}]`);
        if (!Number.isFinite(sample)) {
          failInvalid(
            'all-day-sleep-sample-non-finite',
            `${SAMPLE_BLOCK_LABEL[block]} 采样值[${String(index)}] 不是有限 float32（${String(sample)}），按损坏拒收`,
          );
        }
        samples.push(sample);
      }
    }
    blockOffset += valuesByteLength;

    const blockValues: Record<string, RecordValue> = {
      sampleUnitRaw,
      count,
      firstRecordTimeSec: firstRecordTimeSec ?? null,
      samples,
    };
    const sampleRecord = makeRecordBase({
      kind: SAMPLE_RECORD_KIND[block],
      container: header,
      ctx,
      rawFileTsSec: firstRecordTimeSec ?? header.timestampSec,
      rawOffset: blockStart,
      rawLength: blockOffset - blockStart,
      values: blockValues,
    });
    sampleRecord.unsupportedFields = ['sampleUnit.unit'];
    if (firstRecordTimeSec === undefined) sampleRecord.unsupportedFields.push('firstRecordTimeSec');
    sampleRecord.issues = [
      `sampleUnit（${String(sampleUnitRaw)}）单位未确证（doc §9-8），因此只保留原始采样数组，不推算每个点的时间`,
    ];
    records.push(sampleRecord);
  }

  // ---- 剩余字节：睡眠分期源数据，保留原始字节（doc §7.5/§9-6） ----
  const tailLength = body.length - blockOffset;
  if (tailLength > 0) {
    unparsed.push(makeUnparsedRegion(header, 'allDaySleep.srcData', blockOffset, tailLength));
    issues.push(
      `保留 ${String(tailLength)}B 未解析的睡眠分期源数据（doc §9-6：APK 只存不算，格式未公开），偏移 ${String(header.dataStart + blockOffset)}B，hex 见 unparsed`,
    );
  }

  if (version >= 2) {
    issues.push('全天睡眠嵌套块的位序假设为文档表格顺序，尚未真机核对（doc §7.5/§9-5）');
  }

  return { records, issues, unparsed };
}
