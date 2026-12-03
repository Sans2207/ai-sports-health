/**
 * 7 字节本地 id（doc §3.2）与 `data_valid` 长度表（doc §5.2/§6）。
 *
 * 本地 id 布局（小端）：
 *   offset 0..3  u32 LE 时间戳（秒）
 *   offset 4     int8    时区偏移（单位 15 分钟，+08:00 → 32）
 *   offset 5     u8      版本（解析器选表依据）
 *   offset 6     u8      类型字节：bit7=dataType / bit2..6=type / bit0..1=fileType
 *
 * server id（解析器输入前 6/7 字节，doc §3.3）：
 *   daily  6B = ts(4) + tz(1) + version(1)          —— 丢掉类型字节
 *   sport  7B = ts(4) + tz(1) + version(1) + sportType(1)
 *
 * `data_valid` 长度不是固定 2 字节（公开资料说的 2 字节与 APK 不符），按 id+version 查表，
 * 范围 0..13；`-1` = 该版本不受支持，直接判 `unsupported`（doc §3.1/§6）。
 */

import { failInvalid, failUnsupported } from './errors.ts';
import { readI8, readU8, readU32LE } from './bytes.ts';
import { FITNESS_LOCAL_ID_LENGTH } from './types.ts';
import type { FitnessLocalId } from './types.ts';

/** 用 dataType/type/fileType 拼出类型字节（doc §3.2 的位分配） */
export function buildTypeByte(input: { dataType: 0 | 1; type: number; fileType: number }): number {
  return (((input.dataType & 1) << 7) | ((input.type & 0x1f) << 2) | (input.fileType & 0x03)) >>> 0;
}

/** 把字段拼成 7 字节本地 id 编码（server 形态重建规范编码时用） */
export function encodeLocalIdBytes(input: {
  timestampSec: number;
  tzIn15Min: number;
  version: number;
  dataType: 0 | 1;
  type: number;
  fileType: number;
}): Uint8Array {
  const out = new Uint8Array(FITNESS_LOCAL_ID_LENGTH);
  const ts = input.timestampSec >>> 0;
  out[0] = ts & 0xff;
  out[1] = (ts >>> 8) & 0xff;
  out[2] = (ts >>> 16) & 0xff;
  out[3] = (ts >>> 24) & 0xff;
  out[4] = input.tzIn15Min & 0xff;
  out[5] = input.version & 0xff;
  out[6] = buildTypeByte(input);
  return out;
}

/**
 * 解析 7 字节本地 id。
 *
 * @throws FitnessDecodeError('invalid', 'local-id-truncated') 长度不足 7
 */
export function parseFitnessLocalId(bytes: Uint8Array): FitnessLocalId {
  if (bytes.length < FITNESS_LOCAL_ID_LENGTH) {
    failInvalid(
      'local-id-truncated',
      `本地 id 需要 7 字节，实际 ${String(bytes.length)} 字节`,
    );
  }
  const timestampSec = readU32LE(bytes, 0, '本地 id 时间戳');
  const tzIn15Min = readI8(bytes, 4, '本地 id 时区');
  const version = readU8(bytes, 5, '本地 id 版本');
  const typeByte = readU8(bytes, 6, '本地 id 类型字节');
  const dataType = ((typeByte & 0x80) >>> 7) as 0 | 1;
  const type = (typeByte & 0x7f) >> 2;
  const fileType = typeByte & 0x03;
  return {
    timestampSec,
    tzIn15Min,
    version,
    typeByte,
    dataType,
    type,
    fileType,
    bytes: bytes.subarray(0, FITNESS_LOCAL_ID_LENGTH),
  };
}

/** 文档里出现过的 dailyType 语义（用于 label；不是解析器） */
export interface KnownDailyCombo {
  dailyType: number;
  /** null = 文档表格里 fileType 写 `*`（0/1 都走同一解析器，validity 表相同） */
  fileType: 0 | 1 | null;
  byte6: number;
  parser: string;
  meaning: string;
  /** v1..v7 的 data_valid 长度；-1 = 该版本不受支持（doc §5.2） */
  validityByVersion: readonly number[];
}

const NONE7 = [-1, -1, -1, -1, -1, -1, -1] as const;

