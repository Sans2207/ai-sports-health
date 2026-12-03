/**
 * 工具注册表（规格 §8.2：读 10 + 写 11 + 生成 3 = 24 个基础工具，
 * 外加「自适应代谢引擎 AME」的读 3 + 生成 1，合计 28 个）
 */

import { GENERATE_TOOLS } from './generate.ts';
import { READ_TOOLS } from './read.ts';
import { WRITE_TOOLS } from './write.ts';
import { METABOLISM_TOOLS } from './metabolism.ts';
import type { AshTool, ToolKind } from './types.ts';

export const ALL_TOOLS = [
  ...READ_TOOLS,
  ...WRITE_TOOLS,
  ...GENERATE_TOOLS,
  // AME（自适应代谢引擎）：读 3 + 生成 1。
  // 它们不需要预览确认卡片——只做读与派生计算，
  // 唯一带"重算"二字的 recalibrate 写入的是派生缓存表，见 metabolism.ts 顶部说明。
  ...METABOLISM_TOOLS,
] as const;

/** 工具名 → 定义 */
export const TOOL_REGISTRY: Map<string, AshTool> = new Map(
  // 各工具的具体 schema 类型不同，注册表只需要「按名字索引」这一层能力，
  // 这里统一收敛到 AshTool 的默认泛型（运行时无任何转换）。
  (ALL_TOOLS as unknown as readonly AshTool[]).map((tool) => [tool.name, tool]),
);

/** 只读工具（直接执行） */
export const READ_TOOL_NAMES = READ_TOOLS.map((t) => t.name);
/** 写工具（必须走预览确认） */
export const WRITE_TOOL_NAMES = WRITE_TOOLS.map((t) => t.name);
/** 生成工具 */
export const GENERATE_TOOL_NAMES = GENERATE_TOOLS.map((t) => t.name);
/** AME 代谢工具（直接执行，不需要确认卡片） */
export const METABOLISM_TOOL_NAMES = METABOLISM_TOOLS.map((t) => t.name);

export function getTool(name: string): AshTool | undefined {
  return TOOL_REGISTRY.get(name);
}

export function isWriteTool(name: string): boolean {
  return getTool(name)?.kind === 'write';
}

export function toolKind(name: string): ToolKind | undefined {
  return getTool(name)?.kind;
}

/**
 * 规格校验：数量对得上才算没漏实现。
 * `metabolism` 单列——基础 24 个是需求基线，AME 是后加的引擎层，
 * 分开计数便于一眼看出两者都没漏。
 */
export const TOOL_COUNTS = {
  read: READ_TOOLS.length,
  write: WRITE_TOOLS.length,
  generate: GENERATE_TOOLS.length,
  metabolism: METABOLISM_TOOLS.length,
  total: ALL_TOOLS.length,
} as const;

export * from './types.ts';
export * from './preview.ts';
export * from './visibility.ts';
export { READ_TOOLS } from './read.ts';
export { METABOLISM_TOOLS } from './metabolism.ts';
export { WRITE_TOOLS } from './write.ts';
export { GENERATE_TOOLS } from './generate.ts';
