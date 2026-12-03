/**
 * ④日汇总 `DailyReportParser`（dailyType=0, fileType=1，doc §7.2）。
 *
 * body = **单条记录**，字段顺序/宽度/最低 version 全部来自 doc §7.2 的
 * `reportDataTypeArray` 表。字段是否占位由 version 决定（minVersion <= version）；
 * OneDimen 语义：`data_valid` 位为 0 只代表"值不可信"，不改变字节数（doc §6）。
 *
 * 未确证项（doc §9-5）：字段单位/量纲没有逐项核对；带时间戳含义的字段（最高/最低心率时间、
 * 血氧时间）先按原始秒输出（`*Sec`），能落进时间窗口的再给换算后的 epoch 毫秒。
 * validStand 是 24 小时站立位图（3B），但位图字节序未确证 → 只输出原始 hex，不猜语义。
 */

import { failInvalid } from '../errors.ts';
import { readU16LE, readU24LE, readU32LE, readU8, toHexPrefix } from '../bytes.ts';
import { convertFileTimeSec, makeRecordBase } from '../time.ts';
import { invalidFieldsByValidity } from './common.ts';
import type { VersionedField } from './common.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, NormalizedRecord, ParserOutput, RecordValue } from '../types.ts';
import { MAX_FILE_TIMESTAMP_SEC, MIN_FILE_TIMESTAMP_SEC } from '../types.ts';

interface ReportField extends VersionedField {
  type: number;
  width: 1 | 2 | 3 | 4;
  /** 读取方式；3B 只用于 validStand 位图 */
  read: 'u8' | 'u16' | 'u32' | 'u24hex';
}

/** doc §7.2 `reportDataTypeArray`：type / 宽度 / 最低 version / 含义 */
const DAILY_REPORT_FIELDS: readonly ReportField[] = [
  { type: 0, width: 4, minVersion: 1, name: 'steps', read: 'u32' },
  { type: 1, width: 2, minVersion: 1, name: 'caloriesRaw', read: 'u16' },
  { type: 2, width: 1, minVersion: 1, name: 'currentHeartRate', read: 'u8' },
  { type: 3, width: 1, minVersion: 1, name: 'restingHeartRate', read: 'u8' },
  { type: 4, width: 1, minVersion: 1, name: 'maxHeartRate', read: 'u8' },
  { type: 5, width: 4, minVersion: 1, name: 'maxHeartRateTimeSec', read: 'u32' },
  { type: 6, width: 1, minVersion: 1, name: 'minHeartRate', read: 'u8' },
  { type: 7, width: 4, minVersion: 1, name: 'minHeartRateTimeSec', read: 'u32' },
  { type: 8, width: 1, minVersion: 1, name: 'averageHeartRate', read: 'u8' },
  { type: 9, width: 1, minVersion: 1, name: 'averageStress', read: 'u8' },
  { type: 10, width: 1, minVersion: 1, name: 'maxStress', read: 'u8' },
  { type: 11, width: 1, minVersion: 1, name: 'minStress', read: 'u8' },
  { type: 12, width: 3, minVersion: 1, name: 'validStandRawHex', read: 'u24hex' },
  { type: 13, width: 2, minVersion: 2, name: 'totalCaloriesRaw', read: 'u16' },
  { type: 14, width: 2, minVersion: 2, name: 'recoveryTimeRaw', read: 'u16' },
  { type: 15, width: 1, minVersion: 3, name: 'currentSpo2', read: 'u8' },
  { type: 16, width: 1, minVersion: 3, name: 'maxSpo2', read: 'u8' },
  { type: 17, width: 4, minVersion: 3, name: 'maxSpo2TimeSec', read: 'u32' },
  { type: 18, width: 1, minVersion: 3, name: 'minSpo2', read: 'u8' },
  { type: 19, width: 4, minVersion: 3, name: 'minSpo2TimeSec', read: 'u32' },
  { type: 20, width: 1, minVersion: 3, name: 'averageSpo2', read: 'u8' },
  { type: 21, width: 2, minVersion: 4, name: 'dailyTrainingLoadRaw', read: 'u16' },
  { type: 22, width: 2, minVersion: 4, name: 'weeklyTrainingLoadRaw', read: 'u16' },
  { type: 23, width: 1, minVersion: 4, name: 'trainingLoadLevel', read: 'u8' },
  { type: 24, width: 1, minVersion: 5, name: 'lowIntensityVitalityRaw', read: 'u8' },
  { type: 25, width: 1, minVersion: 5, name: 'mediumIntensityVitalityRaw', read: 'u8' },
  { type: 26, width: 1, minVersion: 5, name: 'highIntensityVitalityRaw', read: 'u8' },
  { type: 27, width: 2, minVersion: 5, name: 'sevenDayVitalityRaw', read: 'u16' },
  { type: 28, width: 1, minVersion: 5, name: 'recommendedActivityType', read: 'u8' },
  { type: 29, width: 1, minVersion: 5, name: 'recommendedActivityDurationRaw', read: 'u8' },
  { type: 30, width: 2, minVersion: 6, name: 'fitnessStateRaw', read: 'u16' },
  { type: 31, width: 2, minVersion: 6, name: 'fitnessLevelRaw', read: 'u16' },
  { type: 32, width: 2, minVersion: 6, name: 'fatigueLevelRaw', read: 'u16' },
  { type: 33, width: 2, minVersion: 6, name: 'physiologicalStressRaw', read: 'u16' },
];

