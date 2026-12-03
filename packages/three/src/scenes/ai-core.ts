/**
 * S12 · AI 光核的纯计算（规格 §19.2「AI /ai」行、§19.3 S12）
 *
 * 规格原话：「一枚 shader 光球：待机时缓慢呼吸，AI 思考时加速脉动并变色（蓝→紫），
 * 语音播放时随音量起伏。是全站唯一的『活物』」。
 * 技术栏给的是「@paper-design/shaders 或**自定义 GLSL（30 行内）**」——
 * 本文件 + `AiCoreOrb.tsx` 走后者（`shaders` 包不可用，见 MANIFEST「未引入的依赖」）。
 *
 * ── 四要素登记（§19.1④，动工前先写）────────────────────────────────
 *  挂载点  ：AI 对话页 /ai 顶部（`AiCoreOrb`，该页唯一的主角效果）
 *  数据语义：`state` = 对话状态机（idle / thinking / speaking），
 *            `volume` = 语音播放音量 0~1。**光核不构成任何健康结论**，
 *            它只是"AI 现在在干嘛"的状态指示 —— 删掉不丢任何读数
 *  代价    ：1 个 draw call + 1 个球体（48×32 → 3072 三角面）；
 *            每帧只写 7 个 uniform，零几何重建、零 GC；
 *            full 档常驻出帧，standard 档仅在 thinking/speaking 期间出帧
 *  降级替身：calm 档 → **不建画布**，改渲染一个同色系的 DOM 光点
 *            （颜色依旧区分思考/说话，规格 §16.4④「降级不是少看一个信息」）
 * ────────────────────────────────────────────────────────────────
 *
 * 不 import three / React —— 状态映射、音量清洗、颜色插值全是纯算术，
 * 于是能被 `node --test` 直接锁住（3D 组件本身测不了）。
 */

import { clamp01 } from '../plate-summary.ts';
import type { EffectQuality } from './quality.ts';

/** 光核状态（对话状态机的三个可见态） */
export type AiCoreState = 'idle' | 'thinking' | 'speaking';

/** 单个状态的脉动剖面 */
export interface AiCoreProfile {
  /** 基础脉动频率（Hz）。0.22Hz ≈ 4.5 秒一次呼吸 */
  frequency: number;
  /** 频率随音量上浮的量（Hz）。idle 为 0：待机不该被音量打扰 */
  frequencyGain: number;
  /** 基础幅度 0~1（球半径的相对起伏，0.06 = ±6%） */
  amplitude: number;
  /** 幅度随音量上浮的量 */
  amplitudeGain: number;
  /** 色带起点（蓝） */
  colorFrom: string;
  /** 色带终点（紫） */
  colorTo: string;
  /**
   * 该状态在「蓝→紫」色带上的基准位置 0~1。
   * 0 = 纯蓝（待机），1 = 纯紫（思考），说话取中间偏蓝的 0.28。
   */
  blend: number;
  /** 是否随音量起伏（只有 speaking 为 true） */
  volumeReactive: boolean;
  /** 自发光基准强度 */
  glow: number;
}

/**
 * 三个状态的剖面。
 *
 * 数值怎么定的：
 *  - **idle 0.22Hz**：比人的静息呼吸（≈0.25Hz）再慢一点，慢到"像在呼吸"而
 *    不像"在闪烁"。幅度 ±6% 是"能看出在动、但不抢戏"的临界值
 *  - **thinking 1.6Hz**：明显加速（≈7 倍），配合推到紫 —— 规格要的
 *    「加速脉动并变色」两件事同时发生，用户余光就能察觉状态切换
 *  - **speaking**：频率与幅度都随音量走（音量 0 时退化成"轻微起伏"，
 *    而不是彻底静止 —— 静音播放时球不动会被误读成"卡住了"）
 */
