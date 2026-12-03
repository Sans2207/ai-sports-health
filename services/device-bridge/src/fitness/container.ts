/**
 * 文件容器层：`[id][0x00 跳过位][data_valid][body]`（doc §3.1/§3.3/§10）。
 *
 * 两种入口形态：
 *  - **本地 id 形态**（设备原始文件，组装分片并去掉尾部 CRC 后）：7B 本地 id + 1B 跳过 + validity + body；
 *  - **server id 形态**（APK 解析器输入）：daily 6B / sport 7B server id + 1B 跳过 + validity + body。
 *
 * 关键事实（不要改成 8 字节固定头）：
 *  - daily 与 sport 的 server id 长度不同（6 / 7），别写死；
 *  - server id 的 daily 形态**丢掉了类型字节**，dailyType/fileType 必须由调用方带入（doc §3.3）；
 *  - `data_valid` 长度按 id+version 查表（0..13），`-1` → unsupported（doc §3.1/§6）；
 *  - 没有 magic，不能靠魔数识别（doc §3.1）。
 *
 * `form:'auto'` 的歧义（doc §10.1 建议先本地 id 再 server id）：
 * server id 形态的 daily 文件前 6 字节与本地 id 的前 6 字节同构，第 7 字节分别是 0x00（跳过位）
 * 与类型字节；当类型字节恰好是 0x00（日记录）时两种形态在字节层面不可区分。因此 auto 优先按
 * 本地 id 解析；**server 形态请显式传 `form:'server'` + dataType（+ dailyType/fileType）**。
 */

import { failInvalid, failUnsupported, isFitnessDecodeError } from './errors.ts';
import type { FitnessDecodeError } from './errors.ts';
import { readI8, readU8, readU32LE } from './bytes.ts';
import {
  buildTypeByte,
  describeSportId,
  encodeLocalIdBytes,
  parseFitnessLocalId,
  requireDailyValidity,
} from './ids.ts';
import { FITNESS_LOCAL_ID_LENGTH } from './types.ts';
import type { ContainerForm, FitnessLocalId } from './types.ts';

/** 容器解析选项 */
export interface ContainerOptions {
  /** 形态：默认 auto（先本地 id，再 server id） */
  form?: ContainerForm;
  /** server 形态必需：0=daily（6B id），1=sport（7B id） */
  dataType?: 0 | 1;
  /** server 形态 daily 必需：server id 丢掉了类型字节（doc §3.3） */
  dailyType?: number;
  /** server 形态 daily 必需；sport 的 fileType 也由调用方带入（doc §3.3） */
  fileType?: number;
}

/** 文件头解析结果（body 相对整份文件字节） */
export interface ParsedFitnessHeader {
  form: 'local' | 'server';
  localId: FitnessLocalId;
  /** 文件头时间戳（秒，未换算，doc §4） */
  timestampSec: number;
  /** 时区偏移（15 分钟单位） */
  tzIn15Min: number;
  /** 数据结构版本（id 第 5 字节 / server id 第 6 字节） */
  formatVersion: number;
  dataType: 0 | 1;
  dailyType?: number;
  sportType?: number;
  fileType: number;
  /** 人类可读的 id 语义（日志/报告用） */
  idLabel: string;
  /** server id 与 validity 之间那 1 字节（APK 写 0x00；设备真实值未验证，doc §9-2） */
  skipByte: number;
  /** data_valid 位图（长度按 id+version 查表） */
  dataValid: Uint8Array;
  dataValidLen: number;
  /** body 起始偏移（= serverIdLen + 1 + dataValidLen） */
  dataStart: number;
  /** body（data_valid 之后） */
  body: Uint8Array;
}

export type HeaderResult =
  | ({ kind: 'ok' } & ParsedFitnessHeader)
  | { kind: 'invalid' | 'unsupported'; code: string; reason: string; localId?: FitnessLocalId };

export type DecodeContainerResult =
  | ({ kind: 'ok'; raw: Uint8Array } & ParsedFitnessHeader)
  | { kind: 'invalid' | 'unsupported'; code: string; reason: string; localId?: FitnessLocalId; raw: Uint8Array };