/** doc §5.2 的 daily 映射表（逐行抄录；未出现过的 dailyType 一律视为未知 id） */
export const KNOWN_DAILY_COMBOS: readonly KnownDailyCombo[] = [
  {
    dailyType: 0,
    fileType: 0,
    byte6: 0x00,
    parser: 'DailyRecordParser',
    meaning: '逐分钟日记录（步数/心率/血氧/卡路里/距离/活动类型…）',
    validityByVersion: [4, 4, 5, 6, 6, -1, -1],
  },
  {
    dailyType: 0,
    fileType: 1,
    byte6: 0x01,
    parser: 'DailyReportParser',
    meaning: '当日汇总（静息/最高/最低/平均心率、血氧、压力、训练负荷…）',
    validityByVersion: [2, 2, 3, 3, 4, 5, 5],
  },
  {
    dailyType: 2,
    fileType: null,
    byte6: 0x08,
    parser: 'DaytimeSleepParser',
    meaning: '白天小睡（分段）',
    validityByVersion: [1, 1, -1, -1, -1, -1, -1],
  },
  {
    dailyType: 3,
    fileType: null,
    byte6: 0x0c,
    parser: 'NightSleepParser',
    meaning: '夜间睡眠（报告 + 分段状态）',
    validityByVersion: [2, 2, -1, -1, -1, -1, -1],
  },
  {
    dailyType: 5,
    fileType: null,
    byte6: 0x14,
    parser: 'UserProfileParser',
    meaning: '用户档案（身高/体重/目标…）',
    validityByVersion: [2, 2, 2, 2, -1, -1, -1],
  },
  {
    dailyType: 6,
    fileType: null,
    byte6: 0x18,
    parser: 'ManualMeasureParser',
    meaning: '点测心率/血氧/压力/体温/血压',
    validityByVersion: [1, 0, 0, -1, -1, -1, -1],
  },
  {
    dailyType: 7,
    fileType: null,
    byte6: 0x1c,
    parser: 'AllDaySleepParser',
    meaning: '全天睡眠报告 + 睡眠期 HR/SpO2/鼾声/HRV 采样',
    validityByVersion: [1, 1, 1, 1, 2, 3, -1],
  },
  {
    dailyType: 8,
    fileType: null,
    byte6: 0x20,
    parser: 'AllDaySleepParser',
    meaning: '全天睡眠报告 + 睡眠期 HR/SpO2/鼾声/HRV 采样',
    validityByVersion: [1, 1, 1, 1, 2, 3, -1],
  },
  {
    dailyType: 9,
    fileType: null,
    byte6: 0x24,
    parser: 'AbnormalRecordParser',
    meaning: '异常心率记录',
    validityByVersion: [0, 0, -1, -1, -1, -1, -1],
  },
  {
    dailyType: 10,
    fileType: null,
    byte6: 0x28,
    parser: 'WeightRecordParser',
    meaning: '体重/体脂',
    validityByVersion: [2, ...NONE7.slice(1)],
  },
  {
    dailyType: 11,
    fileType: null,
    byte6: 0x2c,
    parser: 'EcgMeasureParser',
    meaning: '心电测量',
    validityByVersion: [1, 1, -1, -1, -1, -1, -1],
  },
  {
    dailyType: 12,
    fileType: null,
    byte6: 0x30,
    parser: 'TemperatureMeasureParser',
    meaning: '体温测量',
    validityByVersion: [0, ...NONE7.slice(1)],
  },
  {
    dailyType: 31,
    fileType: 0,
    byte6: 0x7c,
    parser: 'DailyReportParser(default)',
    meaning: '心电记录（validity 按 ECG 记录分支，与 11 不同表）',
    validityByVersion: [1, ...NONE7.slice(1)],
  },
  {
    dailyType: 31,
    fileType: 1,
    byte6: 0x7d,
    parser: 'DailyReportParser(default)',
    meaning: '心电报告（validity 按 ECG 报告分支，与 11 不同表）',
    validityByVersion: [1, 1, ...NONE7.slice(2)],
  },
];

function findDailyCombo(dailyType: number, fileType: number): KnownDailyCombo | undefined {
  const exact = KNOWN_DAILY_COMBOS.find((combo) => combo.dailyType === dailyType && combo.fileType === fileType);
  if (exact !== undefined) return exact;
  // 文档表格里 fileType 写 `*` 的行：只覆盖 fileType 0/1（APK 的 daily fileType 语义只有 0=记录/1=报告）；
  // fileType 2/3 视为未映射组合，按未知 id 处理，不 fallback（doc §10.4）。
  if (fileType !== 0 && fileType !== 1) return undefined;
  return KNOWN_DAILY_COMBOS.find((combo) => combo.dailyType === dailyType && combo.fileType === null);
}

/** `data_valid` 长度查表结果 */
export type DailyValidityLookup =
  | { kind: 'ok'; length: number; combo: KnownDailyCombo }
  | { kind: 'unsupported-version'; combo: KnownDailyCombo; supportedVersions: number[] }
  | { kind: 'unknown-id'; reason: string };

