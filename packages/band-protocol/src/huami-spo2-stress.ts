/**
 * 血氧 / 压力数据抓取（手环 7 · ZeppOS）
 *
 * ## 为什么它们能复用同一条明文通道
 *
 * 移植自 Gadgetbridge。关键发现：**血氧、压力和活动数据走的是同一套明文通道**
 * （写 `00000004` 控制、收 `00000005` 数据、`00000004` 收元数据），
 * 唯一区别是「起始日期请求」里那个**抓取类型字节**：
 *
 * | 数据 | 类型字节 | 样本格式 |
 * |---|---|---|
 * | 活动（心率/步数/睡眠）| `0x01` | 8 字节/条，靠起始时间 + 分钟递推 |
 * | 血氧（常规）| `0x25` | 65 字节/条，**自带 epoch 秒时间戳** |
 * | 血氧（睡眠）| `0x26` | 同上 |
 * | 压力（自动）| `0x13` | **1 字节/条**，1 分钟一条，靠起始时间递推 |
 * | 压力（手动）| `0x12` | 同上 |
 *
 * 所以不需要第二套认证、不需要第二条 BLE 连接 —— 认证一次，依次抓多种类型即可。
 *
 * ## 依据（GB 源码）
 * - `HuamiFetchDataType.SPO2_NORMAL(0x25)` / `SPO2_SLEEP(0x26)`
 * - `HuamiFetchDataType.STRESS_AUTOMATIC(0x13)` / `STRESS_MANUAL(0x12)`
 * - `FetchSpo2NormalOperation.handleActivityData`
 * - `FetchStressAutoOperation.handleActivityData`
 *
 * 协议语义实现为独立代码（不复制 GB 的 Java 源码），仅供互操作。
 */

import { FETCH_CMD, FETCH_TYPE_ACTIVITY } from './huami-activity.ts';

/* ------------------------------------------------------------------ */
/* 抓取类型                                                            */
/* ------------------------------------------------------------------ */

/**
 * 抓取类型字节（对应 GB 的 `HuamiFetchDataType`）。
 *
 * 只有这个字节不同，其余命令/响应格式与活动数据完全一致。
 */
export const FETCH_TYPE = {
  ACTIVITY: FETCH_TYPE_ACTIVITY, // 0x01
  STRESS_MANUAL: 0x12,
  STRESS_AUTOMATIC: 0x13,
  SPO2_NORMAL: 0x25,
  SPO2_SLEEP: 0x26,
} as const;

export type FetchTypeCode = (typeof FETCH_TYPE)[keyof typeof FETCH_TYPE];

/** 抓取类型的展示名（日志/UI 用） */
export const FETCH_TYPE_LABELS: Record<number, string> = {
  [FETCH_TYPE.ACTIVITY]: '活动',
  [FETCH_TYPE.STRESS_MANUAL]: '压力（手动）',
  [FETCH_TYPE.STRESS_AUTOMATIC]: '压力（自动）',
  [FETCH_TYPE.SPO2_NORMAL]: '血氧（常规）',
  [FETCH_TYPE.SPO2_SLEEP]: '血氧（睡眠）',
};

/* ------------------------------------------------------------------ */
/* 命令构造                                                            */
/* ------------------------------------------------------------------ */

/**
 * 构造「请求自某时刻起的 {类型} 数据」——10 字节明文。
 *
 * 与 `buildStartDateCommand` 的唯一区别是第 2 字节换成目标类型。
 *
 * @param since 起始时刻
 * @param type 抓取类型（见 `FETCH_TYPE`）
 * @param withSeconds 时间字段是否带秒（ZeppOS 恒为 true）
 */
export function buildTypedStartCommand(
  since: Date,
  type: FetchTypeCode,
  withSeconds = true,
): Uint8Array {
  const out = new Uint8Array(10);
  out[0] = FETCH_CMD.START_DATE; // 0x01
  out[1] = type;
  // 复用活动通道的时间编码（8 字节，含时区）
  const year = since.getFullYear();
  out[2] = year & 0xff;
  out[3] = (year >> 8) & 0xff;
  out[4] = since.getMonth() + 1;
  out[5] = since.getDate();
  out[6] = since.getHours();
  out[7] = since.getMinutes();
  out[8] = withSeconds ? since.getSeconds() : 0;
  out[9] = Math.round(-since.getTimezoneOffset() / 15) & 0xff;
  return out;
}

/* ------------------------------------------------------------------ */
/* 血氧解析                                                            */
/* ------------------------------------------------------------------ */

