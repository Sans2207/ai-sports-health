/**
 * 人工构造最小帧的纯函数（**只给单测用**，不参与生产解码路径）。
 *
 * 所有字节布局都按 `docs/设备桥-时序格式.md` 的表手写：
 *  - 分片头：u16 LE total + u16 LE sequence（doc §2）
 *  - 文件：7B 本地 id + 1B 跳过(0x00) + data_valid + body + 4B CRC32 LE（doc §2/§3.1）
 *  - 本地 id：u32 LE ts + int8 tz(15min) + u8 version + u8 类型字节（doc §3.2）
 *
 * 这些构造器**证明不了真机格式**——它们只证明"解码器与自己构造的帧自洽"，
 * 真机样本到了要按 doc §9 重新回归。
 */

import { crc32 } from './crc32.ts';

export function u8(value: number): Uint8Array {
  return Uint8Array.from([value & 0xff]);
}

export function u16le(value: number): Uint8Array {
  return Uint8Array.from([value & 0xff, (value >>> 8) & 0xff]);
}

export function i16le(value: number): Uint8Array {
  const v = value < 0 ? value + 0x10000 : value;
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff]);
}

export function u32le(value: number): Uint8Array {
  const v = value >>> 0;
  return Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

export function f32le(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, value, true);
  return bytes;
}

export function zeros(length: number): Uint8Array {
  return new Uint8Array(length);
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** 在内容后追加 CRC32（小端 4B），模拟设备上送文件尾部（doc §2） */
export function appendCrc32(content: Uint8Array): Uint8Array {
  const checksum = crc32(content);
  return concatBytes(content, u32le(checksum));
}

/** 构造一片传输分片：4B 头 + payload（doc §2） */
export function makeChunk(total: number, sequence: number, payload: Uint8Array): Uint8Array {
  return concatBytes(u16le(total), u16le(sequence), payload);
}

/**
 * 把"带 CRC 的完整文件字节"按给定分片大小切开，生成按到达顺序排列的分片数组。
 * `chunkSizes` 之和必须等于 `fileWithCrc.length`。
 */
export function chunkFile(fileWithCrc: Uint8Array, chunkSizes: readonly number[]): Uint8Array[] {
  const sum = chunkSizes.reduce((acc, size) => acc + size, 0);
  if (sum !== fileWithCrc.length) {
    throw new Error(`chunk sizes 之和 ${sum} != 文件长度 ${fileWithCrc.length}`);
  }
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (let index = 0; index < chunkSizes.length; index++) {
    const size = chunkSizes[index] ?? 0;
    chunks.push(makeChunk(chunkSizes.length, index + 1, fileWithCrc.subarray(offset, offset + size)));
    offset += size;
  }
  return chunks;
}

export interface LocalIdParts {
  timestampSec: number;
  tzIn15Min: number;
  version: number;
  dataType: 0 | 1;
  /** dailyType 或 sportType */
  type: number;
  fileType: number;
}

/** 7 字节本地 id 编码（doc §3.2，独立手写，不 import 生产代码） */
export function buildLocalIdBytes(parts: LocalIdParts): Uint8Array {
  const typeByte = (((parts.dataType & 1) << 7) | ((parts.type & 0x1f) << 2) | (parts.fileType & 0x03)) & 0xff;
  return concatBytes(u32le(parts.timestampSec), Uint8Array.from([parts.tzIn15Min & 0xff, parts.version & 0xff, typeByte]));
}

/** 构造「本地 id 形态」文件（不含尾部 CRC）：7B id + 1B 跳过 + validity + body */
export function buildLocalFile(input: {
  id: LocalIdParts;
  dataValid?: Uint8Array;
  body?: Uint8Array;
  skipByte?: number;
}): Uint8Array {
  return concatBytes(
    buildLocalIdBytes(input.id),
    Uint8Array.from([input.skipByte ?? 0x00]),
    input.dataValid ?? new Uint8Array(0),
    input.body ?? new Uint8Array(0),
  );
}

/** 构造「server id 形态」daily 文件（APK 解析器输入，doc §3.3）：6B server id + 1B 跳过 + validity + body */
export function buildServerDailyFile(input: {
  timestampSec: number;
  tzIn15Min: number;
  version: number;
  dataValid?: Uint8Array;
  body?: Uint8Array;
  skipByte?: number;
}): Uint8Array {
  return concatBytes(
    u32le(input.timestampSec),
    Uint8Array.from([input.tzIn15Min & 0xff, input.version & 0xff]),
    Uint8Array.from([input.skipByte ?? 0x00]),
    input.dataValid ?? new Uint8Array(0),
    input.body ?? new Uint8Array(0),
  );
}

/** 构造「本地 id 形态」且带 CRC 的完整文件（可直接交给 chunkFile） */
export function buildLocalFitnessFile(input: {
  id: LocalIdParts;
  dataValid?: Uint8Array;
  body?: Uint8Array;
  skipByte?: number;
}): Uint8Array {
  return appendCrc32(buildLocalFile(input));
}

export interface DailyRecordFields {
  steps: number;
  includeAbnormalHeartRate?: boolean;
  activityType: number;
  calories: number;
  activityHILevel: number;
  sportType: number;
  distance: number;
  heartRate: number;
  energy: number;
  sleepMode: number;
  energyState: number;
  energyStateValue: number;
  totalCal: number;
  spo2: number;
  stress: number;
  /** 动态字段 type16（异常前心率），存在时记录多 1B（doc §7.1） */
  preAbnormalHeartRate?: number;
  /** v4+ 才有（doc §7.1 槽11/12） */
  lightSensor?: number;
  bodyMomentum?: number;
}

/**
 * 按 doc §7.1 的位分配打包一条日记录。
 * v2/v3 = 13B（动态字段存在 14B）；v4+ 再追加 4B（17/18B）。
 */
export function packDailyRecord(version: number, fields: DailyRecordFields): Uint8Array {
  const dynamic = fields.preAbnormalHeartRate !== undefined;
  const slot0 = (fields.steps & 0x3fff) | (fields.includeAbnormalHeartRate === true ? 0x4000 : 0);
  const slot1 = ((fields.activityType & 0x03) << 6) | (fields.calories & 0x3f);
  const slot2 = ((fields.activityHILevel & 0x07) << 5) | (fields.sportType & 0x1f);
  const slot6 =
    ((fields.sleepMode & 0x3f) << 10) | ((fields.energyState & 0x03) << 8) | (fields.energyStateValue & 0xff);
  const parts: Uint8Array[] = [
    u16le(slot0),
    u8(slot1),
    u8(slot2),
    u16le(fields.distance),
    u8(fields.heartRate),
    u8(fields.energy),
    u16le(slot6),
    u8(fields.totalCal),
    u8(fields.spo2),
    u8(fields.stress),
  ];
  if (dynamic) parts.push(u8(fields.preAbnormalHeartRate ?? 0));
  if (version >= 4) {
    parts.push(u16le(fields.lightSensor ?? 0), u16le(fields.bodyMomentum ?? 0));
  }
  return concatBytes(...parts);
}
