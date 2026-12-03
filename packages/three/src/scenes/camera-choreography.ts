/**
 * S6 · 相机接力的关键帧编排（规格 §16.2 S6）
 *
 * 规格原话：「换页相机从哑铃"飞"到下一场景，**零重建零黑帧**」，
 * 构成是「唯一 `<Canvas>` portal 到 body + `View` 多视口」。
 *
 * ⚠️ 本项目对这条做了一个**必须说清的解释**：
 *   「零重建零黑帧」的收益来自"只有一个 WebGL 上下文"（§16.4①）。
 *   如果为了"同时看到两个场景"而开两个 Canvas，就等于把这条红线破了 ——
 *   而且多 Canvas 在低端机上必掉帧。所以这里的 S6 实现成**相机路径编排**：
 *   一个 Canvas 里，同一时刻只挂载一个场景（其余的卸载），
 *   相机在关键帧之间做插值飞行，落位与卸载**发生在同一帧**，
 *   用户看到的是"镜头飞过去 → 新场景已在那个机位上"，而不是黑一下。
 *
 * 所以本文件是**纯函数**：输入一组步骤，输出关键帧序列 + 采样器。
 * 它不知道 three、不知道 React、不知道 Canvas —— 于是可以完全脱离浏览器单测。
 */

/** 一个 3D 位姿（相机位置 + 看向的目标点） */
export interface CameraPose {
  /** 相机位置 [x, y, z] */
  position: [number, number, number];
  /** 注视点 [x, y, z] */
  target: [number, number, number];
  /** 垂直视场角（度） */
  fov?: number;
}

/** 接力中的一站：切到某个场景、用什么机位、飞多久、停多久 */
export interface ChoreographyStep {
  /** 场景标识（与宿主注册的场景 id 对应） */
  scene: string;
  /** 落位机位 */
  pose: CameraPose;
  /** 飞入本场景的时长（毫秒）。默认 1200 */
  durationMs?: number;
  /** 落位后停留时长（毫秒）。默认 0 */
  holdMs?: number;
  /** 本场景的可访问文本摘要（画布给不了读屏信息，文案随场景走） */
  summary?: string;
}

export type EasingName = 'easeInOutCubic' | 'easeOutCubic' | 'linear';

export const DEFAULT_FLIGHT_MS = 1200;
export const DEFAULT_HOLD_MS = 0;

/** 一个关键帧：从 `fromPose` 飞到 `toPose`，耗时 `durationMs` */
export interface CameraKeyframe {
  index: number;
  /** 本帧结束时所处的场景 */
  scene: string;
  /** 本帧起始时间（毫秒，相对于整段接力开始） */
  timeMs: number;
  /** 本帧时长（毫秒） */
  durationMs: number;
  /** 落位后停留到什么时候（毫秒，绝对时间） */
  holdUntilMs: number;
  fromPose: CameraPose;
  toPose: CameraPose;
  easing: EasingName;
  summary?: string;
}

/** 整段接力 */
export interface CameraChoreography {
  keyframes: CameraKeyframe[];
  /** 总时长（含停留，毫秒） */
  totalDurationMs: number;
  /** 经过的场景顺序（去重后按首次出现） */
  scenes: string[];
}

/* ------------------------------------------------------------------ */
/* 缓动（纯函数，可单测）                                              */
/* ------------------------------------------------------------------ */

