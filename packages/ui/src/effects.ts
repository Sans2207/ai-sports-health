/**
 * 84 条效果登记表 —— 唯一真源
 *
 * ⚠️ 这个文件由 `scripts/gen-effects.mjs` 从 docs/视觉特效方案-v3.md 的表格生成。
 *    **不要手改**：改文档 → 重跑脚本。这样"文档说的"和"代码做的"不会分叉。
 *
 * 字段：
 *   verb          归到 12 个动作语法之一（方案 §3.5）；null = 非动效类
 *   tier          core = 核心 30（必须做）；ext = 扩展 54（按屏启用）
 *   heavy         需要加载外部资产（3D / 大图）
 *   motion        是否属于动效（受 prefers-reduced-motion 管辖）
 *   offByDefault  默认关闭（随机/时钟依赖，会让视觉基线不可复现）
 *
 * 用法（判断只有一处，不要散落成 shouldRenderEffect()）：
 *   import { effectOn } from '@ash/ui';
 *   effectOn('E32', richness)  // → boolean
 */

export type EffectId = keyof typeof EFFECTS;
export type EffectTier = 'core' | 'ext';

export interface EffectSpec {
  /** 中文名（与方案文档一致） */
  readonly name: string;
  /** 12 动词之一 */
  readonly verb: string | null;
  readonly tier: EffectTier;
  readonly heavy: boolean;
  readonly motion: boolean;
  readonly offByDefault?: boolean;
}

