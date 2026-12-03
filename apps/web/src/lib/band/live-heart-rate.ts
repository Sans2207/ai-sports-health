/**
 * 手环 7 实时心率 —— 标准 GATT 心率服务（`180d`/`2a37`），**按需读一段**
 *
 * ## 手环 7 有三条心率来源，别混
 * ```
 * ① 历史活动数据（FEE0 私有服务，huami-activity.ts）
 *    每分钟一条，含心率/步数/睡眠。要 authkey + ECDH 认证。
 *    用途：补历史、算日汇总。←「分钟级传输」靠它
 *
 * ② 实时心率（标准 GATT 180d/2a37）—— **本文件**
 *    连上订阅就能拿，**不需要认证、不需要 authkey**。
 *    用途：用户点「测一下心率」，读 15 秒取平均。←「点击传输」靠它
 *
 * ③ 中继链路（phone-relay.ts）
 *    同样读 2a37，但定位是**后台常驻**：一直开着，每 5 秒采一次写进库。
 *    它的 `fetchLiveHeartRate()` 读的是"服务端已入库的最新值"，不是当场测。
 * ```
 * ②与③复用同一个解码器（`hr-measurement.ts`），保证同一帧的字节解释一致；
 * 区别只在生命周期：③长期订阅，②采完就退订。
 *
 * ## ⚠ 前置：手环必须处于「心率广播」状态
 * 手环 7 默认**不推**实时心率 —— `2a37` 特征存在但不会有数据。
 * 需要在手环上开：`设置 → 心率广播`，或让心率测量界面保持亮屏。
 * 拿不到数据时本模块会明确报这个原因，而不是干等超时后说"失败"。
 *
 * ## 来源
 * `2a37` 的 Flags 位定义见 Bluetooth SIG *Heart Rate Profile* 6.2.63：
 * ```
 * bit0   = 心率值是 uint16（否则 uint8）
 * bit1-2 = Sensor Contact 状态
 * bit3   = 有 Energy Expended 字段
 * bit4   = 有 RR-Interval 数组
 * ```
 * 解码在 `hr-measurement.ts`，那边有 8 个字节级用例。
 */

import { HR_MEASUREMENT_UUID, HR_SERVICE_UUID, parseHeartRateMeasurement } from './hr-measurement.ts';

export { HR_MEASUREMENT_UUID, HR_SERVICE_UUID };

/** 实时心率的一次测量结果 */
export interface LiveHeartRate {
  bpm: number;
  /** 手环时间戳（本机收到的那一刻；手环不提供自己的时钟） */
  at: Date;
  /** 皮肤接触状态：true=贴着、false=没贴、null=手环不报 */
  contact: boolean | null;
}

export interface LiveHrOptions {
  /** 采集时长（毫秒），默认 15 秒 */
  durationMs?: number;
  /** 至少收到几个样本就提前结束，默认 5 */
  minSamples?: number;
  /** 每次收到样本的回调 */
  onSample?: (s: LiveHeartRate) => void;
  /** 进度回调（已收到几个） */
  onProgress?: (received: number, elapsedMs: number) => void;
}

export interface LiveHrResult {
  /** 采集到的所有样本 */
  samples: LiveHeartRate[];
  /** 有效样本（有接触且心率在合理区间） */
  valid: LiveHeartRate[];
  /** 平均值（仅有效样本） */
  averageBpm: number | null;
  /** 最小/最大 */
  minBpm: number | null;
  maxBpm: number | null;
  /** 本次采集耗时 */
  elapsedMs: number;
}

/** 实时心率采不到数据时的错误，带上可操作的原因 */
export class LiveHrUnavailableError extends Error {
  /**
   * 失败原因分类：
   *   `no-notify`      订阅不上（特征不存在，或固件不支持）
   *   `no-data`        订阅成功但从没收到数据（常见：没开心率广播）
   *   `not-connected`  根本没连上手环
   */
  readonly reason: 'no-notify' | 'no-data' | 'not-connected';

  constructor(message: string, reason: 'no-notify' | 'no-data' | 'not-connected') {
    super(message);
    this.name = 'LiveHrUnavailableError';
    this.reason = reason;
  }
}

/**
 * 判断一条样本是否"有效心率"。
 *
 * 剔除的三种情况：
 *   - `contact === false`：手环明确说没贴着皮肤，这个数字没意义
 *   - 心率 < 25 或 > 249：25 以下不是活人心率（手环脱手时会掉到个位数）；
 *     上限 249 与活动数据链路保持一致（255 是那边的"未测量"哨兵）
 */
export function isValidLiveSample(s: LiveHeartRate): boolean {
  if (s.contact === false) return false;
  if (!Number.isFinite(s.bpm)) return false;
  return s.bpm >= 25 && s.bpm <= 249;
}

/**
 * 统计一组样本。
 *
 * 抽成纯函数便于单测：不需要蓝牙就能验证"有效样本筛选、均值、极值"。
 */
export function summarizeLiveHr(samples: LiveHeartRate[], elapsedMs: number): LiveHrResult {
  const valid = samples.filter(isValidLiveSample);

  if (valid.length === 0) {
    return {
      samples,
      valid,
      averageBpm: null,
      minBpm: null,
      maxBpm: null,
      elapsedMs,
    };
  }

  const bpms = valid.map((s) => s.bpm);
  const sum = bpms.reduce((a, b) => a + b, 0);

  return {
    samples,
    valid,
    averageBpm: Math.round(sum / bpms.length),
    minBpm: Math.min(...bpms),
    maxBpm: Math.max(...bpms),
    elapsedMs,
  };
}

