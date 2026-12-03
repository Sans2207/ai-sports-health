/**
 * 最小 ZIP 读取器（用于 KMZ）
 *
 * KMZ 本质就是"一个装了 doc.kml 的 ZIP"。为了不引入第三方依赖，
 * 这里只实现读取所需的最小功能：
 *  - 扫描 EOCD（End of Central Directory）找到中央目录
 *  - 遍历中央目录条目，读取本地文件头拿到真实数据偏移
 *  - 支持压缩方式 0（stored）与 8（deflate，用 Node 内置 zlib）
 *
 * 不支持：加密、ZIP64、多卷归档（轨迹文件都是几十 KB 的小文件，够用）。
 */

import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/**
 * 读取 ZIP 中的全部（或匹配的）条目。
 * @param bytes ZIP 内容
 * @param filter 只返回文件名满足条件的条目（不传则返回全部）
 */
export function readZipEntries(
  bytes: Uint8Array,
  filter?: (name: string) => boolean,
): ZipEntry[] {
  const eocdOffset = findEocd(bytes);
  if (eocdOffset === -1) {
    throw new Error('这不是有效的 ZIP/KMZ 文件（找不到中央目录结尾标记）');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let pointer = view.getUint32(eocdOffset + 16, true);

  const entries: ZipEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (pointer + 46 > bytes.length) break;
    if (view.getUint32(pointer, true) !== CENTRAL_SIGNATURE) break;

    const method = view.getUint16(pointer + 10, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const extraLength = view.getUint16(pointer + 30, true);
    const commentLength = view.getUint16(pointer + 32, true);
    const localOffset = view.getUint32(pointer + 42, true);

    const name = decodeName(bytes, pointer + 46, nameLength);

    if (!filter || filter(name)) {
      entries.push({
        name,
        data: readLocalEntry(bytes, view, localOffset, method, compressedSize),
      });
    }

    pointer += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/** 从后往前找 EOCD 标记 */
function findEocd(bytes: Uint8Array): number {
  const maxBack = Math.min(bytes.length, 0xffff + 22);
  for (let i = bytes.length - 22; i >= bytes.length - maxBack; i--) {
    if (i < 0) break;
    if (readU32(bytes, i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

/** 按本地文件头读取真实数据 */
function readLocalEntry(
  bytes: Uint8Array,
  view: DataView,
  localOffset: number,
  method: number,
  compressedSize: number,
): Uint8Array {
  if (readU32(bytes, localOffset) !== LOCAL_SIGNATURE) {
    throw new Error('ZIP 条目损坏：本地文件头签名不匹配');
  }

  const nameLength = view.getUint16(localOffset + 26, true);
  const extraLength = view.getUint16(localOffset + 28, true);
  const start = localOffset + 30 + nameLength + extraLength;
  const raw = bytes.subarray(start, start + compressedSize);

  if (method === 0) return raw.slice();
  if (method === 8) {
    const inflated = inflateRawSync(Buffer.from(raw));
    return new Uint8Array(inflated);
  }

  throw new Error(`不支持的 ZIP 压缩方式：${method}（KMZ 一般只用 0 或 8）`);
}

/** 文件名可能是 UTF-8（标志位第 11 位）或 CP437；轨迹文件基本都是 ASCII/UTF-8 */
function decodeName(bytes: Uint8Array, offset: number, length: number): string {
  return new TextDecoder('utf-8').decode(bytes.subarray(offset, offset + length));
}

function readU32(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) return 0;
  return (
    bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)
  ) >>> 0;
}