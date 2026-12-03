/**
 * ⑤点测 `ManualMeasureParser`（dailyType=6，doc §7.6）。
 *
 * body = 记录列表，逐条：
 *  - **version 1**：`u32 时间戳` + `u8 dataType`，值长度由 dataType 查表：
 *      1/2/3 → 1B；4（体温）→ 4B；5（血压）→ 6B；
 *  - **version 2/3**：`u32 时间戳` + `u8 打包字节`（低 4 位 = dataType、高 4 位 = 值长度）；
 *      类型 4/5 仍走专用解析（4 = 2×int16，体温/100；5 = 2×int16 + u8 脉搏 + u8 状态）。
 *
 * 未确证项（doc §9-5）：值单位/量纲未真机核对；v1 遇到未知 dataType 时**长度未知**，
 * 无法安全切分 → 整条 invalid（不猜长度）；v2/3 的未知 dataType 有显式长度，可以安全跳过并
 * 保留原始 hex（记录仍可用，标 unsupportedFields）。
 */

import { failInvalid, failUnsupported } from '../errors.ts';
import { readI16LE, readU32LE, readU8, toHexPrefix } from '../bytes.ts';
import { assertTimestampSec, makeRecordBase } from '../time.ts';
import { requireNonEmptyBody } from './common.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, NormalizedRecord, ParserOutput, RecordValue } from '../types.ts';

/** `MeasureDataType` 语义（doc §7.6） */
const MEASURE_TYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'heart_rate',
  2: 'spo2',
  3: 'stress',
  4: 'body_temperature',
  5: 'blood_pressure',
};

/** v1 固定值长度（doc §7.6） */
const V1_VALUE_LENGTH: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 1,
  4: 4,
  5: 6,
};

/** v2/3 专用长度：类型 4=2×int16、类型 5=2×int16+2×u8（doc §7.6） */
const SPECIAL_VALUE_LENGTH: Readonly<Record<number, number>> = {
  4: 4,
  5: 6,
};

const RECORD_HEADER_LENGTH = 5; // u32 时间戳 + 1B dataType/打包字节

function decodeMeasureValue(
  body: Uint8Array,
  valueOffset: number,
  dataType: number,
  valueLength: number,
  what: string,
): Record<string, RecordValue> {
  switch (dataType) {
    case 1:
      return { heartRate: readU8(body, valueOffset, `${what} 心率`) };
    case 2:
      return { spo2: readU8(body, valueOffset, `${what} 血氧`) };
    case 3:
      return { stress: readU8(body, valueOffset, `${what} 压力`) };
    case 4: {
      if (valueLength !== 4) {
        failInvalid('manual-measure-length', `${what} 体温类型需要 4B（2×int16），实际 ${String(valueLength)}B`);
      }
      const skinTempRaw = readI16LE(body, valueOffset, `${what} 皮肤温`);
      const coreTempRaw = readI16LE(body, valueOffset + 2, `${what} 体核温`);
      return {
        skinTempRaw,
        coreTempRaw,
        // doc §7.6：体温 int16 /100
        skinTempC: skinTempRaw / 100,
        coreTempC: coreTempRaw / 100,
      };
    }
    case 5: {
      if (valueLength !== 6) {
        failInvalid('manual-measure-length', `${what} 血压类型需要 6B（2×int16 + u8 脉搏 + u8 状态），实际 ${String(valueLength)}B`);
      }
      return {
        systolicRaw: readI16LE(body, valueOffset, `${what} 收缩压`),
        diastolicRaw: readI16LE(body, valueOffset + 2, `${what} 舒张压`),
        pulse: readU8(body, valueOffset + 4, `${what} 脉搏`),
        measureState: readU8(body, valueOffset + 5, `${what} 测量状态`),
      };
    }
    default: {
      // v1 不会走到这里（长度未知，调用方已拒收）；v2/3 有显式长度，安全跳过并保留原始值
      const { hexPrefix, truncated } = toHexPrefix(body.subarray(valueOffset, valueOffset + valueLength), 64);
      return { rawValueHex: truncated ? `${hexPrefix}…` : hexPrefix };
    }
  }
}