/** 本地 id 形态（设备原始文件） */
function parseLocalHeader(bytes: Uint8Array): ParsedFitnessHeader {
  if (bytes.length < FITNESS_LOCAL_ID_LENGTH + 1) {
    failInvalid(
      'header-truncated',
      `本地 id 形态至少需要 7B id + 1B 跳过位 = 8B，实际 ${String(bytes.length)}B`,
    );
  }
  const localId = parseFitnessLocalId(bytes);
  if (localId.dataType === 1) {
    // doc §5.3 只给出解析器映射，没给出 sport 的 data_valid 长度表 → 无法定位 body。
    failUnsupported(
      'sport-validity-table-missing',
      `${describeSportId(localId.type, localId.fileType)}：sport id 的 data_valid 长度表在 doc §5.3 中未给出，无法定位 body，按不支持处理（不猜）`,
    );
  }
  const { length: dataValidLen, combo } = requireDailyValidity(localId.type, localId.fileType, localId.version);
  const skipByte = readU8(bytes, FITNESS_LOCAL_ID_LENGTH, '跳过字节');
  const dataStart = FITNESS_LOCAL_ID_LENGTH + 1 + dataValidLen;
  if (dataStart > bytes.length) {
    failInvalid(
      'header-truncated',
      `文件头需要 ${String(dataStart)}B（7B 本地 id + 1B 跳过位 + ${String(dataValidLen)}B data_valid），实际 ${String(bytes.length)}B`,
    );
  }
  const idLabel = `${combo.parser}（${combo.meaning}）dailyType=${String(localId.type)} fileType=${String(localId.fileType)} version=${String(localId.version)}`;
  return {
    form: 'local',
    localId,
    timestampSec: localId.timestampSec,
    tzIn15Min: localId.tzIn15Min,
    formatVersion: localId.version,
    dataType: 0,
    dailyType: localId.type,
    fileType: localId.fileType,
    idLabel,
    skipByte,
    dataValid: bytes.subarray(FITNESS_LOCAL_ID_LENGTH + 1, dataStart),
    dataValidLen,
    dataStart,
    body: bytes.subarray(dataStart),
  };
}

/** server id 形态（APK 解析器输入） */
function parseServerHeader(bytes: Uint8Array, options: ContainerOptions): ParsedFitnessHeader {
  const dataType = options.dataType;
  if (dataType === undefined) {
    failUnsupported(
      'server-form-needs-datatype',
      'server id 形态丢失了类型字节（daily 6B / sport 7B，doc §3.3）：必须由调用方给出 dataType',
    );
  }
  if (dataType === 1) {
    failUnsupported(
      'sport-validity-table-missing',
      'sport id 的 data_valid 长度表在 doc §5.3 中未给出，无法定位 body，按不支持处理（不猜）',
    );
  }
  const { dailyType, fileType } = options;
  if (dailyType === undefined || fileType === undefined) {
    failUnsupported(
      'server-daily-needs-hints',
      'daily 的 server id 丢掉了类型字节（doc §3.3）：server 形态必须由调用方带入 dailyType + fileType',
    );
  }
  const minLength = 6 + 1; // 6B server id + 1B 跳过位
  if (bytes.length < minLength) {
    failInvalid('header-truncated', `server 形态至少需要 ${String(minLength)}B（6B server id + 1B 跳过位），实际 ${String(bytes.length)}B`);
  }
  const timestampSec = readU32LE(bytes, 0, 'server id 时间戳');
  const tzIn15Min = readI8(bytes, 4, 'server id 时区');
  const version = readU8(bytes, 5, 'server id 版本');
  const skipByte = readU8(bytes, 6, '跳过字节');
  const { length: dataValidLen, combo } = requireDailyValidity(dailyType, fileType, version);
  const dataStart = 6 + 1 + dataValidLen;
  if (dataStart > bytes.length) {
    failInvalid(
      'header-truncated',
      `server 形态文件头需要 ${String(dataStart)}B（6B server id + 1B 跳过位 + ${String(dataValidLen)}B data_valid），实际 ${String(bytes.length)}B`,
    );
  }
  const localId: FitnessLocalId = {
    timestampSec,
    tzIn15Min,
    version,
    typeByte: buildTypeByte({ dataType: 0, type: dailyType, fileType }),
    dataType: 0,
    type: dailyType,
    fileType,
    bytes: encodeLocalIdBytes({ timestampSec, tzIn15Min, version, dataType: 0, type: dailyType, fileType }),
  };
  const idLabel = `${combo.parser}（${combo.meaning}）dailyType=${String(dailyType)} fileType=${String(fileType)} version=${String(version)}`;
  return {
    form: 'server',
    localId,
    timestampSec,
    tzIn15Min,
    formatVersion: version,
    dataType: 0,
    dailyType,
    fileType,
    idLabel,
    skipByte,
    dataValid: bytes.subarray(7, dataStart),
    dataValidLen,
    dataStart,
    body: bytes.subarray(dataStart),
  };
}

