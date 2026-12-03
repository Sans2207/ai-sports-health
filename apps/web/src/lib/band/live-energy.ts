/**
 * 训练中的实时能量累计（客户端）
 *
 * ## 为什么算在浏览器而不是设备桥
 *
 * 设备桥的职责是「把字节搬回来」——它不知道你的体重、年龄、更不知道
 * 你被标定出的个性化 BMR。而这些正是把心率换算成千卡的必需参数。
 * 所以链路是：
 *
 * ```
 * 手环 → 设备桥（只转样本）→ SSE → 本模块 → @ash/core 的 live 积分 → 实时千卡
 * ```
 *
 * 这样实时看到的数字和运动结束后 `explain_exercise_burn` 给出的结论
 * **是同一套公式、同一套个体参数**，不会出现"练的时候说 300，练完说 220"
 * 那种自相矛盾。
 *
 * ##  Usage
 * ```ts
 * const tracker = new LiveEnergyTracker(profile);
 * tracker.start();
 * tracker.push(hr, ts);      // 每个心率样本调一次
 * tracker.snapshot(now);     // 随时取当前进度
 * const final = tracker.stop();
 * ```
 */

import { accumulateHr, createLiveEnergySession, liveEnergySnapshot } from '@ash/core/metabolism/index';
import type { LiveEnergyConfig, LiveEnergySession, LiveEnergySnapshot } from '@ash/core/metabolism/index';

export { type LiveEnergyConfig, type LiveEnergySnapshot };

export class LiveEnergyTracker {
  private profile: LiveEnergyConfig;
  private session: LiveEnergySession | null = null;

  constructor(profile: LiveEnergyConfig) {
    this.profile = profile;
  }

  /** 个体参数变了（体重/体脂重算后）就地更新，不影响进行中的累计 */
  setProfile(patch: Partial<LiveEnergyConfig>): void {
    this.profile = { ...this.profile, ...patch };
  }

  /** 开始一次训练并重置累计 */
  start(now = Date.now()): void {
    this.session = createLiveEnergySession(now);
  }

  /** 喂入一个心率样本 */
  push(hr: number, ts: number): void {
    if (this.session == null) {
      this.start(ts);
    }
    const session = this.session;
    if (session == null) return; // 理论上到不了，只为让类型收窄
    this.session = accumulateHr(session, this.profile, hr, ts);
  }

  /** 当前进度 */
  snapshot(now = Date.now()): LiveEnergySnapshot | null {
    if (this.session == null) return null;
    return liveEnergySnapshot(this.session, this.profile, now);
  }

  /** 结束训练，返回最终结果（之后 push 不再生效，直到再次 start） */
  stop(now = Date.now()): LiveEnergySnapshot | null {
    const snap = this.snapshot(now);
    this.session = null;
    return snap;
  }

  /** 是否正在进行中 */
  get active(): boolean {
    return this.session != null;
  }
}

/**
 * 从 `/api/metabolism` 取回实时估算所需的个体参数。
 *
 * 优先用引擎标定出的**个性化 BMR**（`adaptedBmrKcal`）而不是公式值——
 * 否则实时显示的千卡与事后结论会差一个代谢适应系数的量。
 * 取不到（离线 / 桥不可达）时返回 null，由调用方决定降级还是隐藏。
 */
export async function loadLiveEnergyProfile(sportCode: string): Promise<LiveEnergyConfig | null> {
  try {
    const res = await fetch('/api/metabolism', { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Record<string, unknown> };
    const s = body.data;
    if (!s || typeof s !== 'object') return null;

    const weightKg = typeof s.referenceWeightKg === 'number' ? s.referenceWeightKg : 0;
    const ageYears = typeof s.ageYears === 'number' ? s.ageYears : 0;
    const gender = s.gender === 'female' ? 'female' : 'male';
    const adaptedBmr = typeof s.adaptedBmrKcal === 'number' ? s.adaptedBmrKcal : 0;
    if (weightKg <= 0 || ageYears <= 0 || adaptedBmr <= 0) return null;

    return {
      weightKg,
      ageYears,
      gender,
      // 个性化 BMR：未完成标定时接口返回的是公式值，同样可用
      bmrKcal: adaptedBmr,
      restingHr: typeof s.restingHr === 'number' ? s.restingHr : null,
      maxHrRef: typeof s.maxHrRef === 'number' ? s.maxHrRef : null,
      sportCode,
      personalFactor:
        typeof s.exercisePersonalFactor === 'number' ? s.exercisePersonalFactor : null,
    };
  } catch {
    // 桥不可达 / 接口异常都不该让手环页崩，交给上层降级
    return null;
  }
}

/**
 * 把「设备桥的 hr 事件」转成 tracker 的一次喂入。
 * 抽成函数是为了让 store 里的订阅逻辑保持薄——没有公式、没有分支。
 */
export function pushHrToTracker(tracker: LiveEnergyTracker, hr: number, ts: number): void {
  tracker.push(hr, ts);
}

/* ------------------------------------------------------------------ */
/* 模块级单例：UI 与 store 共用同一段累计                               */
/* ------------------------------------------------------------------ */

/**
 * 默认参数只用于「个体参数还没拉到」那一小段时间。
 * 真正算数用的是 `/api/metabolism` 返回的个性化 BMR，见 `loadLiveEnergyProfile`。
 */
export const liveEnergyTracker = new LiveEnergyTracker({
  weightKg: 70,
  ageYears: 30,
  gender: 'male',
  bmrKcal: 1500,
  restingHr: null,
  maxHrRef: null,
  sportCode: 'strength_training',
});

/** 换运动类型会显著改变模型选择（力量走容量法、跑步走心率法），所以必须可改 */
export function setLiveEnergySport(sportCode: string): void {
  liveEnergyTracker.setProfile({ sportCode });
}
