/**
 * FIT 解析（规格 §A6）
 *
 * FIT 是 Garmin 的二进制格式。手表导出的 `.fit` 必须能读，否则"设备同步"这条路就断了。
 * 这里实现的是一个**够用且正确**的解码器，只覆盖训练分析需要的部分：
 *
 *  - 文件头（12/14 字节）+ 可选 CRC-16 校验
 *  - 定义消息（definition）与数据消息（data）
 *  - 压缩时间戳头（compressed timestamp header）
 *  - 全局消息 `record`(20) 的字段：时间戳、经纬度（半圆）、海拔、心率、步频、距离、温度、增强速度
 *
 * 刻意不实现：开发字段（developer field）、会话/圈记录的其他字段、压缩流。
 * 遇到不认识的定义就按长度跳过，不会崩。
 */

import { summarizeTrack } from './geo.ts';
import { TrackParseError, type ParsedTrack, type TrackPoint } from './types.ts';

/** FIT 纪元：1989-12-31T00:00:00Z 的 Unix 秒 */
export const FIT_EPOCH_UNIX_SECONDS = 631065600;

/** global message: record */
const MSG_RECORD = 20;

/* ----------------------------- 基类型 ----------------------------- */

/** FIT 基类型定义表：[字节数, 是否无符号, 读法] */
const BASE_TYPES: Record<number, { size: number; signed: boolean }> = {
  0: { size: 1, signed: false }, // enum
  1: { size: 1, signed: true }, // sint8
  2: { size: 1, signed: false }, // uint8
  3: { size: 2, signed: true }, // sint16
  4: { size: 2, signed: false }, // uint16
  5: { size: 4, signed: true }, // sint32
  6: { size: 4, signed: false }, // uint32
  7: { size: 1, signed: false }, // string（变长，特殊处理）
  8: { size: 4, signed: true }, // float32
  9: { size: 8, signed: true }, // float64
  10: { size: 1, signed: false }, // uint8z
  11: { size: 2, signed: false }, // uint16z
  12: { size: 4, signed: false }, // uint32z
  13: { size: 1, signed: false }, // byte
  14: { size: 8, signed: true }, // sint64
  15: { size: 8, signed: false }, // uint64
  16: { size: 8, signed: false }, // uint64z
};

/* ----------------------------- CRC-16 ----------------------------- */

const CRC_TABLE = buildCrcTable();

function buildCrcTable(): Uint16Array {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
    table[i] = crc & 0xffff;
  }
  return table;
}

/**
 * FIT 用的 CRC-16（NMEA 半字节算法，poly 0x8408）
 *
 * 公开导出有两个用途：
 *  ① 解析时校验文件头；
 *  ② 单测与将来的"KML 打包成 KMZ"写入路径要用同一份实现，避免两处算法漂移。
 *
 * 注意：校验失败**不阻断解析**——运动手表导出中途断电等情况会出现坏块，
 * 但轨迹点通常仍然可读；我们把它记进 warnings，让用户自己决定要不要用。
 */
export function crc16Fit(bytes: Uint8Array, from = 0, to = bytes.length): number {
  let crc = 0;

  for (let i = from; i < to; i++) {
    let byte = bytes[i]!;
    for (let half = 0; half < 2; half++) {
      crc = (crc >> 8) & 0xffff;
      crc = CRC_TABLE[crc & 0xff]! ^ (byte & 0xff);
      byte >>= 4;
    }
  }

  return crc & 0xffff;
}

/* ----------------------------- 解析 ----------------------------- */

interface FieldDef {
  fieldNum: number;
  size: number;
  baseType: number;
}

interface Definition {
  globalMessage: number;
  littleEndian: boolean;
  fields: FieldDef[];
  /** developer field 定义（跳过用） */
  developerFieldCount: number;
}

