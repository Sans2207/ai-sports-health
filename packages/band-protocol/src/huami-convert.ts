/**
 * 手环原始样本 → `health_sample` 形状
 *
 * 与 `packages/db/src/gadgetbridge/huami-adapters.ts` 的区别：
 *   - 那个文件读的是 **Gadgetbridge 导出的 SQLite**（HUAMI_EXTENDED_ACTIVITY_SAMPLE 表）
 *   - 这个文件直接从 **BLE 收到的 RawSample** 转换
 * 两边的**解码规则必须完全一致**，否则同一条数据经两条路进来会得到不同结果。
 *
 * 规则来源（`HuamiExtendedSampleProvider.java`，手环 7 实测验证）：
 *   - HEART_RATE 255 = 未测量（实测 47195/47765 行都是它）
 *   - DEEP_SLEEP / REM_SLEEP 带高位标志，必须 `& 127`
 *   - REM 阈值 > 55、深睡阈值 > 42，且 **REM 优先判定**
 *   - RAW_KIND：115=未佩戴、118=充电、120..123=睡眠分期、其它=活动
 */

/** 手环原始样本（与 huami-session.ts 的 RawSample 结构一致） */
export interface RawSampleLike {
  rawKind: number;
  rawIntensity: number;
  steps: number;
  heartRate: number;
  unknown1: number;
  sleep: number;
  deepSleep: number;
  remSleep: number;
}

/** RAW_KIND 语义（HuamiExtendedSampleProvider 常量） */
export const RAW_KIND = {
  NOT_WORN: 115,
  CHARGING: 118,
  SLEEP: 120,
  CUSTOM_DEEP_SLEEP: 121,
  CUSTOM_REM_SLEEP: 122,
  CUSTOM_AWAKE_SLEEP: 123,
  OUTDOOR_RUNNING: 64,
} as const;

/** 心率未测量哨兵 */
export const HR_UNMEASURED = 255;

export type SleepStage = 'deep' | 'rem' | 'light' | 'awake';

/**
 * 直连能产出的指标种类。
 *
 * 🔴 每个指标都必须同时出现在服务端的 `METRICS` 白名单里
 * （`apps/web/src/app/api/health/stream/route.ts`），否则上传会被静默 400 丢掉。
 *
 * | metric | value 形状 | 来源 |
 * |---|---|---|
 * | `heart_rate` | `{ bpm: number }` | 活动数据 / 实时心率 |
 * | `steps` | `{ count: number }` | 活动数据 |
 * | `sleep_stage` | `{ stage: SleepStage }` | 活动数据 |
 * | `spo2` | `{ spo2: number }` | 血氧抓取（类型 0x25） |
 * | `stress` | `{ stress: number }` | 压力抓取（类型 0x13） |
 */
export type BandMetric =
  | 'heart_rate'
  | 'steps'
  | 'sleep_stage'
  | 'spo2'
  | 'stress'
  /**
   * 电量（`{ v: 0..100 }`）。
   *
   * 端点 `0x0029` 每次连接就能读到，顺手入库 —— 这样 App 里能看到
   * "手环电量随时间的变化"，而不是只有一个当前快照。
   * `health_sample` 的 `metric` 列是自由文本，`/api/health/stream` 的
   * METRICS 白名单里也已有 `battery`，所以链路是通的。
   */
  | 'battery';

/** 输出的健康样本（与 health_sample 表的 metric/value 对齐） */
export interface BandHealthSample {
  metric: BandMetric;
  ts: Date;
  value: Record<string, unknown>;
}

/**
 * 心率有效上限。
 *
 * ## 为什么是 249 而不是 300
 * 手环"未测量"时填 **255**（`HR_UNMEASURED`）。上限若放到 300，
 * 那 250..254 这些**既不是哨兵、又绝不可能是真人心率**的值会被当有效数据写库，
 * 曲线里就会冒出离谱尖峰。
 *
 * 更关键的是**三个读取面必须一致**，否则同一份数据在不同视图下结论不同：
 * ```
 *   本文件（直连转换）                                   249  ← 现在
 *   packages/db/src/gadgetbridge/huami-adapters.ts      249
 *   packages/db/sql/004_functions.sql（日均/静息汇总）    249
 * ```
 * 历史上这里曾是 300、SQL 是 249 —— 于是"直连写入的心率 250 会在日报里被悄悄丢掉"，
 * 而列表页仍能显示，非常难查。
 */