/** 查 `data_valid` 长度（doc §5.2 表）；不做 fallback（doc §10.4） */
export function lookupDailyValidity(dailyType: number, fileType: number, version: number): DailyValidityLookup {
  const combo = findDailyCombo(dailyType, fileType);
  if (combo === undefined) {
    return {
      kind: 'unknown-id',
      reason: `dailyType=${String(dailyType)} fileType=${String(fileType)} 不在 doc §5.2 映射表里（byte6 应为 0x${buildTypeByte({
        dataType: 0,
        type: dailyType,
        fileType,
      }).toString(16)}），按未知 id 处理`,
    };
  }
  const length = combo.validityByVersion[version - 1];
  if (version < 1 || version > 7 || length === undefined || length < 0) {
    const supportedVersions = combo.validityByVersion
      .map((len, index) => (len >= 0 ? index + 1 : undefined))
      .filter((v): v is number => v !== undefined);
    return { kind: 'unsupported-version', combo, supportedVersions };
  }
  return { kind: 'ok', length, combo };
}

/** 校验通过的便捷封装（用于容器解析；失败直接抛 unsupported） */
export function requireDailyValidity(
  dailyType: number,
  fileType: number,
  version: number,
): { length: number; combo: KnownDailyCombo } {
  const lookup = lookupDailyValidity(dailyType, fileType, version);
  if (lookup.kind === 'unknown-id') {
    failUnsupported('unknown-daily-id', lookup.reason);
  }
  if (lookup.kind === 'unsupported-version') {
    failUnsupported(
      'unsupported-version',
      `${lookup.combo.parser}/${lookup.combo.meaning} 不支持 version=${String(version)}（doc §5.2：支持版本 ${lookup.supportedVersions.join(',')}；validityLen=-1）`,
    );
  }
  return { length: lookup.length, combo: lookup.combo };
}

/** 未知 dailyType 的 label（仅日志用） */
export function describeDailyId(dailyType: number, fileType: number): string {
  const combo = findDailyCombo(dailyType, fileType);
  if (combo === undefined) return `未知 dailyType=${String(dailyType)} fileType=${String(fileType)}`;
  return `${combo.parser}（${combo.meaning}）`;
}

/** sport id 的 fileType 语义（doc §5.3） */
export const SPORT_FILE_TYPE_MEANING: Readonly<Record<number, string>> = {
  0: '运动记录（每秒采样）',
  1: '运动汇总报告',
  2: 'GPS 轨迹',
  3: '运动后恢复心率',
};

/** sportType 语义（doc §5.3；只用于 label/日志，不做字段解析） */
export const SPORT_TYPE_MEANING: Readonly<Record<number, string>> = {
  1: '户外（OutdoorSportRecordParser）',
  2: '户外（OutdoorSportRecordParser）',
  3: '室内跑（IndoorRunRecordParser）',
  4: '户外（OutdoorSportRecordParser）',
  5: '户外（OutdoorSportRecordParser）',
  6: '户外骑行（OutdoorBikingRecordParser）',
  7: '室内骑行（IndoorBikingRecordParser）',
  8: '自由训练（FreeTrainingRecordParser）',
  9: '游泳（SwimmingRecordParser）',
  10: '游泳（SwimmingRecordParser）',
  11: '椭圆机（EllipticalMachineRecordParser）',
  12: '瑜伽（YogaRecordParser）',
  13: '划船机（RowingMachineRecordParser）',
  14: '跳绳（RopeSkippingRecordParser）',
  15: '户外（OutdoorSportRecordParser）',
  16: 'HIIT（HITrainingRecordParser）',
  17: '铁人三项（TriathlonRecordParser）',
  18: '普通球类（OrdinaryBallRecordParser）',
  19: '篮球（BasketballRecordParser）',
  20: '高尔夫（GolfRecordParser）',
  21: '滑雪（SkiRecordParser）',
  22: '户外步行（OutdoorStepRecordParser）',
  23: '户外无步数（OutdoorNoStepRecordParser）',
  24: '攀岩（RockClimbingRecordParser）',
  25: '潜水（DivingRecordParser）',
  26: '游戏模式（GameModeRecordRarser）',
};

export function describeSportId(sportType: number, fileType: number): string {
  const fileMeaning = SPORT_FILE_TYPE_MEANING[fileType] ?? `未知 fileType=${String(fileType)}`;
  const sportMeaning = SPORT_TYPE_MEANING[sportType] ?? `未知 sportType=${String(sportType)}（走 SportRecordSchemaBaseParser 兜底）`;
  return `sportType=${String(sportType)}（${sportMeaning}）fileType=${String(fileType)}（${fileMeaning}）`;
}