/**
 * 采集实时心率。
 *
 * 调用方负责连接/断开；本函数只订阅 `2a37`、收集一段时间、然后退订。
 *
 * @param ble 最小 BLE 能力（便于测试注入假实现）
 * @param deviceId 已连接的设备 id
 * @param opts 采集参数
 *
 * @throws {LiveHrUnavailableError} 特征不存在或一直没数据（通常是没开心率广播）
 */
export async function collectLiveHeartRate(
  ble: LiveHrBle,
  deviceId: string,
  opts: LiveHrOptions = {},
): Promise<LiveHrResult> {
  const durationMs = opts.durationMs ?? 15_000;
  const minSamples = opts.minSamples ?? 5;

  const samples: LiveHeartRate[] = [];
  const startedAt = Date.now();

  /**
   * 收满 minSamples 就立刻结束采集。
   *
   * 这里用一个"提前声明的钩子"而不是定时轮询 —— 轮询粒度做不到精确：
   * 最初写每 250ms 检查一次，实测会多收 1 帧（要 5 个却收到 6 个），
   * 因为手环在两次检查之间可能推来 2 个样本。
   * 实时心率每秒就推一次，完全不需要轮询。
   */
  let notifySampleCount: (() => void) | undefined;

  /* ---- 订阅 ---- */
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = await ble.startNotifications(deviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID, (view) => {
      const m = parseHeartRateMeasurement(view);
      if (!m) return;

      /*
       * `parseHeartRateMeasurement`（hr-measurement.ts）返回的字段是：
       *   heartRate        心率
       *   sensorContact    boolean | null（设备没声明支持检测时是 null）
       *   hasEnergyExpended / rrIntervalCount  仅用于证明偏移算对了
       *
       * 它**不返回** RR 的具体数值（上游选择按方案忽略），所以这里也不提供 rrMs。
       * 保持与中继链路同一套解码，避免两条路对同一帧给出不同解释。
       */
      const sample: LiveHeartRate = {
        bpm: m.heartRate,
        at: new Date(),
        contact: m.sensorContact,
      };

      samples.push(sample);
      opts.onSample?.(sample);
      opts.onProgress?.(samples.length, Date.now() - startedAt);
      notifySampleCount?.();
    });
  } catch (e) {
    throw new LiveHrUnavailableError(
      `手环没有实时心率特征（${HR_MEASUREMENT_UUID}）。\n` +
        `  手环 7 需要有这个特征才支持实时心率 —— 若特征确实缺失，说明固件不支持。\n` +
        `  原始错误：${e instanceof Error ? e.message : String(e)}`,
      'no-notify',
    );
  }

  /* ---- 采集 ---- */
  /*
   * 收满就停，用**样本回调里直接触发**的方式，而不是定时轮询。
   *
   * 最初写成每 250ms 检查一次 `samples.length >= minSamples`，
   * 结果手环在两次检查之间可能推来 2 个样本，于是多收一帧
   * （测试里表现为"要 5 个却收到 6 个"）。协议本身不慢，250ms 的粒度
   * 对"每秒推一次"的实时心率来说太粗。
   */
  try {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };

      // 到时长还没凑够也结束
      const deadline = setTimeout(finish, durationMs);

      // 每个样本进来时检查一次（精确，不会多收）
      notifySampleCount = () => {
        if (samples.length >= minSamples) {
          clearTimeout(deadline);
          finish();
        }
      };
    });
  } finally {
    notifySampleCount = undefined;
    try {
      unsubscribe?.();
    } catch {
      /* 退订失败不影响结果 */
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const result = summarizeLiveHr(samples, elapsedMs);

  if (result.valid.length === 0) {
    /*
     * 一个有效样本都没有 —— 最常见的原因是**手环没开心率广播**。
     * 这时 `2a37` 订阅是成功的，但手环从不推送任何值，
     * 表现就是"等满 15 秒什么都没发生"。必须把这一点说清楚。
     */
    throw new LiveHrUnavailableError(
      `等了 ${Math.round(elapsedMs / 1000)} 秒没收到有效心率。\n` +
        `  最常见原因：手环没开「心率广播」。\n` +
        `  · 手环上：设置 → 心率广播（或打开心率测量界面保持亮屏）\n` +
        `  · 也可以在小米运动健康里启动一次「心率测量」让手环进入测量状态\n` +
        `  ${samples.length > 0 ? `（收到 ${samples.length} 个样本，但都被判为无效：可能没贴着皮肤）` : '（一个样本都没收到）'}`,
      samples.length > 0 ? 'no-data' : 'no-notify',
    );
  }

  return result;
}

/* ------------------------------------------------------------------ */
/* 依赖注入的最小 BLE 接口                                              */
/* ------------------------------------------------------------------ */

/** 只包含实时心率需要的那一个能力 */
export interface LiveHrBle {
  /**
   * 订阅通知。
   *
   * 返回一个**退订函数**（而不是 void），因为实时心率是"采一段就停"的场景：
   * 不退订会让 `2a37` 一直占着通知通道，手环耗电、下次采集也可能收到重复帧。
   */
  startNotifications(
    deviceId: string,
    service: string,
    characteristic: string,
    cb: (value: DataView) => void,
  ): Promise<() => void>;
}