export const AI_CORE_PROFILES: Record<AiCoreState, AiCoreProfile> = {
  idle: {
    frequency: 0.22,
    frequencyGain: 0,
    amplitude: 0.06,
    amplitudeGain: 0,
    colorFrom: '#3B82F6',
    colorTo: '#A855F7',
    blend: 0,
    volumeReactive: false,
    glow: 0.32,
  },
  thinking: {
    frequency: 1.6,
    frequencyGain: 0.9,
    amplitude: 0.1,
    amplitudeGain: 0.1,
    colorFrom: '#3B82F6',
    colorTo: '#A855F7',
    blend: 1,
    volumeReactive: false,
    glow: 0.62,
  },
  speaking: {
    frequency: 1.1,
    frequencyGain: 2.6,
    amplitude: 0.08,
    amplitudeGain: 0.34,
    colorFrom: '#3B82F6',
    colorTo: '#A855F7',
    blend: 0.28,
    volumeReactive: true,
    glow: 0.5,
  },
};

/** 参数硬边界：着色器 uniform 越界会把画面画穿，所以这里再夹一道 */
export const AI_CORE_LIMITS = {
  frequency: [0.05, 6] as const,
  amplitude: [0, 0.4] as const,
  glow: [0, 1.6] as const,
  blend: [0, 1] as const,
} as const;

/** 一次脉动算出来的结果（组件把它拆成 uniform 写进材质） */
export interface AiCorePulse {
  /** 归一化后的状态（未知状态已兜底为 idle） */
  state: AiCoreState;
  /** 清洗后的音量 0~1 */
  volume: number;
  /** 脉动频率 Hz */
  frequency: number;
  /** 脉动幅度 0~1 */
  amplitude: number;
  /** 蓝→紫 的插值位置 0~1 */
  blend: number;
  /** 当前颜色（`#RRGGBB`） */
  color: string;
  /** 自发光强度 */
  glow: number;
  /** 球半径缩放（1 ± amplitude） */
  scale: number;
  /** 归一化相位 0~1（给 DOM 替身与调试用） */
  phase: number;
}

/* ------------------------------------------------------------------ */
/* 输入清洗                                                             */
/* ------------------------------------------------------------------ */

/**
 * 状态兜底：**任何不认识的状态一律按 idle 处理**。
 *
 * 为什么不是抛错：光核是氛围层（§19.1③），状态机将来加新态（比如 'error'、
 * 'tool-calling'）时不该让整页白屏。兜底成 idle 的代价是"动效不对"，
 * 而抛错的代价是"AI 页打不开" —— 后者不可接受。
 * 大小写与空白一律容忍：后端/`'Thinking '` 这类脏值很常见。
 */
export function resolveAiCoreState(value: unknown): AiCoreState {
  if (typeof value !== 'string') return 'idle';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'thinking' || normalized === 'speaking' || normalized === 'idle') return normalized;
  return 'idle';
}

/** 音量清洗：NaN / 负数 / >1 一律夹到 [0,1]（>1 按满音量，不是按 0） */
export function sanitizeVolume(value: number | null | undefined): number {
  if (value == null) return 0;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return clamp01(numeric);
}

function clampRange(value: number, range: readonly [number, number], fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < range[0]) return range[0];
  if (value > range[1]) return range[1];
  return value;
}

/* ------------------------------------------------------------------ */
/* 状态 → 频率 / 幅度 / 颜色                                            */
/* ------------------------------------------------------------------ */

/** 脉动频率（Hz）。speaking 且音量拉满时最快，idle 恒为自身基础频率 */
export function pulseFrequency(state: AiCoreState, volume = 0): number {
  const profile = AI_CORE_PROFILES[state] ?? AI_CORE_PROFILES.idle;
  const gain = profile.volumeReactive ? sanitizeVolume(volume) : 0;
  return clampRange(profile.frequency + profile.frequencyGain * gain, AI_CORE_LIMITS.frequency, profile.frequency);
}

