/**
 * 传输分片拼装（doc §2）——纯函数、零 IO。
 *
 * 每片 4 字节头：`u16 LE total` + `u16 LE sequence`，payload 从偏移 4 开始。
 * 规则全部有代码依据（`FitnessDataReceiver#onReceive` / `#merge`）：
 *  - `sequence` 必须严格等于上一片 +1，**按到达顺序拼装，不排序**；乱序直接丢弃整条；
 *  - `total` 每片都带，与首片不一致即丢弃；
 *  - 收到 `sequence == total` 才 merge；
 *  - 拼接结果**最后 4 字节是 CRC32（小端）**，校验范围 = 它前面的全部字节；CRC 失败整条拒收；
 *  - 校验通过后前 7 字节是本地 id，其余是文件 body（转 server id 后接上 0x00 + validity）。
 *
 * 返回的 `bytes` 是**已去掉尾部 CRC 的文件字节**（7B 本地 id + 0x00 + validity + body），
 * 可以直接交给 `decodeContainer` / `decodeFitnessFile`，避免调用方自己再切一刀。
 *
 * 未验证项：CRC 算法细节/初值（doc §9-1）、设备真实分片长度（doc §2 明确不恒定，按 total 为准）。
 */

import { crc32 } from './crc32.ts';
import { isFitnessDecodeError } from './errors.ts';
import { readU16LE, readU32LE } from './bytes.ts';
import { parseFitnessLocalId } from './ids.ts';
import { FITNESS_CHUNK_HEADER_LENGTH, FITNESS_CRC_LENGTH, FITNESS_LOCAL_ID_LENGTH } from './types.ts';
import type { FitnessLocalId } from './types.ts';

export type AssembleErrorCode =
  | 'no-chunks'
  | 'chunk-header-truncated'
  | 'bad-total'
  | 'bad-first-sequence'
  | 'sequence-gap'
  | 'sequence-out-of-range'
  | 'total-mismatch'
  | 'incomplete'
  | 'file-too-short'
  | 'local-id-truncated'
  | 'crc-mismatch';

export interface AssembleOk {
  kind: 'ok';
  /** 7 字节本地 id 的结构视图（doc §3.2） */
  localId: FitnessLocalId;
  /** 7B 本地 id 之后的字节（含 1B 跳过位 + data_valid + body），即容器层输入 */
  body: Uint8Array;
  /** CRC 校验后的完整文件字节 = 7B 本地 id + body（**不含**尾部 CRC），可直接 decode */
  bytes: Uint8Array;
  /** 从尾部读出的 CRC32（无符号 32 位） */
  crc32: number;
  /** 收到的分片数 */
  chunkCount: number;
  /** 文件声明的总片数 */
  totalChunks: number;
}

export interface AssembleInvalid {
  kind: 'invalid';
  code: AssembleErrorCode;
  reason: string;
  chunkCount: number;
  /** 失败时已拼到的字节（尽力提供，未校验 CRC，仅供取证；长度不足时缺省） */
  bytes?: Uint8Array;
  /** CRC 失败时给出期望/实际值 */
  expectedCrc?: number;
  actualCrc?: number;
}

export type AssembleResult = AssembleOk | AssembleInvalid;

function invalid(
  code: AssembleErrorCode,
  reason: string,
  chunkCount: number,
  extra: Partial<Pick<AssembleInvalid, 'bytes' | 'expectedCrc' | 'actualCrc'>> = {},
): AssembleInvalid {
  return { kind: 'invalid', code, reason, chunkCount, ...extra };
}

/**
 * 按**到达顺序**拼装分片并校验 CRC。
 *
 * @param chunks 设备上送的原始分片（每片含自己的 4 字节头）
 */
