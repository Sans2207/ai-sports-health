/**
 * 文件时间戳 → 记录时间（epoch ms / UTC 秒 / 展示本地墙钟）。
 *
 * doc §4 的结论：时间戳单位**秒**、时区单位 **15 分钟**；但两个换算方向互相矛盾：
 *  - 睡眠路径 `sleepSegmentToDBTime`：`值 + (当前时区秒 - 文件时区秒)`；
 *  - 运动路径 `getCurTzDiffInSec`：把 `(文件时区 - 当前时区)` 加到 recordStartTime 上（反方向）。
 * 文档明确要求"换算做成可配置 ctx，不要写死"（§4 / §9-4），所以这里给两种模式：
 *
 *  - `recommended`（默认）：`utcEpochSec = fileTs - tzIn15Min*900`
 *    —— 以"文件里存的是设备本地墙钟 epoch"为前提，与睡眠路径自洽；
 *  - `file-epoch`：`utcEpochSec = fileTs`（直接当 UTC epoch，对应运动路径的反方向）。
 *
 * 两种方向都**未定稿**，真机样本到了要按 §9-4 验收后再决定默认值。
 */

import { failInvalid } from './errors.ts';
import type { DecodeContext, NormalizedRecord, RecordKind, RecordValue, FitnessLocalId } from './types.ts';
import { MAX_FILE_TIMESTAMP_SEC, MIN_FILE_TIMESTAMP_SEC } from './types.ts';

/** 时间戳窗口校验（秒）：u32 上限 / 明显损坏的 0 都会被拒收 */
export function assertTimestampSec(value: number, label: string): number {
  if (!Number.isInteger(value) || value < MIN_FILE_TIMESTAMP_SEC || value > MAX_FILE_TIMESTAMP_SEC) {
    failInvalid(
      'timestamp-out-of-range',
      `${label} 越界：${String(value)} 不在合理窗口 [${String(MIN_FILE_TIMESTAMP_SEC)}, ${String(MAX_FILE_TIMESTAMP_SEC)}] 秒内（doc §10.7 要求覆盖 u32 上限）`,
    );
  }
  return value;
}

/** 可选时间戳字段（0 表示"未设置"）：0 → undefined；非 0 则做窗口校验并换算 */
export function optionalTimestampSec(value: number, label: string): number | undefined {
  if (value === 0) return undefined;
  return assertTimestampSec(value, label);
}

export interface ConvertedTime {
  /** epoch 毫秒（换算模式见文件头注释） */
  startTs: number;
  /** 换算后的 UTC epoch 秒 */
  timestampUtcSec: number;
  /** 展示时区偏移（分钟） */
  displayTzOffsetMin: number;
  /** 仅在调用方显式给 ctx.tzOffsetMin 时输出；展示用的本地墙钟 epoch 毫秒 */
  localEpochMs?: number;
}

/** 把文件时间戳（秒）换算成记录用的时间 */
export function convertFileTimeSec(fileTsSec: number, tzIn15Min: number, ctx: DecodeContext): ConvertedTime {
  const tzSec = tzIn15Min * 900;
  const utcSec = ctx.timestampMode === 'file-epoch' ? fileTsSec : fileTsSec - tzSec;
  const displayTzOffsetMin = ctx.tzOffsetMin ?? tzIn15Min * 15;
  const converted: ConvertedTime = {
    startTs: utcSec * 1000,
    timestampUtcSec: utcSec,
    displayTzOffsetMin,
  };
  if (ctx.tzOffsetMin !== undefined) {
    converted.localEpochMs = (utcSec + ctx.tzOffsetMin * 60) * 1000;
  }
  return converted;
}

/** 一条记录的公用地基（sourceId/rawOffset/时间字段），由各解析器补齐 kind/values/endTs */
export function makeRecordBase(input: {
  kind: RecordKind;
  container: { localId: FitnessLocalId; dataType: 0 | 1; dailyType?: number; sportType?: number; fileType: number };
  ctx: DecodeContext;
  /** 记录自己的原始文件时间戳（秒） */
  rawFileTsSec: number;
  rawOffset: number;
  rawLength: number;
  values: Record<string, RecordValue>;
  endTs?: number;
}): NormalizedRecord {
  const time = convertFileTimeSec(input.rawFileTsSec, input.container.localId.tzIn15Min, input.ctx);
  const record: NormalizedRecord = {
    kind: input.kind,
    startTs: time.startTs,
    tzIn15Min: input.container.localId.tzIn15Min,
    timestampUtcSec: time.timestampUtcSec,
    rawFileTsSec: input.rawFileTsSec,
    displayTzOffsetMin: time.displayTzOffsetMin,
    values: input.values,
    sourceId: input.container.localId,
    sourceIdByte: input.container.localId.typeByte,
    rawOffset: input.rawOffset,
    rawLength: input.rawLength,
  };
  if (time.localEpochMs !== undefined) record.localEpochMs = time.localEpochMs;
  if (input.endTs !== undefined) record.endTs = input.endTs;
  return record;
}