/** 脉动幅度 0~1（球半径的相对起伏量） */
export function pulseAmplitude(state: AiCoreState, volume = 0): number {
  const profile = AI_CORE_PROFILES[state] ?? AI_CORE_PROFILES.idle;
  const gain = profile.volumeReactive ? sanitizeVolume(volume) : 0;
  return clampRange(profile.amplitude + profile.amplitudeGain * gain, AI_CORE_LIMITS.amplitude, profile.amplitude);
}

/**
 * 蓝→紫 的插值位置。
 *
 * speaking 时**随音量往紫再推一点**（最多 +0.22）：说话越响颜色越"热"，
 * 与幅度起伏同向，两个通道一起动才像"在发声"。
 */
export function aiCoreBlend(state: AiCoreState, volume = 0): number {
  const profile = AI_CORE_PROFILES[state] ?? AI_CORE_PROFILES.idle;
  const extra = profile.volumeReactive ? 0.22 * sanitizeVolume(volume) : 0;
  return clampRange(profile.blend + extra, AI_CORE_LIMITS.blend, profile.blend);
}

/** 解析 `#RRGGBB`（也接受 `#RGB`）；非法输入返回 null，交给调用方兜底 */
export function parseHexColor(hex: string): { r: number; g: number; b: number } | null {
  if (typeof hex !== 'string') return null;
  const raw = hex.trim().replace(/^#/, '');
  const full = raw.length === 3 ? raw.replace(/./g, (c) => c + c) : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function toHex(channel: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(channel)));
  return clamped.toString(16).padStart(2, '0');
}

/**
 * 两个十六进制色插值。
 *
 * 在 **sRGB 数值上直接线性插值**（不做 gamma 校正）：这里是发光体的颜色，
 * 中间色偏暗一点反而更像"蓝紫之间的过渡"，而且省掉一次 pow/帧。
 * 任一端非法 → 返回另一端；两端都非法 → 返回起点兜底色。
 */
export function mixHex(from: string, to: string, t: number): string {
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  if (!a && !b) return '#3B82F6';
  if (!a) return to;
  if (!b) return from;
  const k = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  return `#${toHex(a.r + (b.r - a.r) * k)}${toHex(a.g + (b.g - a.g) * k)}${toHex(a.b + (b.b - a.b) * k)}`;
}

/** 当前状态的颜色（`#RRGGBB`） */
export function aiCoreColor(state: AiCoreState, volume = 0): string {
  const profile = AI_CORE_PROFILES[state] ?? AI_CORE_PROFILES.idle;
  return mixHex(profile.colorFrom, profile.colorTo, aiCoreBlend(state, volume));
}

/* ------------------------------------------------------------------ */
/* 逐帧采样                                                             */
/* ------------------------------------------------------------------ */

/**
 * 当前脉动偏移 ∈ [−amplitude, +amplitude]。
 *
 * 用 `t × frequency` 而不是累加相位：这样状态切换时（频率突变）
 * 波形不会"跳一下"—— 相位会连续地从新频率接着走。
 * NaN 时间按 0 处理（sin(NaN) 在 GPU 上是未定义行为）。
 */
export function pulseOffset(state: AiCoreState, volume: number, timeSeconds: number): number {
  const amplitude = pulseAmplitude(state, volume);
  const frequency = pulseFrequency(state, volume);
  const t = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  return amplitude * Math.sin(2 * Math.PI * frequency * t);
}

/** 归一化相位 0~1（一个脉动周期内的位置） */
export function pulsePhase(frequency: number, timeSeconds: number): number {
  const f = Number.isFinite(frequency) ? frequency : 0;
  const t = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  const raw = (t * f) % 1;
  return raw < 0 ? raw + 1 : raw;
}

