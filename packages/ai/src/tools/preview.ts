/**
 * 预览卡片构造器（规格 §8.2 护栏①）
 *
 * 写工具的 execute **绝不落库**，只产出 ToolPreview。
 * 前端把它渲染成确认卡片：用户点「确认」才调 /api/ai/confirm 落库。
 */

import type { PreviewField, ToolPreview } from './types.ts';

/** 构造一个数值字段（单位与数值分开，前端按 11.2 规则降级字号） */
export function numField(label: string, value: number | null | undefined, unit?: string): PreviewField {
  if (value == null) return { label, value: '--' };
  const field: PreviewField = { label, value: String(Math.round(value * 100) / 100) };
  if (unit) field.unit = unit;
  return field;
}

/** 构造一个文本字段 */
export function textField(label: string, value: string | null | undefined): PreviewField {
  return { label, value: value ?? '--' };
}

/** 构造一个「AI 估算，待确认」字段（规格 §3.5） */
export function estimatedField(label: string, value: string, unit?: string): PreviewField {
  const field: PreviewField = { label, value, estimated: true };
  if (unit) field.unit = unit;
  return field;
}

/** 构造一个「需要人工补录」字段（规格 §C3 标黄） */
export function attentionField(label: string, value: string): PreviewField {
  return { label, value, needsAttention: true };
}

export interface BuildPreviewInput {
  tool: string;
  title: string;
  summary: string;
  fields: PreviewField[];
  args: Record<string, unknown>;
  warnings?: string[];
}

/** 生成预览卡片 */
export function buildPreview(input: BuildPreviewInput): ToolPreview {
  return {
    tool: input.tool,
    title: input.title,
    summary: input.summary,
    fields: input.fields,
    args: input.args,
    warnings: input.warnings ?? [],
  };
}

/** 把一组"名称 + 数量 + 单位"的行拼成一行摘要：`番茄炒蛋 1 份 + 米饭 1 碗` */
export function joinItems(items: Array<{ label: string; quantity?: number | string | null; unit?: string | null }>): string {
  return items
    .map((item) => {
      const qty = item.quantity == null ? '' : `${item.quantity} `;
      const unit = item.unit ? `${item.unit} ` : '';
      return `${item.label} ${qty}${unit}`.trim();
    })
    .join(' + ');
}