export function parseManualMeasure(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  const version = header.formatVersion;
  if (version > 3) {
    // 容器层的 validity 表（v1/v2/v3，v4=-1）通常已经拦住；这里是第二道防线
    failUnsupported(
      'manual-measure-version',
      `点测 v${String(version)} 不受支持（doc §5.2：dailyType=6 只支持 v1/v2/v3，v4+ validityLen=-1）`,
    );
  }
  requireNonEmptyBody(header, '点测（dailyType=6）');

  const body = header.body;
  const records: NormalizedRecord[] = [];
  const issues: string[] = ['点测值单位/量纲未在文档逐项确证（§9-5）；v1 类型 4/5 与 v2/3 的专用解析共用同一套 /100 语义'];
  let offset = 0;

  while (offset < body.length) {
    const remaining = body.length - offset;
    if (remaining < RECORD_HEADER_LENGTH) {
      failInvalid(
        'manual-measure-truncated',
        `点测记录在 body 偏移 ${String(offset)} 处只剩 ${String(remaining)}B，不足 ${String(RECORD_HEADER_LENGTH)}B 记录头，截断整条拒收`,
      );
    }
    const rawOffset = offset;
    const fileTsSec = assertTimestampSec(readU32LE(body, offset, '点测时间戳'), `点测记录@${String(offset)} 时间戳`);
    const marker = readU8(body, offset + 4, '点测 dataType/打包字节');
    offset += RECORD_HEADER_LENGTH;

    let dataType: number;
    let valueLength: number;
    if (version === 1) {
      dataType = marker;
      const fixedLength = V1_VALUE_LENGTH[dataType];
      if (fixedLength === undefined) {
        failInvalid(
          'manual-measure-unknown-type-v1',
          `点测 v1 出现未知 dataType=${String(dataType)}（@body 偏移 ${String(rawOffset)}）：长度未知、无法安全切分后续记录，整条拒收（不猜；doc §7.6）`,
        );
      }
      valueLength = fixedLength;
    } else {
      dataType = marker & 0x0f;
      const declaredLength = marker >>> 4;
      const specialLength = SPECIAL_VALUE_LENGTH[dataType];
      if (specialLength !== undefined) {
        valueLength = specialLength;
        if (declaredLength !== specialLength) {
          failInvalid(
            'manual-measure-length',
            `点测 v${String(version)} 类型 ${String(dataType)} 的打包长度=${String(declaredLength)} 与专用解析长度 ${String(specialLength)} 不一致（doc §7.6），整条拒收`,
          );
        }
      } else if (dataType >= 1 && dataType <= 3) {
        if (declaredLength < 1) {
          failInvalid(
            'manual-measure-length',
            `点测 v${String(version)} 类型 ${String(dataType)} 的打包长度=${String(declaredLength)} 非法`,
          );
        }
        valueLength = declaredLength;
      } else {
        // 未知类型但长度显式给出：安全跳过，保留原始值，不猜测语义（doc §10.4：不 fallback）
        valueLength = declaredLength;
      }
    }

    if (offset + valueLength > body.length) {
      failInvalid(
        'manual-measure-truncated',
        `点测记录（dataType=${String(dataType)} @body 偏移 ${String(rawOffset)}）需要 ${String(valueLength)}B 值，body 只剩 ${String(body.length - offset)}B，截断整条拒收`,
      );
    }

    const values: Record<string, RecordValue> = {
      measureType: dataType,
      measureTypeName: MEASURE_TYPE_NAMES[dataType] ?? 'unknown',
      valueLength,
      ...decodeMeasureValue(body, offset, dataType, valueLength, `点测记录@${String(rawOffset)}`),
    };
    offset += valueLength;

    const record = makeRecordBase({
      kind: 'manual_measure',
      container: header,
      ctx,
      rawFileTsSec: fileTsSec,
      rawOffset,
      rawLength: RECORD_HEADER_LENGTH + valueLength,
      values,
    });
    if (MEASURE_TYPE_NAMES[dataType] === undefined) {
      record.unsupportedFields = ['measureType'];
      record.issues = [`点测 dataType=${String(dataType)} 未在 doc §7.6 的 MeasureDataType 表里，原始值已保留`];
    } else if ((dataType === 1 || dataType === 2 || dataType === 3) && valueLength !== 1) {
      // 已知单字节类型却声明了更长长度：保留完整原始值，不静默丢字节
      const { hexPrefix, truncated } = toHexPrefix(body.subarray(offset - valueLength, offset), 64);
      values.rawValueHex = truncated ? `${hexPrefix}…` : hexPrefix;
      record.unsupportedFields = ['valueLength'];
      record.issues = [`点测 dataType=${String(dataType)} 声明值长度 ${String(valueLength)}B（文档表为 1B），多出的字节已保留为 rawValueHex，未解读`];
    }
    records.push(record);
  }

  return { records, issues, unparsed: [] };
}
