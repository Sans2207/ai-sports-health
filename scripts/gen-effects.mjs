// 生成 packages/ui/src/effects.ts
// 唯一真源：从 docs/视觉特效方案-v3.md 的效果表格解析，保证"文档 ↔ 代码"同源。
// 运行：node scripts/gen-effects.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DOC = path.join(ROOT, 'docs/视觉特效方案-v3.md');
const OUT = path.join(ROOT, 'packages/ui/src/effects.ts');

const doc = fs.readFileSync(DOC, 'utf8').split(/\r?\n/);

/** 核心 30（方案 §4.0） */
const CORE = new Set([
  'E07', 'E08', 'E09', 'E13',
  'E16', 'E18', 'E19', 'E23', 'E24', 'E25',
  'E28', 'E29', 'E30', 'E31', 'E32', 'E35', 'E36', 'E39',
  'E51', 'E53', 'E54', 'E56', 'E63', 'E64', 'E65',
  'E40', 'E41', 'E42',
  'E01', 'E45',
]);

/** 需要加载外部资产（3D/图片）的效果 */
const HEAVY = new Set(['E48', 'E49']);

/** 默认关闭：随机/时钟依赖，会让视觉基线不可复现（方案 §4.0） */
const OFF_BY_DEFAULT = new Set(['E03', 'E04', 'E05']);

/** 归一化动词：`M(\`ambient\`)` → M；`V01+V04` → V01+V04；`—` → null */
function normalizeVerb(raw) {
  const v = raw.replace(/\s+/g, ' ').trim();
  if (!v || v === '—' || v === '-' || v === '–') return null;
  const m = v.match(/^([MV]\d{0,2}(?:\s*\+\s*[MV]\d{0,2})*)/);
  if (!m) return null;
  return m[1].replace(/\s+/g, '');
}

const seen = new Map();
for (const line of doc) {
  // | E01 ★ | 极光视差 | M(`ambient`) | ... |
  const m = line.match(/^\|\s*(E\d{2})\s*★?\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|/);
  if (!m) continue;
  const id = m[1];
  if (seen.has(id)) continue;
  seen.set(id, {
    id,
    name: m[2].replace(/\*\*/g, '').trim(),
    verb: normalizeVerb(m[3]),
  });
}

const ids = [...seen.keys()].sort();
const missing = [];
for (let i = 1; i <= 84; i++) {
  const id = 'E' + String(i).padStart(2, '0');
  if (!seen.has(id)) missing.push(id);
}

const entries = ids.map((id) => {
  const e = seen.get(id);
  const tier = CORE.has(id) ? 'core' : 'ext';
  const heavy = HEAVY.has(id);
  const motion = e.verb !== null;
  const off = OFF_BY_DEFAULT.has(id);
  const flags = [
    `verb: ${e.verb ? `'${e.verb}'` : 'null'}`,
    `tier: '${tier}'`,
    `heavy: ${heavy}`,
    `motion: ${motion}`,
  ];
  if (off) flags.push('offByDefault: true');
  return `  ${id}: { name: '${e.name}', ${flags.join(', ')} },`;
});

const body = `/**
 * 84 条效果登记表 —— 唯一真源
 *
 * ⚠️ 这个文件由 \`scripts/gen-effects.mjs\` 从 docs/视觉特效方案-v3.md 的表格生成。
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
${entries.join('\n')}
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
`;

fs.writeFileSync(OUT, body, 'utf8');
console.log(`[gen-effects] 写入 ${path.relative(ROOT, OUT)}`);
console.log(`[gen-effects] 解析到 ${ids.length} 条效果（core ${CORE.size} / ext ${ids.length - CORE.size}）`);
if (missing.length) console.log(`[gen-effects] ⚠️ 文档缺失：${missing.join(', ')}`);
const nullVerbs = ids.filter((id) => seen.get(id).verb === null);
if (nullVerbs.length) console.log(`[gen-effects] 非动效类（verb=null）：${nullVerbs.join(', ')}`);