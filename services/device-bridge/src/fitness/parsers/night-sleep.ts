/**
 * ②夜间睡眠 `NightSleepParser`（dailyType=3，doc §7.3）。
 *
 * body = **报告记录（单条）** + **状态切换点列表**：
 *  - 报告记录字段/宽度/最低 version 见 doc §7.3 表（v1=26B，v2 加 type15 后 27B）；
 *    v3 起 validityLen=-1（doc §5.2），容器层已经判 unsupported；
 *  - 切换点每条 = `u32 sleepTime`（时间戳秒）+ `u8 sleepState`，没有条数，读到末尾；
 *  - `processSleepState` 把相邻两点连成段：`[上一点, 本点) = 上一点状态`，
 *    **最后一个点的状态不会单独成段**（doc §7.3 原话，单测专门钉这一条）。
 *
 * 未验证项：`sleepState` 字节是否真的用 `SleepState` 注解这套值（doc §9-7）→ 未知值保留原始
 * 数字并在 invalidFields 标记，不猜测；时间戳方向按 ctx（doc §9-4）。
 */

import { failInvalid, failUnsupported } from '../errors.ts';
import { readU8, readU16LE, readU32LE } from '../bytes.ts';
import { assertTimestampSec, convertFileTimeSec, makeRecordBase, optionalTimestampSec } from '../time.ts';
import { invalidFieldsByValidity } from './common.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, NormalizedRecord, ParserOutput, RecordValue } from '../types.ts';

interface SleepReportField {
  type: number;
  width: 1 | 2 | 4;
  minVersion: number;
  name: string;
  read: 'u8' | 'u16' | 'u32';
}

/** doc §7.3 `reportDataTypeArray` */
const NIGHT_SLEEP_REPORT_FIELDS: readonly SleepReportField[] = [
  { type: 0, width: 1, minVersion: 1, name: 'score', read: 'u8' },
  { type: 1, width: 1, minVersion: 1, name: 'qualityScore', read: 'u8' },
  { type: 2, width: 1, minVersion: 1, name: 'durationScore', read: 'u8' },
  { type: 3, width: 1, minVersion: 1, name: 'summaryCode', read: 'u8' },
  { type: 4, width: 1, minVersion: 1, name: 'adviceCode', read: 'u8' },
  { type: 5, width: 2, minVersion: 1, name: 'sleepDurationMin', read: 'u16' },
  { type: 6, width: 4, minVersion: 1, name: 'sleepStartTimeSec', read: 'u32' },
  { type: 7, width: 4, minVersion: 1, name: 'wakeTimeSec', read: 'u32' },
  { type: 8, width: 1, minVersion: 1, name: 'recoveryScore', read: 'u8' },
  { type: 9, width: 1, minVersion: 1, name: 'nerveScore', read: 'u8' },
  { type: 10, width: 1, minVersion: 1, name: 'awakeCount', read: 'u8' },
  { type: 11, width: 2, minVersion: 1, name: 'deepSleepMin', read: 'u16' },
  { type: 12, width: 2, minVersion: 1, name: 'lightSleepMin', read: 'u16' },
  { type: 13, width: 2, minVersion: 1, name: 'remMin', read: 'u16' },
  { type: 14, width: 2, minVersion: 1, name: 'awakeMin', read: 'u16' },
  { type: 15, width: 1, minVersion: 2, name: 'friendlyScore', read: 'u8' },
];

/** doc §7.3 `SleepState` 注解值 → 语义名（未真机确认，doc §9-7） */
const SLEEP_STATE_NAMES: Readonly<Record<number, string>> = {
  0: 'not_sleep',
  2: 'deep_sleep',
  3: 'light_sleep',
  4: 'rapid_eye_movement',
  5: 'awake',
  6: 'sleep_trace',
};

/** 切换点每条 4B 时间 + 1B 状态（doc §7.3） */
const SLEEP_SWITCH_POINT_LENGTH = 5;

function nightSleepReportLength(version: number): number {
  let length = 0;
  for (const field of NIGHT_SLEEP_REPORT_FIELDS) {
    if (version >= field.minVersion) length += field.width;
  }
  return length;
}

