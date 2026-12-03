/**
 * 各解析器共用的小工具：version 位图映射、body 非空校验、未解析区域构造。
 *
 * 位图语义（doc §6）：字段数组按文档表格顺序遍历，只有 `supportVersion <= version`
 * 的字段才 `i++`（占一个位）；`bit=0` 对一维记录只是"值不可信"，不改变读取字节数。
 */

import { failInvalid } from '../errors.ts';
import { toHexPrefix, validityBit } from '../bytes.ts';
import type { ParsedFitnessHeader } from '../container.ts';
import type { DecodeContext, UnparsedRegion } from '../types.ts';

export interface VersionedField {
  /** 字段名（与 values 的键一致） */
  name: string;
  /** 最低支持版本（doc 表格的"最低 version"列） */
  minVersion: number;
}

/** 记录列表类 body 不允许为空：空 body 无法区分"合法空文件"与截断，按 invalid 处理 */
export function requireNonEmptyBody(header: ParsedFitnessHeader, what: string): void {
  if (header.body.length === 0) {
    failInvalid('empty-body', `${what}：文件只有头、body 为空（无任何记录），按截断处理`);
  }
}

/**
 * 按 version 过滤后的字段序占位，返回 `data_valid` 位为 0 的字段名。
 * 只用于 OneDimen 记录（值不可信但字节仍在）；四维长度问题由各解析器自己算。
 */
export function invalidFieldsByValidity(
  header: ParsedFitnessHeader,
  fields: readonly VersionedField[],
): string[] {
  const version = header.formatVersion;
  const invalid: string[] = [];
  let slot = 0;
  for (const field of fields) {
    if (version < field.minVersion) continue;
    if (!validityBit(header.dataValid, slot)) invalid.push(field.name);
    slot++;
  }
  return invalid;
}

/** 某个字段在当前 version 下的 `data_valid` 位下标（用于"块是否存在"的判断） */
export function fieldSlotIndex(
  fields: readonly VersionedField[],
  version: number,
  name: string,
): number | undefined {
  let slot = 0;
  for (const field of fields) {
    if (version < field.minVersion) continue;
    if (field.name === name) return slot;
    slot++;
  }
  return undefined;
}

/** 构造"保留但未解析"区域（doc §7.5：剩余字节不要吞掉） */
export function makeUnparsedRegion(
  header: ParsedFitnessHeader,
  label: string,
  rawOffset: number,
  length: number,
): UnparsedRegion {
  const slice = header.body.subarray(rawOffset, rawOffset + length);
  const { hexPrefix, truncated } = toHexPrefix(slice, 256);
  return {
    label,
    rawOffset,
    rawOffsetInFile: header.dataStart + rawOffset,
    length,
    hexPrefix,
    truncated,
  };
}

/** 记录时间换算后统一补齐来源信息（见 time.ts makeRecordBase 的调用处） */
export function assertBodyFits(header: ParsedFitnessHeader, needed: number, what: string): void {
  if (needed > header.body.length) {
    failInvalid(
      'body-truncated',
      `${what}：需要 ${String(needed)}B，body 只有 ${String(header.body.length)}B（doc §10.8 截断即整条拒收）`,
    );
  }
}

/** 给解析器用的上下文打包（目前只用到 ctx 的时区换算字段） */
export interface ParserContext {
  header: ParsedFitnessHeader;
  ctx: DecodeContext;
}