export interface Spo2Sample {
  /** 测量时刻（来自样本内自带的 epoch 秒） */
  ts: Date;
  /** 血氧饱和度百分比 0-100 */
  spo2: number;
  /** true = 自动测量，false = 手动测量 */
  automatic: boolean;
}

/** 血氧样本固定 65 字节（1 字节版本头之后，每条 65 字节） */
export const SPO2_SAMPLE_SIZE = 65;

/**
 * 解析血氧数据块。
 *
 * 真机/GB 布局（`FetchSpo2NormalOperation`）：
 * ```
 * [0]      version = 2（必须）
 * 之后每条 65 字节：
 *   [0..3]  epoch 秒（uint32 小端）
 *   [4]     血氧原始值：<0 表示自动测量（加 128 还原），>=0 手动
 *   [5..64] 60 字节保留区（GB 注释：以几个血氧值开头，之后基本是 0）
 * ```
 *
 * @param bytes 累积的数据（已剥掉每包的计数器字节）
 * @returns 解出的样本；版本不对或长度不合法时返回空数组（不抛错，避免整批同步失败）
 */
export function parseSpo2Data(bytes: Uint8Array): Spo2Sample[] {
  if (bytes.length < 1) return [];
  const version = bytes[0]!;
  if (version !== 2) return [];

  const body = bytes.subarray(1);
  const count = Math.floor(body.length / SPO2_SAMPLE_SIZE);
  const out: Spo2Sample[] = [];

  for (let i = 0; i < count; i++) {
    const off = i * SPO2_SAMPLE_SIZE;
    // epoch 秒，小端 uint32
    const secs =
      (body[off]! | (body[off + 1]! << 8) | (body[off + 2]! << 16) | (body[off + 3]! << 24)) >>> 0;

    const raw = body[off + 4]!;
    // 有符号解释：>=0x80 视为自动测量，值减 128
    const isAuto = raw >= 0x80;
    const spo2 = isAuto ? raw - 128 : raw;

    // 合理范围外的丢弃（0 或 >100 是没测到）
    if (spo2 < 50 || spo2 > 100) continue;
    // epoch 秒为 0 说明这条是空槽
    if (secs === 0) continue;

    out.push({ ts: new Date(secs * 1000), spo2, automatic: isAuto });
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 压力解析                                                            */
/* ------------------------------------------------------------------ */

export interface StressSample {
  ts: Date;
  /** 压力值 0-100 */
  stress: number;
}

/**
 * 解析压力数据块。
 *
 * GB 布局（`FetchStressAutoOperation`）：
 * - **每 1 字节就是一条样本**，从起始时间开始每分钟一条
 * - `0xFF`(-1) 表示这一分钟没有测量，**只递进时间、不产出样本**
 *
 * 与血氧不同：压力样本**不带时间戳**，全靠 `startTime` + 索引递推。
 *
 * @param bytes 累积数据
 * @param startTime 手环返回的起始时间
 * @returns 样本列表；时间按「每字节 1 分钟」递推
 */
export function parseStressData(bytes: Uint8Array, startTime: Date): StressSample[] {
  const out: StressSample[] = [];
  const base = startTime.getTime();

  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    // 0xFF = 这一分钟没测到，跳过但时间照常前进
    if (b === 0xff) continue;
    // 合理范围外的丢弃（GB 把 >100 视为异常）
    if (b > 100) continue;

    out.push({
      ts: new Date(base + i * 60_000),
      stress: b,
    });
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 统一入口                                                            */
/* ------------------------------------------------------------------ */

/** 抓取结果（与具体类型无关的统一形状） */
export interface TypedFetchResult<T> {
  /** 抓取类型 */
  type: FetchTypeCode;
  /** 起始时间（手环报告的） */
  startTime: Date;
  /** 手环宣告的量（活动=样本条数；其它类型语义未完全确定，仅作参考） */
  announced: number;
  /** 收到的原始载荷字节数 */
  receivedBytes: number;
  /** 解出的样本 */
  samples: T[];
}

/**
 * 判断某个抓取类型的数据该用哪个解析器。
 *
 * 这样上层循环不用写 if-else 堆叠。
 */
export function parserKindFor(type: FetchTypeCode): 'activity' | 'spo2' | 'stress' {
  if (type === FETCH_TYPE.SPO2_NORMAL || type === FETCH_TYPE.SPO2_SLEEP) return 'spo2';
  if (type === FETCH_TYPE.STRESS_AUTOMATIC || type === FETCH_TYPE.STRESS_MANUAL) return 'stress';
  return 'activity';
}