const HR_VALID_MAX = 249;

/**
 * 心率是否有效（排除 255 哨兵、越界值、NaN）。
 */
export function isValidHeartRate(v: number): boolean {
  if (!Number.isFinite(v)) return false;
  if (v === HR_UNMEASURED) return false;
  return v >= 1 && v <= HR_VALID_MAX;
}

/**
 * 睡眠分期解码（与 huami-adapters.ts 的 decodeSleepStage 规则一致）。
 * @returns null 表示这一分钟不在睡眠
 */
export function decodeSleepStage(sample: RawSampleLike): SleepStage | null {
  const k = sample.rawKind & 0xff;
  if (k < RAW_KIND.SLEEP || k > RAW_KIND.CUSTOM_AWAKE_SLEEP) return null;

  if (k === RAW_KIND.CUSTOM_AWAKE_SLEEP) return 'awake';
  if (k === RAW_KIND.CUSTOM_DEEP_SLEEP) return 'deep';
  if (k === RAW_KIND.CUSTOM_REM_SLEEP) return 'rem';

  // k === 120：设备只说"睡眠"，要靠 sleep/deep/rem 三个字段细分
  const rem = sample.remSleep & 127;
  const deep = sample.deepSleep & 127;

  if (rem > 55) return 'rem';
  if (deep > 42) return 'deep';
  return 'light';
}

/** 这一分钟手环是否戴在手上（未佩戴/充电时不产生健康数据） */
export function isWorn(sample: RawSampleLike): boolean {
  return sample.rawKind !== RAW_KIND.NOT_WORN && sample.rawKind !== RAW_KIND.CHARGING;
}

export interface ConvertResult {
  samples: BandHealthSample[];
  /** 过滤统计，便于排查"为什么数据少" */
  dropped: {
    notWorn: number;
    heartRateUnmeasured: number;
    stepsZero: number;
    notSleeping: number;
  };
}

/**
 * 把一段连续样本（每分钟一条）转成健康样本。
 *
 * 口径：
 *   - `heart_rate`：`{ bpm }`，只保留有效值
 *   - `steps`：`{ count }`，该分钟增量；0 步不写（避免撑表）
 *   - `sleep_stage`：`{ stage }`，仅在睡眠期间产生
 *
 * @param timed 带时间戳的原始样本（来自 `expandSamplesWithTime`）
 */
export function convertSamples(
  timed: Array<{ ts: Date; sample: RawSampleLike }>,
): ConvertResult {
  const samples: BandHealthSample[] = [];
  const dropped = {
    notWorn: 0,
    heartRateUnmeasured: 0,
    stepsZero: 0,
    notSleeping: 0,
  };

  for (const { ts, sample } of timed) {
    // 未佩戴/充电期间的数据一律不要：手环会照常填 255 和 0，留着会污染曲线
    if (!isWorn(sample)) {
      dropped.notWorn += 1;
      continue;
    }

    if (isValidHeartRate(sample.heartRate)) {
      samples.push({ metric: 'heart_rate', ts, value: { bpm: sample.heartRate } });
    } else if (sample.heartRate === HR_UNMEASURED) {
      dropped.heartRateUnmeasured += 1;
    }

    if (sample.steps > 0) {
      samples.push({ metric: 'steps', ts, value: { count: sample.steps } });
    } else {
      dropped.stepsZero += 1;
    }

    const stage = decodeSleepStage(sample);
    if (stage) {
      samples.push({ metric: 'sleep_stage', ts, value: { stage } });
    } else {
      dropped.notSleeping += 1;
    }
  }

  return { samples, dropped };
}