export function assembleFitnessChunks(chunks: readonly Uint8Array[]): AssembleResult {
  if (chunks.length === 0) {
    return invalid('no-chunks', '没有任何分片（设备没有推送数据）', 0);
  }

  const payloads: Uint8Array[] = [];
  let totalChunks: number | undefined;
  let expectedSequence = 1;

  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index];
    if (chunk === undefined) continue;
    if (chunk.length < FITNESS_CHUNK_HEADER_LENGTH) {
      return invalid(
        'chunk-header-truncated',
        `第 ${String(index + 1)} 片只有 ${String(chunk.length)}B，不足 4B 分片头`,
        index,
      );
    }
    const total = readU16LE(chunk, 0, '分片头 total');
    const sequence = readU16LE(chunk, 2, '分片头 sequence');

    if (totalChunks === undefined) {
      if (total < 1) return invalid('bad-total', `首片 total=${String(total)}，必须 >= 1`, index + 1);
      if (sequence !== expectedSequence) {
        return invalid(
          'bad-first-sequence',
          `首片 sequence=${String(sequence)}，必须从 1 开始（doc §2）`,
          index + 1,
        );
      }
      totalChunks = total;
    } else {
      if (total !== totalChunks) {
        return invalid(
          'total-mismatch',
          `第 ${String(index + 1)} 片 total=${String(total)} 与首片 total=${String(totalChunks)} 不一致，整条丢弃重来（doc §2）`,
          index + 1,
        );
      }
      if (sequence !== expectedSequence) {
        return invalid(
          'sequence-gap',
          `第 ${String(index + 1)} 片 sequence=${String(sequence)}，期望 ${String(expectedSequence)}（必须严格 +1、按到达顺序，doc §2）`,
          index + 1,
        );
      }
    }

    if (sequence > totalChunks) {
      return invalid(
        'sequence-out-of-range',
        `第 ${String(index + 1)} 片 sequence=${String(sequence)} > total=${String(totalChunks)}`,
        index + 1,
      );
    }

    payloads.push(chunk.subarray(FITNESS_CHUNK_HEADER_LENGTH));
    expectedSequence = sequence + 1;
  }

  if (totalChunks === undefined) {
    return invalid('no-chunks', '没有任何有效分片', 0);
  }
  if (expectedSequence - 1 !== totalChunks) {
    return invalid(
      'incomplete',
      `只收到 ${String(expectedSequence - 1)}/${String(totalChunks)} 片，未收到最后一片，不解析（doc §2 只接受完整文件）`,
      chunks.length,
    );
  }

  // 按到达顺序拼接（不排序，doc §2）
  let mergedLength = 0;
  for (const payload of payloads) mergedLength += payload.length;
  const merged = new Uint8Array(mergedLength);
  {
    let offset = 0;
    for (const payload of payloads) {
      merged.set(payload, offset);
      offset += payload.length;
    }
  }

  const minimumLength = FITNESS_LOCAL_ID_LENGTH + FITNESS_CRC_LENGTH;
  if (merged.length < minimumLength) {
    return invalid(
      'file-too-short',
      `拼接结果只有 ${String(merged.length)}B，至少需要 7B 本地 id + 4B CRC = ${String(minimumLength)}B`,
      chunks.length,
      { bytes: merged },
    );
  }

  const bodyEnd = merged.length - FITNESS_CRC_LENGTH;
  const expectedCrc = crc32(merged, 0, bodyEnd);
  const actualCrc = readU32LE(merged, bodyEnd, '尾部 CRC32');
  if (expectedCrc !== actualCrc) {
    return invalid(
      'crc-mismatch',
      `CRC32 校验失败（期望 0x${expectedCrc.toString(16).padStart(8, '0')}，实际 0x${actualCrc
        .toString(16)
        .padStart(8, '0')}）：整条丢弃，不解析（doc §2）`,
      chunks.length,
      { bytes: merged.subarray(0, bodyEnd), expectedCrc, actualCrc },
    );
  }

  const bytes = merged.subarray(0, bodyEnd);
  try {
    const localId = parseFitnessLocalId(bytes);
    return {
      kind: 'ok',
      localId,
      body: bytes.subarray(FITNESS_LOCAL_ID_LENGTH),
      bytes,
      crc32: actualCrc,
      chunkCount: chunks.length,
      totalChunks,
    };
  } catch (error) {
    if (isFitnessDecodeError(error)) {
      return invalid('local-id-truncated', error.message, chunks.length, { bytes });
    }
    throw error;
  }
}