/** 解析 FIT 二进制内容 */
export function parseFit(bytes: Uint8Array): ParsedTrack {
  if (bytes.length < 14) {
    throw new TrackParseError('corrupted', '文件太小，不可能是有效的 FIT 文件');
  }

  const headerSize = bytes[0]!;
  const signature = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
  if (signature !== '.FIT') {
    throw new TrackParseError('bad_format', `文件头签名不对（期望 ".FIT"，实际是 "${signature}"）`);
  }
  if (headerSize !== 12 && headerSize !== 14) {
    throw new TrackParseError('corrupted', `不支持的文件头长度：${headerSize}`);
  }

  const dataSize = readUint(bytes, 4, 4, true);
  const warnings: string[] = [];

  // 头部 CRC（只有 14 字节头才有）
  if (headerSize === 14) {
    const expected = readUint(bytes, 12, 2, true);
    const actual = crc16Fit(bytes, 0, 12);
    if (expected !== actual) {
      warnings.push('文件头 CRC 校验不一致（可能是导出时中断，但数据仍可尝试解析）');
    }
  }

  const end = Math.min(bytes.length, headerSize + dataSize);
  let offset = headerSize;

  /** localMessageType → 定义 */
  const definitions = new Map<number, Definition>();

  let lastTimestamp = 0;
  const points: TrackPoint[] = [];

  while (offset < end) {
    const recordHeader = bytes[offset]!;
    offset += 1;

    // FIT 记录头位标志（规范 §Message Header）——**两种头部布局不同，别混用**：
    //
    //   普通头（bit7=0）        压缩时间戳头（bit7=1）
    //   ┌ bit7   = 0            ┌ bit7   = 1
    //   │ bit6   定义消息        │ bit6-5 本地消息类型（2 位）
    //   │ bit5   数据消息        │ bit4-0 时间偏移（5 位）
    //   │ bit4   含开发字段      └
    //   │ bit3-0 本地消息类型(4位)
    //   └
    //
    // 普通头里**没有**时间偏移字段：完整时间戳就在数据的 field 253 里。
    // 早期版本把 bit4-0 当成时间偏移，导致本地消息类型算错、后续消息全部解析失败。
    const isCompressedTimestamp = (recordHeader & 0x80) !== 0;
    const isDefinition = (recordHeader & 0x40) !== 0;
    const hasDeveloperData = (recordHeader & 0x10) !== 0;

    if (isCompressedTimestamp) {
      if (offset + 3 > end) break;
      const localMessageType = (recordHeader >> 5) & 0x03;
      const timeOffset = recordHeader & 0x1f;
      lastTimestamp = (lastTimestamp & 0xffffffe0) | timeOffset;
      offset = readDataMessage(
        bytes,
        offset,
        end,
        localMessageType,
        definitions,
        true,
        lastTimestamp,
        points,
      );
      continue;
    }

    const localMessageType = recordHeader & 0x0f;

    if (isDefinition) {
      offset = readDefinitionMessage(bytes, offset, end, localMessageType, hasDeveloperData, definitions);
      continue;
    }

    if (offset >= end) break;

    // 普通头：时间戳在 field 253 里，lastTimestamp 只作为"该消息没有时间字段"时的兜底
    offset = readDataMessage(bytes, offset, end, localMessageType, definitions, false, lastTimestamp, points);
  }

  const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));

  if (valid.length < 2) {
    throw new TrackParseError('no_track_points', '这个 FIT 里没有足够的轨迹点（至少需要 2 个）');
  }

  return summarizeTrack(valid, 'fit', null, warnings);
}

/** 读定义消息 */
function readDefinitionMessage(
  bytes: Uint8Array,
  start: number,
  end: number,
  localMessageType: number,
  hasDeveloperData: boolean,
  definitions: Map<number, Definition>,
): number {
  let offset = start;

  // reserved(1) + architecture(1) + globalMessageNumber(2) + numberOfFields(1)
  if (offset + 5 > end) return end;

  const architecture = bytes[offset + 1]!;
  const globalMessage = readUint(bytes, offset + 2, 2, true);
  const fieldCount = bytes[offset + 4]!;
  offset += 5;

  let developerFieldCount = 0;

  // developer fields：先 numDevFields(1)，再 3 字节/个
  if (hasDeveloperData) {
    if (offset >= end) return end;
    developerFieldCount = bytes[offset]!;
    offset += 1 + developerFieldCount * 3;
  }

  const fields: FieldDef[] = [];
  for (let i = 0; i < fieldCount; i++) {
    if (offset + 3 > end) return end;
    fields.push({
      fieldNum: bytes[offset]!,
      size: bytes[offset + 1]!,
      baseType: bytes[offset + 2]! & 0x1f, // 高 3 位是开发字段标志
    });
    offset += 3;
  }

  definitions.set(localMessageType, {
    globalMessage,
    littleEndian: architecture === 0,
    fields,
    developerFieldCount,
  });

  // developer fields 的字段定义区
  if (developerFieldCount > 0) {
    offset += developerFieldCount;
  }

  return offset;
}