export function parseNightSleep(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  const version = header.formatVersion;
  if (version > 2) {
    failUnsupported(
      'night-sleep-version',
      `夜间睡眠 v${String(version)} 不受支持（doc §5.2：dailyType=3 只支持 v1/v2，v3+ validityLen=-1）`,
    );
  }
  const body = header.body;
  const reportLength = nightSleepReportLength(version);
  if (body.length < reportLength) {
    failInvalid(
      'night-sleep-report-truncated',
      `夜间睡眠报告应为 ${String(reportLength)}B（v${String(version)}），body 只有 ${String(body.length)}B，截断整条拒收`,
    );
  }
  const rest = body.length - reportLength;
  if (rest % SLEEP_SWITCH_POINT_LENGTH !== 0) {
    failInvalid(
      'night-sleep-point-length',
      `夜间睡眠切换点区 ${String(rest)}B 不是每条 ${String(SLEEP_SWITCH_POINT_LENGTH)}B（u32 时间 + u8 状态）的整数倍，整条拒收（doc §8.6）`,
    );
  }

  const issues: string[] = [];
  const records: NormalizedRecord[] = [];

  // ---- 报告记录 ----
  const reportValues: Record<string, RecordValue> = {};
  let offset = 0;
  for (const field of NIGHT_SLEEP_REPORT_FIELDS) {
    if (version < field.minVersion) continue;
    const value =
      field.read === 'u8'
        ? readU8(body, offset, `夜间睡眠报告 ${field.name}`)
        : field.read === 'u16'
          ? readU16LE(body, offset, `夜间睡眠报告 ${field.name}`)
          : readU32LE(body, offset, `夜间睡眠报告 ${field.name}`);
    reportValues[field.name] = value;
    offset += field.width;
  }

  const sleepStartSec = optionalTimestampSec(
    typeof reportValues.sleepStartTimeSec === 'number' ? reportValues.sleepStartTimeSec : 0,
    '夜间睡眠 入睡时间(type6)',
  );
  const wakeSec = optionalTimestampSec(
    typeof reportValues.wakeTimeSec === 'number' ? reportValues.wakeTimeSec : 0,
    '夜间睡眠 起床时间(type7)',
  );
  if (sleepStartSec === undefined) issues.push('夜间睡眠报告缺少有效的入睡时间（type6=0），报告记录时间退化为文件头时间戳');
  if (wakeSec === undefined) issues.push('夜间睡眠报告缺少有效的起床时间（type7=0）');
  if (sleepStartSec !== undefined) reportValues.sleepStartTs = convertFileTimeSec(sleepStartSec, header.tzIn15Min, ctx).startTs;
  if (wakeSec !== undefined) reportValues.wakeTs = convertFileTimeSec(wakeSec, header.tzIn15Min, ctx).startTs;

  const reportRecord = makeRecordBase({
    kind: 'night_sleep_report',
    container: header,
    ctx,
    rawFileTsSec: sleepStartSec ?? header.timestampSec,
    rawOffset: 0,
    rawLength: reportLength,
    values: reportValues,
  });
  if (wakeSec !== undefined) reportRecord.endTs = convertFileTimeSec(wakeSec, header.tzIn15Min, ctx).startTs;
  const invalidReportFields = invalidFieldsByValidity(header, NIGHT_SLEEP_REPORT_FIELDS);
  if (invalidReportFields.length > 0) reportRecord.invalidFields = invalidReportFields;
  records.push(reportRecord);

  // ---- 状态切换点 → 分段 ----
  const pointCount = rest / SLEEP_SWITCH_POINT_LENGTH;
  if (pointCount === 0) {
    issues.push('夜间睡眠没有状态切换点，无法还原睡眠分段（但报告记录可用）');
    return { records, issues, unparsed: [] };
  }

  interface SleepPoint {
    rawFileTsSec: number;
    state: number;
    rawOffset: number;
    stateKnown: boolean;
  }
  const points: SleepPoint[] = [];
  for (let index = 0; index < pointCount; index++) {
    const pointOffset = reportLength + index * SLEEP_SWITCH_POINT_LENGTH;
    const rawFileTsSec = assertTimestampSec(
      readU32LE(body, pointOffset, `夜间睡眠切换点[${String(index)}]时间`),
      `夜间睡眠切换点[${String(index)}]时间`,
    );
    const state = readU8(body, pointOffset + 4, `夜间睡眠切换点[${String(index)}]状态`);
    points.push({ rawFileTsSec, state, rawOffset: pointOffset, stateKnown: SLEEP_STATE_NAMES[state] !== undefined });
  }

  const unknownStates = new Set<number>();
  for (let index = 0; index + 1 < points.length; index++) {
    const current = points[index];
    const next = points[index + 1];
    if (current === undefined || next === undefined) continue;
    if (next.rawFileTsSec <= current.rawFileTsSec) {
      failInvalid(
        'night-sleep-point-order',
        `夜间睡眠切换点时间非严格递增：第 ${String(index)} 点 ${String(current.rawFileTsSec)}s，第 ${String(index + 1)} 点 ${String(next.rawFileTsSec)}s（无法连成段，整条拒收）`,
      );
    }
    const stateName = SLEEP_STATE_NAMES[current.state];
    if (stateName === undefined) unknownStates.add(current.state);
    const stage = makeRecordBase({
      kind: 'sleep_stage',
      container: header,
      ctx,
      rawFileTsSec: current.rawFileTsSec,
      rawOffset: current.rawOffset,
      rawLength: SLEEP_SWITCH_POINT_LENGTH * 2,
      values: {
        sleepState: current.state,
        sleepStateName: stateName ?? 'unknown',
        pointIndex: index,
        nextPointRawFileTsSec: next.rawFileTsSec,
      },
    });
    stage.endTs = convertFileTimeSec(next.rawFileTsSec, header.tzIn15Min, ctx).startTs;
    if (stateName === undefined) stage.invalidFields = ['sleepState'];
    records.push(stage);
  }

  // 最后一点不单独成段（doc §7.3：代码只在遇到下一点时才 add 上一点）
  const last = points[points.length - 1];
  issues.push(
    `最后一个切换点（${String(last?.rawFileTsSec ?? 0)}s，state=${String(last?.state ?? -1)}）按 doc §7.3 不单独成段；共 ${String(points.length)} 个切换点 → ${String(points.length - 1)} 段`,
  );
  if (unknownStates.size > 0) {
    issues.push(
      `出现文档未定义的 sleepState 值 ${[...unknownStates].join(',')}（doc §9-7：状态映射未在真机确认），原始值已保留`,
    );
  }

  return { records, issues, unparsed: [] };
}