/** 该 version 下日汇总记录应有的字节数（字段宽度之和） */
export function dailyReportRecordLength(version: number): number {
  let length = 0;
  for (const field of DAILY_REPORT_FIELDS) {
    if (version >= field.minVersion) length += field.width;
  }
  return length;
}

export function parseDailyReport(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  const version = header.formatVersion;
  const body = header.body;
  const expectedLength = dailyReportRecordLength(version);
  if (body.length !== expectedLength) {
    failInvalid(
      'daily-report-length',
      `日汇总 v${String(version)} 记录应为 ${String(expectedLength)}B，实际 body=${String(body.length)}B（doc §7.2 body=单条记录；长度不符/截断整条拒收）`,
    );
  }

  const values: Record<string, RecordValue> = { reportFieldsVersion: version };
  let offset = 0;
  for (const field of DAILY_REPORT_FIELDS) {
    if (version < field.minVersion) continue;
    let value: RecordValue;
    switch (field.read) {
      case 'u8':
        value = readU8(body, offset, `日汇总字段 type${String(field.type)} ${field.name}`);
        break;
      case 'u16':
        value = readU16LE(body, offset, `日汇总字段 type${String(field.type)} ${field.name}`);
        break;
      case 'u32':
        value = readU32LE(body, offset, `日汇总字段 type${String(field.type)} ${field.name}`);
        break;
      case 'u24hex': {
        // 读出来只为边界检查/保留原始位图；语义（字节序/位含义）未确证，不猜
        const raw = readU24LE(body, offset, `日汇总字段 type${String(field.type)} ${field.name}`);
        value = toHexPrefix(
          Uint8Array.from([raw & 0xff, (raw >>> 8) & 0xff, (raw >>> 16) & 0xff]),
          3,
        ).hexPrefix;
        break;
      }
      default:
        failInvalid('daily-report-field', `日汇总字段 ${field.name} 的读取方式未知`);
    }
    values[field.name] = value;
    offset += field.width;
  }

  // 时间戳含义的字段：原始秒已在 values 里；能落进窗口的补一个换算后的 epoch 毫秒
  const timeFields: ReadonlyArray<{ secKey: string; tsKey: string }> = [
    { secKey: 'maxHeartRateTimeSec', tsKey: 'maxHeartRateTs' },
    { secKey: 'minHeartRateTimeSec', tsKey: 'minHeartRateTs' },
    { secKey: 'maxSpo2TimeSec', tsKey: 'maxSpo2Ts' },
    { secKey: 'minSpo2TimeSec', tsKey: 'minSpo2Ts' },
  ];
  for (const { secKey, tsKey } of timeFields) {
    const sec = values[secKey];
    if (typeof sec === 'number' && sec >= MIN_FILE_TIMESTAMP_SEC && sec <= MAX_FILE_TIMESTAMP_SEC) {
      values[tsKey] = convertFileTimeSec(sec, header.tzIn15Min, ctx).startTs;
    } else {
      values[tsKey] = null;
    }
  }

  const record = makeRecordBase({
    kind: 'daily_report',
    container: header,
    ctx,
    rawFileTsSec: header.timestampSec,
    rawOffset: 0,
    rawLength: body.length,
    values,
  });
  const invalid = invalidFieldsByValidity(header, DAILY_REPORT_FIELDS);
  if (invalid.length > 0) record.invalidFields = invalid;
  const issues = [
    '日汇总字段单位/量纲未在文档逐项确证（§9-5）；validStandRawHex 是 3 字节站立位图原始 hex，字节序未确证',
  ];
  record.issues = issues;

  return { records: [record], issues, unparsed: [] };
}
