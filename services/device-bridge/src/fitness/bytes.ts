/**
 * 字节读取/位图工具——全部做边界检查，越界即 `invalid`（不产出半条记录）。
 *
 * 位图语义见 docs/设备桥-时序格式.md §6：每字节 **MSB→LSB**，第 i 个槽位取
 * `dataValid[i/8] & (1 << (7 - i%8))`；且同一 id 在不同 version 下位图含义不同，
 * 所以调用方必须先确定 version 再选字段表（由各解析器负责）。
 */

import { failInvalid } from './errors.ts';

export function assertRange(bytes: Uint8Array, offset: number, length: number, what: string): void {
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length) {
    failInvalid(
      'out-of-bounds',
      `${what} 越界：需要 [${String(offset)}, ${String(offset + length)})，实际字节数 ${String(bytes.length)}`,
    );
  }
}

export function readU8(bytes: Uint8Array, offset: number, what: string): number {
  assertRange(bytes, offset, 1, what);
  return bytes[offset] ?? 0;
}

export function readI8(bytes: Uint8Array, offset: number, what: string): number {
  const v = readU8(bytes, offset, what);
  return v > 0x7f ? v - 0x100 : v;
}

export function readU16LE(bytes: Uint8Array, offset: number, what: string): number {
  assertRange(bytes, offset, 2, what);
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)) >>> 0;
}

export function readI16LE(bytes: Uint8Array, offset: number, what: string): number {
  const v = readU16LE(bytes, offset, what);
  return (v & 0x8000) !== 0 ? v - 0x10000 : v;
}

export function readU32LE(bytes: Uint8Array, offset: number, what: string): number {
  assertRange(bytes, offset, 4, what);
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
}

export function readI32LE(bytes: Uint8Array, offset: number, what: string): number {
  const v = readU32LE(bytes, offset, what);
  return v > 0x7fffffff ? v - 0x1_0000_0000 : v;
}

export function readF32LE(bytes: Uint8Array, offset: number, what: string): number {
  assertRange(bytes, offset, 4, what);
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
  return view.getFloat32(0, true);
}

/** 24 位小端无符号整数（日汇总 validStand 位图用） */
export function readU24LE(bytes: Uint8Array, offset: number, what: string): number {
  assertRange(bytes, offset, 3, what);
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16)) >>> 0;
}

/** 位图取第 index 位（MSB→LSB，doc §6）。越界按 false（版本不适用/长度不足都不占位）。 */
export function validityBit(dataValid: Uint8Array, index: number): boolean {
  if (index < 0 || !Number.isInteger(index)) return false;
  const byte = dataValid[index >> 3];
  if (byte === undefined) return false;
  return (byte & (1 << (7 - (index & 7)))) !== 0;
}

/** 把位图展开成布尔数组（MSB→LSB，doc §6），便于取证/测试 */
export function validityBits(dataValid: Uint8Array): boolean[] {
  const bits: boolean[] = [];
  for (let byteIndex = 0; byteIndex < dataValid.length; byteIndex++) {
    const byte = dataValid[byteIndex] ?? 0;
    for (let bit = 7; bit >= 0; bit--) {
      bits.push((byte & (1 << bit)) !== 0);
    }
  }
  return bits;
}

/** 按十六进制小写输出；超过 maxBytes 时截断并返回 truncated 标记 */
export function toHexPrefix(bytes: Uint8Array, maxBytes = 256): { hexPrefix: string; truncated: boolean } {
  const limit = Math.max(0, Math.min(maxBytes, bytes.length));
  let hex = '';
  for (let i = 0; i < limit; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return { hexPrefix: hex, truncated: limit < bytes.length };
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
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