/** 读数据消息并累积轨迹点 */
function readDataMessage(
  bytes: Uint8Array,
  start: number,
  end: number,
  localMessageType: number,
  definitions: Map<number, Definition>,
  compressed: boolean,
  fallbackTimestamp: number,
  points: TrackPoint[],
): number {
  const definition = definitions.get(localMessageType);
  if (!definition) return end; // 没有定义就无法解读，跳过整段

  let offset = start;

  // 压缩时间戳头一次带 3 个（或 4 个）字段的值
  const values = new Map<number, number>();
  const order: Array<{ fieldNum: number; size: number; baseType: number }> = [];

  if (compressed) {
    if (offset + 3 > end) return end;
    const d0 = bytes[offset]!;
    const d1 = bytes[offset + 1]!;
    const d2 = bytes[offset + 2]!;
    offset += 3;

    const packed: Array<[number, number]> = [
      [definition.fields[0]?.fieldNum ?? -1, d0 & 0x7f],
      [definition.fields[1]?.fieldNum ?? -1, ((d0 & 0x80) >> 7) | ((d1 & 0x7f) << 1)],
      [definition.fields[2]?.fieldNum ?? -1, ((d1 & 0x80) >> 7) | ((d2 & 0x7f) << 2)],
      [definition.fields[3]?.fieldNum ?? -1, (d2 & 0xe0) >> 5],
    ];

    for (const [fieldNum, raw] of packed) {
      if (fieldNum < 0) continue;
      const fieldDef = definition.fields.find((f) => f.fieldNum === fieldNum);
      if (!fieldDef) continue;
      // 压缩头里的值是原始字节，按基类型的实际宽度重新解读
      values.set(fieldNum, raw & maskFor(fieldDef.size, fieldDef.baseType));
      order.push(fieldDef);
    }
  }

  // 其余字段按顺序读
  for (const field of definition.fields) {
    if (compressed && order.includes(field)) continue;
    if (offset + field.size > end) return end;

    values.set(field.fieldNum, readFieldValue(bytes, offset, field, definition.littleEndian));
    offset += field.size;
  }

  if (definition.globalMessage === MSG_RECORD) {
    const point = readRecordFields(values, fallbackTimestamp);
    if (point) points.push(point);
  }

  return offset;
}

/** 读一个字段的值 */
function readFieldValue(
  bytes: Uint8Array,
  offset: number,
  field: FieldDef,
  littleEndian: boolean,
): number {
  const base = BASE_TYPES[field.baseType];
  const size = base?.size ?? field.size;

  // 字符串类字段：只取长度，不解码（我们用不到）
  if (field.baseType === 7) return 0;

  if (size <= 0 || size > 8 || offset + size > bytes.length) return 0;

  let raw = 0;
  if (littleEndian) {
    for (let i = size - 1; i >= 0; i--) raw = raw * 256 + bytes[offset + i]!;
  } else {
    for (let i = 0; i < size; i++) raw = raw * 256 + bytes[offset + i]!;
  }

  if (base?.signed) {
    const bits = size * 8;
    const signBit = 1 << (bits - 1);
    if (raw & signBit) return raw - (1 << bits);
  }

  return raw;
}

/** 按宽度取低位掩码（压缩时间戳头里只带部分位） */
function maskFor(size: number, baseType: number): number {
  if (baseType === 7) return 0;
  if (size >= 8) return 0xffffffff;
  return (1 << (size * 8)) - 1;
}

/** 由 record 消息的字段组装轨迹点 */
function readRecordFields(values: Map<number, number>, fallbackTimestamp: number): TrackPoint | null {
  const latRaw = values.get(0);
  const lngRaw = values.get(1);
  if (latRaw === undefined || lngRaw === undefined) return null;

  // 半圆（semicircles）转角度
  const lat = (latRaw * 180) / 2 ** 31;
  const lng = (lngRaw * 180) / 2 ** 31;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  const point: TrackPoint = { lat, lng };

  // 时间戳：field 253 为 FIT 纪元秒；没有时用消息头的时间
  const ts = values.get(253);
  point.timeMs =
    ts !== undefined
      ? (FIT_EPOCH_UNIX_SECONDS + ts) * 1000
      : fallbackTimestamp > 1_000_000_000
        ? fallbackTimestamp * 1000
        : undefined;

  // 海拔：scale 5 m/单位，offset 500
  const altitude = values.get(2);
  if (altitude !== undefined) point.ele = altitude / 5 - 500;

  const hr = values.get(3);
  if (hr !== undefined) point.hr = hr;

  const cadence = values.get(4);
  if (cadence !== undefined) point.cadence = cadence;

  // 距离：scale 100 → 米
  const distance = values.get(6);
  if (distance !== undefined) point.distanceM = distance / 100;

  const temperature = values.get(13);
  if (temperature !== undefined) point.temp = temperature;

  // 增强速度：scale 1000 → m/s（我们只要距离/时间，速度由自己算，这里不存）
  return point;
}

/** 读无符号整数 */
function readUint(bytes: Uint8Array, offset: number, size: number, littleEndian: boolean): number {
  let raw = 0;
  if (littleEndian) {
    for (let i = size - 1; i >= 0; i--) raw = raw * 256 + (bytes[offset + i] ?? 0);
  } else {
    for (let i = 0; i < size; i++) raw = raw * 256 + (bytes[offset + i] ?? 0);
  }
  return raw;
}