/** 一次算齐全套 uniform（组件每帧调一次，纯函数、零分配之外的开销） */
export function aiCorePulse(state: AiCoreState, volume: number, timeSeconds: number): AiCorePulse {
  const resolved = resolveAiCoreState(state);
  const cleanVolume = sanitizeVolume(volume);
  const profile = AI_CORE_PROFILES[resolved] ?? AI_CORE_PROFILES.idle;
  const frequency = pulseFrequency(resolved, cleanVolume);
  const amplitude = pulseAmplitude(resolved, cleanVolume);
  const blend = aiCoreBlend(resolved, cleanVolume);
  const offset = pulseOffset(resolved, cleanVolume, timeSeconds);

  // 自发光跟着波形走：波峰更亮、波谷更暗，这是"呼吸"能被看见的主要原因
  // （单纯缩放半径在小球上只有 1~2 px 的差别，亮度变化才是主体）
  const glow = clampRange(
    profile.glow + 1.8 * offset + (profile.volumeReactive ? 0.35 * cleanVolume : 0),
    AI_CORE_LIMITS.glow,
    profile.glow,
  );

  return {
    state: resolved,
    volume: cleanVolume,
    frequency,
    amplitude,
    blend,
    color: mixHex(profile.colorFrom, profile.colorTo, blend),
    glow,
    scale: 1 + offset,
    phase: pulsePhase(frequency, timeSeconds),
  };
}

/* ------------------------------------------------------------------ */
/* 出帧策略（§16.4③「静止场景不烧电」）                                 */
/* ------------------------------------------------------------------ */

export interface AiCoreFramePolicy {
  /** 是否建 WebGL 画布 */
  canvas: boolean;
  /** 是否允许常驻出帧（连续动画） */
  continuous: boolean;
  /** 人类可读的原因（界面上要能解释为什么没动） */
  reason: string;
}

/**
 * 定策略。三条规则的优先级从强到弱：
 *
 *  ① calm 档（能力不足 / flag 关 / 低端机）→ **不建画布**，走 DOM 光点
 *  ② reduced-motion → 建画布但**不常驻出帧**：颜色照旧区分状态
 *     （规格 §18.7「prefers-reduced-motion 下全部动效静止/降级，无内容缺失」）
 *  ③ standard 档 → 只在 thinking / speaking 期间出帧；**idle 定格**
 *     （§19.4：standard 档的动效必须是有限时长的；待机呼吸是无限长的，
 *      所以待机时把画面冻在相位 0 —— 球照样在，只是不喘）
 *     full 档才允许"一直呼吸"，它本来就是全站唯一的常驻动效
 */
export function aiCoreFramePolicy(input: {
  quality: EffectQuality;
  state: AiCoreState;
  reducedMotion?: boolean;
}): AiCoreFramePolicy {
  const state = resolveAiCoreState(input.state);

  if (input.quality === 'calm') {
    return { canvas: false, continuous: false, reason: '当前档位为 calm，光核改用纯 CSS 光点呈现' };
  }

  if (input.reducedMotion) {
    return { canvas: true, continuous: false, reason: '系统要求减少动效，光核已静止（颜色仍区分状态）' };
  }

  if (input.quality === 'full') {
    return { canvas: true, continuous: true, reason: 'full 档：光核常驻呼吸' };
  }

  // standard 档
  if (state === 'idle') {
    return { canvas: true, continuous: false, reason: 'standard 档：待机光核定格，仅在思考/说话时出帧' };
  }
  return { canvas: true, continuous: true, reason: `standard 档：${state === 'thinking' ? '思考' : '说话'}期间出帧` };
}

/* ------------------------------------------------------------------ */
/* 无障碍文案（画布给不了读屏信息，文案必须由外层提供）                   */
/* ------------------------------------------------------------------ */

/**
 * 光核的无障碍描述。
 *
 * 注意这里**只描述状态，不描述数值**：光核不含健康数据，
 * 硬凑一句"光核亮度 0.62"对读屏用户是无意义的噪声。
 */
export function aiCoreLabel(state: AiCoreState, volume = 0): string {
  const resolved = resolveAiCoreState(state);
  if (resolved === 'thinking') return 'AI 助手正在思考';
  if (resolved === 'speaking') {
    return sanitizeVolume(volume) > 0.05 ? 'AI 助手正在语音回复' : 'AI 助手正在回复';
  }
  return 'AI 助手待机中';
}