/** 把内部抛出的失败转成返回值（不向调用方抛异常）；本地 id 形态才附带能解析出的 7B 本地 id */
function toFailure(
  error: FitnessDecodeError,
  bytes: Uint8Array,
  form: 'local' | 'server' | 'auto',
): DecodeContainerResult {
  if (form === 'server') {
    // server 形态前 7 字节不是本地 id，硬解析会给出误导性的 id
    return { kind: error.kind, code: error.code, reason: error.message, raw: bytes };
  }
  try {
    const localId = parseFitnessLocalId(bytes);
    return { kind: error.kind, code: error.code, reason: error.message, raw: bytes, localId };
  } catch {
    return { kind: error.kind, code: error.code, reason: error.message, raw: bytes };
  }
}

function toHeaderFailure(error: FitnessDecodeError): HeaderResult {
  return { kind: error.kind, code: error.code, reason: error.message };
}

function canAttemptServer(options: ContainerOptions): boolean {
  if (options.dataType === undefined) return false;
  if (options.dataType === 1) return true; // 会返回 unsupported，但语义明确
  return options.dailyType !== undefined && options.fileType !== undefined;
}

/** 独立导出的文件头解析（任务要求）；server 形态需按 options 带入类型提示 */
export function parseFitnessHeader(bytes: Uint8Array): HeaderResult {
  try {
    return { kind: 'ok', ...parseLocalHeader(bytes) };
  } catch (error) {
    if (isFitnessDecodeError(error)) return toHeaderFailure(error);
    throw error;
  }
}

/**
 * 容器解码：校验 id/版本/data_valid 长度并切出 body。
 *
 * 未知 id / 未知版本 → `unsupported`；结构/长度错误 → `invalid`；
 * 两种情况都保留 `raw`（原始字节），绝不静默吞掉（doc §10.4）。
 */
export function decodeContainer(bytes: Uint8Array, options: ContainerOptions = {}): DecodeContainerResult {
  const form = options.form ?? 'auto';
  if (form === 'local') {
    try {
      return { kind: 'ok', raw: bytes, ...parseLocalHeader(bytes) };
    } catch (error) {
      if (isFitnessDecodeError(error)) return toFailure(error, bytes, form);
      throw error;
    }
  }
  if (form === 'server') {
    try {
      return { kind: 'ok', raw: bytes, ...parseServerHeader(bytes, options) };
    } catch (error) {
      if (isFitnessDecodeError(error)) return toFailure(error, bytes, form);
      throw error;
    }
  }
  // auto：先本地 id（doc §10.1 建议顺序）
  let localError: FitnessDecodeError | undefined;
  try {
    return { kind: 'ok', raw: bytes, ...parseLocalHeader(bytes) };
  } catch (error) {
    if (!isFitnessDecodeError(error)) throw error;
    localError = error;
  }
  // 本地 id 结构成立但 id/版本不认识 → unsupported（不要误判成 invalid）
  if (localError.kind === 'unsupported') return toFailure(localError, bytes, 'local');
  // 本地结构失败：如果调用方给了 server 形态提示，再试 server
  if (canAttemptServer(options)) {
    try {
      return { kind: 'ok', raw: bytes, ...parseServerHeader(bytes, options) };
    } catch (error) {
      if (!isFitnessDecodeError(error)) throw error;
      const serverError = error;
      // server 候选明确的是"不支持"时，优先报能执行的语义（未知 id/版本比结构错更具体）
      if (serverError.kind === 'unsupported') return toFailure(serverError, bytes, 'server');
      return {
        kind: serverError.kind,
        code: serverError.code,
        reason: `本地 id 形态：${localError.message}；server 形态：${serverError.message}`,
        raw: bytes,
      };
    }
  }
  return toFailure(localError, bytes, 'local');
}