export const EFFECTS = {
  E01: { name: '极光视差', verb: 'M', tier: 'core', heavy: false, motion: true },
  E02: { name: '顶部光锥', verb: null, tier: 'ext', heavy: false, motion: false },
  E03: { name: '路由色温', verb: 'M', tier: 'ext', heavy: false, motion: true, offByDefault: true },
  E04: { name: '颗粒相位', verb: null, tier: 'ext', heavy: false, motion: false, offByDefault: true },
  E05: { name: '时刻色温', verb: 'M', tier: 'ext', heavy: false, motion: true, offByDefault: true },
  E06: { name: '滚动雾化', verb: 'V05', tier: 'ext', heavy: false, motion: true },
  E07: { name: 'Hairline 边', verb: null, tier: 'core', heavy: false, motion: false },
  E08: { name: '三段式阴影', verb: null, tier: 'core', heavy: false, motion: false },
  E09: { name: '顶光渐变', verb: null, tier: 'core', heavy: false, motion: false },
  E10: { name: '边缘色散', verb: null, tier: 'ext', heavy: false, motion: false },
  E11: { name: '内发光', verb: 'M', tier: 'ext', heavy: false, motion: true },
  E12: { name: '玻璃指纹', verb: 'V08', tier: 'ext', heavy: false, motion: true },
  E13: { name: '表面颗粒', verb: null, tier: 'core', heavy: false, motion: false },
  E14: { name: '浮层景深', verb: 'V04', tier: 'ext', heavy: false, motion: true },
  E15: { name: '光泽扫过', verb: 'V08', tier: 'ext', heavy: false, motion: true },
  E16: { name: '共享元素转场', verb: 'V03', tier: 'core', heavy: false, motion: true },
  E17: { name: '主题圆形揭示', verb: 'V12', tier: 'ext', heavy: false, motion: true },
  E18: { name: 'FLIP 重排', verb: 'V02', tier: 'core', heavy: false, motion: true },
  E19: { name: '梯度揭示', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E20: { name: '手势回弹', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E21: { name: '长按预览', verb: 'V10', tier: 'ext', heavy: false, motion: true },
  E22: { name: '滚动吸附', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E23: { name: '顶栏压缩', verb: 'V02', tier: 'core', heavy: false, motion: true },
  E24: { name: '浮层拖拽物理', verb: 'V02', tier: 'core', heavy: false, motion: true },
  E25: { name: '纵深视差', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E26: { name: '分段切换交叉淡入', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E27: { name: '惯性横向卡片', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E28: { name: '墨迹描线', verb: 'V07', tier: 'core', heavy: false, motion: true },
  E29: { name: '面积晕染', verb: 'V05', tier: 'core', heavy: false, motion: true },
  E30: { name: '玻璃数值胶囊', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E31: { name: '环扫入场', verb: 'V08', tier: 'core', heavy: false, motion: true },
  E32: { name: '肌肉热晕', verb: 'V05', tier: 'core', heavy: false, motion: true },
  E33: { name: '配速行进光点', verb: 'V06', tier: 'ext', heavy: false, motion: true },
  E34: { name: '热力密度晕', verb: 'V05', tier: 'ext', heavy: false, motion: true },
  E35: { name: '幽灵对比线', verb: 'V07', tier: 'core', heavy: false, motion: true },
  E36: { name: '目标带', verb: null, tier: 'core', heavy: false, motion: false },
  E37: { name: '差值箭头', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E38: { name: '迷你线呼吸', verb: 'M', tier: 'ext', heavy: false, motion: true },
  E39: { name: '刻度仪器感', verb: null, tier: 'core', heavy: false, motion: false },
  E40: { name: '按压光环', verb: 'V09', tier: 'core', heavy: false, motion: true },
  E41: { name: '骨架↔内容交叉', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E42: { name: 'Toast 从胶囊浮出', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E43: { name: '成功勾线', verb: 'V07', tier: 'ext', heavy: false, motion: true },
  E44: { name: '同步脉冲', verb: 'M', tier: 'ext', heavy: false, motion: true },
  E45: { name: '空态线描', verb: 'V07', tier: 'core', heavy: false, motion: true },
  E46: { name: '校验滑入', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E47: { name: 'CSS 3D 倾斜', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E48: { name: '进入视口后 3D', verb: 'V01', tier: 'ext', heavy: true, motion: true },
  E49: { name: '3D calm 静态版', verb: null, tier: 'ext', heavy: true, motion: false },
  E50: { name: '深度分层视差', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E51: { name: '指示珠滑动', verb: 'V02', tier: 'core', heavy: false, motion: true },
  E52: { name: '珠的形变（Squash）', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E53: { name: '选中文字的迁移', verb: 'V01', tier: 'core', heavy: false, motion: true },
  E54: { name: '按压深度', verb: 'V09', tier: 'core', heavy: false, motion: true },
  E55: { name: '磁吸主按钮', verb: 'V10', tier: 'ext', heavy: false, motion: true },
  E56: { name: '按钮内文字变形', verb: 'V03', tier: 'core', heavy: false, motion: true },
  E57: { name: '长按连续触发', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E58: { name: '步进里程表', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E59: { name: '分段控件实位滑动', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E60: { name: '开关抛掷', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E61: { name: '滑块拇指生长', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E62: { name: '滑块端点阻尼', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E63: { name: '滑动行操作', verb: 'V02', tier: 'core', heavy: false, motion: true },
  E64: { name: '下拉刷新', verb: 'V07', tier: 'core', heavy: false, motion: true },
  E65: { name: '底部弹层', verb: 'V01+V04', tier: 'core', heavy: false, motion: true },
  E66: { name: '弹层拖拽关闭', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E67: { name: '多选批处理条', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E68: { name: '撤销时间窗', verb: 'V11', tier: 'ext', heavy: false, motion: true },
  E69: { name: '长按预览', verb: 'V10', tier: 'ext', heavy: false, motion: true },
  E70: { name: '拖拽排序', verb: 'V10', tier: 'ext', heavy: false, motion: true },
  E71: { name: '选择器滚轮', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E72: { name: '日期条横向滑动', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E73: { name: '输入聚焦展开', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E74: { name: '校验滑入', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E75: { name: '键盘数字键帽', verb: 'V09', tier: 'ext', heavy: false, motion: true },
  E76: { name: 'Tab 切换方向感', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E77: { name: '表格就地编辑', verb: 'V01', tier: 'ext', heavy: false, motion: true },
  E78: { name: '复制/长按菜单', verb: 'V10', tier: 'ext', heavy: false, motion: true },
  E79: { name: '焦点环行进', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E80: { name: '手势边缘返回', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E81: { name: '确认危险操作', verb: 'V02', tier: 'ext', heavy: false, motion: true },
  E82: { name: '列表滚动位置记忆', verb: null, tier: 'ext', heavy: false, motion: false },
  E83: { name: '点击涟漪的下沉版', verb: 'V09', tier: 'ext', heavy: false, motion: true },
  E84: { name: '触觉映射', verb: null, tier: 'ext', heavy: false, motion: false },
} as const satisfies Record<string, EffectSpec>;

export const EFFECT_IDS = Object.keys(EFFECTS) as EffectId[];

export const CORE_EFFECT_IDS = EFFECT_IDS.filter((id) => EFFECTS[id].tier === 'core');

/** 12 个动作语法（方案 §3.5）——任何效果的 verb 必须落在这里或为 null */
export const MOTION_VERBS = [
  'V01', 'V02', 'V03', 'V04', 'V05', 'V06',
  'V07', 'V08', 'V09', 'V10', 'V11', 'V12',
] as const;

export type MotionVerb = (typeof MOTION_VERBS)[number];

export interface EffectDecisionInput {
  /** 现有三档总闸（lib/richness.ts 的 resolveRichness 结果） */
  readonly richness: 'calm' | 'standard' | 'full';
  /** 系统是否要求减少动效 */
  readonly reducedMotion?: boolean;
  /** 开发/排障用：显式关掉的效果 id（来自 <html data-fx-off>） */
  readonly killed?: readonly string[];
}

/**
 * 单点裁决：这个效果此刻该不该生效。
 *
 * 规则（方案 §9.2 / §13.2c）：
 *   · 被显式杀死 → 否
 *   · calm 档 → 只有 core 且非 motion 的效果生效（静态完整版）
 *   · standard 档 → 非 heavy 生效（无 3D、无滚动驱动）
 *   · reducedMotion → motion 类效果交给各自的降级形态（CSS 已处理），此处不额外拦
 */
export function effectOn(id: EffectId, input: EffectDecisionInput): boolean {
  const spec: EffectSpec = EFFECTS[id];
  if (input.killed?.includes(id)) return false;
  if (spec.offByDefault && input.richness !== 'full') return false;
  if (input.richness === 'calm') return spec.tier === 'core' && !spec.motion;
  if (input.richness === 'standard') return !spec.heavy;
  return true;
}