export function applyEasing(easing: EasingName, t: number): number {
  const x = Math.min(Math.max(Number.isFinite(t) ? t : 0, 0), 1);

  switch (easing) {
    case 'linear':
      return x;
    case 'easeOutCubic':
      // 起手快、收尾慢：镜头"扑"到位后稳住，不会有橡皮筋回弹
      return 1 - Math.pow(1 - x, 3);
    case 'easeInOutCubic':
    default:
      // 两头慢中间快：起飞与落地都轻，长途飞行不晕
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
}

/* ------------------------------------------------------------------ */
/* 插值                                                                */
/* ------------------------------------------------------------------ */

export function lerpNumber(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export function lerpPose(from: CameraPose, to: CameraPose, t: number): CameraPose {
  const fov = from.fov != null || to.fov != null ? lerpNumber(from.fov ?? 50, to.fov ?? 50, t) : undefined;

  return {
    position: [
      lerpNumber(from.position[0], to.position[0], t),
      lerpNumber(from.position[1], to.position[1], t),
      lerpNumber(from.position[2], to.position[2], t),
    ],
    target: [
      lerpNumber(from.target[0], to.target[0], t),
      lerpNumber(from.target[1], to.target[1], t),
      lerpNumber(from.target[2], to.target[2], t),
    ],
    ...(fov != null ? { fov } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* 编排                                                                */
/* ------------------------------------------------------------------ */

/**
 * 由步骤序列生成关键帧序列。
 *
 * 约定（组件与单测共用）：
 *  - `keyframes[0].timeMs === 0`，且时间**严格单调递增**
 *  - 第 i 帧的 `toPose` 等于第 i+1 帧的 `fromPose`（航线连续，没有断点）
 *  - `holdUntilMs = timeMs + durationMs + holdMs`，且 ≤ 下一帧的 timeMs
 *  - 单个步骤的 duration/hold 为 NaN 或负数时归零（不让脏数据把画面甩飞）
 *  - 空步骤 → 空关键帧，totalDurationMs = 0（播放器什么都不做）
 */
export function buildCameraChoreography(
  steps: readonly ChoreographyStep[],
  options: { easing?: EasingName; defaultDurationMs?: number; defaultHoldMs?: number } = {},
): CameraChoreography {
  const {
    easing = 'easeInOutCubic',
    defaultDurationMs = DEFAULT_FLIGHT_MS,
    defaultHoldMs = DEFAULT_HOLD_MS,
  } = options;

  if (steps.length === 0) {
    return { keyframes: [], totalDurationMs: 0, scenes: [] };
  }

  const safeMs = (value: number | undefined, fallback: number) => {
    if (value == null || !Number.isFinite(value) || value < 0) return fallback;
    return value;
  };

  const keyframes: CameraKeyframe[] = [];
  const scenes: string[] = [];

  let cursor = 0;
  // 第 0 帧没有"上一站"，从自己的目标机位出发（原地起飞，不飞入）
  let previousPose: CameraPose | null = null;

  steps.forEach((step, index) => {
    const durationMs = safeMs(step.durationMs, defaultDurationMs);
    const holdMs = safeMs(step.holdMs, defaultHoldMs);
    const fromPose = previousPose ?? step.pose;

    keyframes.push({
      index,
      scene: step.scene,
      timeMs: cursor,
      durationMs,
      holdUntilMs: cursor + durationMs + holdMs,
      fromPose,
      toPose: step.pose,
      easing,
      ...(step.summary != null ? { summary: step.summary } : {}),
    });

    if (!scenes.includes(step.scene)) scenes.push(step.scene);

    cursor += durationMs + holdMs;
    previousPose = step.pose;
  });

  const last = keyframes[keyframes.length - 1]!;

  return {
    keyframes,
    totalDurationMs: last.holdUntilMs,
    scenes,
  };
}

/* ------------------------------------------------------------------ */
/* 采样                                                                */
/* ------------------------------------------------------------------ */

export interface ChoreographySample {
  /** 当前应当显示的场景（落位帧与它的停留段都算） */
  scene: string;
  /** 插值后的机位 */
  pose: CameraPose;
  /** 命中的关键帧下标 */
  keyframeIndex: number;
  /** 该帧内的进度 0~1（已缓动） */
  progress: number;
  /** 是否还在飞行途中（false = 停在某站的机位上） */
  inFlight: boolean;
  /** 是否已经整段结束（时间越过 totalDurationMs） */
  finished: boolean;
  /** 该站的可访问摘要 */
  summary?: string;
}

const EMPTY_POSE: CameraPose = { position: [0, 0, 5], target: [0, 0, 0] };

/**
 * 按时间采样当前机位与场景。
 *
 * 这是 S6 的"同一时刻只挂一个场景"的判定源：
 * 调用方拿 `sample.scene` 去挑要渲染的那一个场景组件即可。
 *
 * 边界：
 *  - t < 0 → 第一帧的起始机位（第一站）
 *  - t ≥ totalDurationMs → 最后一帧的落位机位，且 `finished = true`
 *  - 落在某帧的停留段 → `inFlight = false`，进度记为 1
 */
export function sampleChoreography(choreo: CameraChoreography, timeMs: number): ChoreographySample {
  const { keyframes, totalDurationMs } = choreo;

  if (keyframes.length === 0) {
    return {
      scene: '',
      pose: EMPTY_POSE,
      keyframeIndex: -1,
      progress: 0,
      inFlight: false,
      finished: true,
    };
  }

  const t = Number.isFinite(timeMs) ? Math.max(timeMs, 0) : 0;

  for (const keyframe of keyframes) {
    const isLast = keyframe.index === keyframes.length - 1;
    const frameEnd = keyframe.timeMs + keyframe.durationMs;

    // 飞行段（含起点，不含终点）
    if (t >= keyframe.timeMs && t < frameEnd) {
      const raw = keyframe.durationMs > 0 ? (t - keyframe.timeMs) / keyframe.durationMs : 1;
      const progress = applyEasing(keyframe.easing, raw);

      return {
        // 飞行途中仍显示"目的地"场景：与卸载同帧落位，避免黑帧
        scene: keyframe.scene,
        pose: lerpPose(keyframe.fromPose, keyframe.toPose, progress),
        keyframeIndex: keyframe.index,
        progress,
        inFlight: true,
        finished: false,
        ...(keyframe.summary != null ? { summary: keyframe.summary } : {}),
      };
    }

    // 停留段
    if (t >= frameEnd && (t < keyframe.holdUntilMs || (isLast && t < totalDurationMs))) {
      return {
        scene: keyframe.scene,
        pose: keyframe.toPose,
        keyframeIndex: keyframe.index,
        progress: 1,
        inFlight: false,
        finished: false,
        ...(keyframe.summary != null ? { summary: keyframe.summary } : {}),
      };
    }
  }

  const last = keyframes[keyframes.length - 1]!;
  return {
    scene: last.scene,
    pose: last.toPose,
    keyframeIndex: last.index,
    progress: 1,
    inFlight: false,
    finished: true,
    ...(last.summary != null ? { summary: last.summary } : {}),
  };
}

/**
 * 某一时刻应该挂载的场景下标（`keyframes` 里的 index）。
 *
 * 给播放器用的便捷函数：本文件其余部分不知道宿主怎么组织场景列表，
 * 只保证"同一时刻恰好一个 index"。这样单 Canvas 的约束由数据保证，
 * 而不是靠组件作者记得别渲染两个。
 */
export function activeSceneIndex(choreo: CameraChoreography, timeMs: number): number {
  return sampleChoreography(choreo, timeMs).keyframeIndex;
}

/** 把整段接力压成一句可访问文本（3D 画布给不了读屏信息） */
export function choreographySummary(choreo: CameraChoreography): string {
  if (choreo.keyframes.length === 0) return '相机接力：尚未编排任何场景';

  const stops = choreo.keyframes
    .map((keyframe, index) => `${index + 1}. ${keyframe.scene}（${Math.round(keyframe.durationMs)}ms）`)
    .join('，');

  return `相机接力共 ${choreo.keyframes.length} 站，总时长约 ${(choreo.totalDurationMs / 1000).toFixed(1)} 秒：${stops}`;
}
