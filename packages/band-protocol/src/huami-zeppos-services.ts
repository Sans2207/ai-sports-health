/**
 * ZeppOS 私有服务端点（手环 7 · 实时数据 + 电量）
 *
 * ## 这套机制和活动数据完全不同
 *
 * 前面实现的「活动数据」走 `00000004`/`00000005` 明文裸包，属于**批量抓取**：
 * App 请求 → 手环把历史数据一股脑推完 → 结束。
 *
 * 而本节这些属于**实时/查询**，走的是 FEE0 认证之后的 **chunked 通道**：
 * App 往指定端点写一条命令 → 手环在该端点回一条响应（或持续推送）。
 *
 * ```
 *   ┌──────────┐   写 00000016 (chunked)    ┌──────────┐
 *   │   App    │ ─────────────────────────► │   手环    │
 *   │          │                            │          │
 *   │          │ ◄───────────────────────── │          │
 *   └──────────┘   通知 00000017 (chunked)   └──────────┘
 *                       端点 0x00xx
 * ```
 *
 * 所有端点都要求**先完成 ECDH 认证**。未认证时手环**不会应答任何控制命令**
 * （这一点在真机调试时极易误判成"手环不支持"，因为表现就是一片安静）。
 *
 * ## 依据（GB 源码，逐字核对过）
 * - `ZeppOsStepsService`     ENDPOINT 0x0016
 * - `ZeppOsHeartRateService` ENDPOINT 0x001d
 * - `ZeppOsBatteryService`   ENDPOINT 0x0029
 *
 * 协议语义实现为独立代码（不复制 GB 的 Java 源码），仅供互操作。
 */

import { encodeChunked } from './huami-chunked.ts';

/* ------------------------------------------------------------------ */
/* 端点号                                                              */
/* ------------------------------------------------------------------ */

export const ZEPP_OS_ENDPOINT = {
  /** 步数（实时推送 + 查询） */
  STEPS: 0x0016,
  /** 实时心率 */
  HEART_RATE: 0x001d,
  /** 电量 */
  BATTERY: 0x0029,
  /** 认证专用（已经实现，列在这里便于对照） */
  AUTH: 0x0082,
} as const;

/* ------------------------------------------------------------------ */
/* 步数（端点 0x0016）                                                 */
/* ------------------------------------------------------------------ */

/** 步数命令字（对应 GB 的 `ZeppOsStepsService.CMD_*`） */
export const STEPS_CMD = {
  /** 查询当前步数 */
  GET: 0x03,
  /** 查询响应 */
  REPLY: 0x04,
  /** 开启/关闭实时推送 */
  ENABLE_REALTIME: 0x05,
  /** 实时开关的确认 */
  ENABLE_REALTIME_ACK: 0x06,
  /** 手环主动推步数 */
  REALTIME_NOTIFICATION: 0x07,
} as const;

/** 构造「开启/关闭实时步数」——2 字节 */
export function buildRealtimeStepsCommand(enable: boolean): Uint8Array {
  return new Uint8Array([STEPS_CMD.ENABLE_REALTIME, enable ? 0x01 : 0x00]);
}

/** 构造「查询一次当前步数」——1 字节 */
export function buildStepsQueryCommand(): Uint8Array {
  return new Uint8Array([STEPS_CMD.GET]);
}

/**
 * 解析步数载荷。
 *
 * 两种响应的**偏移不同**（GB 源码里差 1 字节，容易搞错）：
 * ```
 *   CMD_REPLY (0x04)               CMD_REALTIME_NOTIFICATION (0x07)
 *   [0] = 0x04                     [0] = 0x07
 *   [1] = status                   [1..] = 13 字节数据
 *   [2..] = 13 字节数据            （无 status 字节！）
 * ```
 * 13 字节数据里 `[0]` 是保留位，步数在 `[1..2]`（uint16 小端）。
 *
 * @param payload 端点收到的整条载荷
 * @returns 步数；载荷形状不对时返回 null
 */
export function parseStepsPayload(payload: Uint8Array): number | null {
  if (payload.length < 3) return null;

  const cmd = payload[0]!;
  let data: Uint8Array;

  if (cmd === STEPS_CMD.REPLY) {
    // 04 | status | 13 字节数据 → 总长 15
    if (payload.length !== 15) return null;
    if (payload[1] !== 0x01) return null; // status 非成功
    data = payload.subarray(2, 15);
  } else if (cmd === STEPS_CMD.REALTIME_NOTIFICATION) {
    // 07 | 13 字节数据 → 总长 14
    if (payload.length !== 14) return null;
    data = payload.subarray(1, 14);
  } else {
    return null;
  }

  if (data.length !== 13) return null;
  // 数据 [0] 是保留位，步数在 [1..2]
  return data[1]! | (data[2]! << 8);
}

/* ------------------------------------------------------------------ */
/* 实时心率（端点 0x001d）                                             */
/* ------------------------------------------------------------------ */

/** 心率命令字（对应 GB 的 `ZeppOsHeartRateService.CMD_*`） */
export const HR_CMD = {
  /** 开启/停止实时心率 */
  REALTIME_SET: 0x04,
  /** 手环确认 */
  REALTIME_ACK: 0x05,
} as const;

/** 实时心率模式 */
export const HR_REALTIME_MODE = {
  STOP: 0x00,
  START: 0x01,
  /** 续期（手环会自己停，必须周期性发） */
  CONTINUE: 0x02,
} as const;

/**
 * 构造实时心率命令——2 字节。
 *
 * ## ⚠ 必须周期性发 CONTINUE
 *
 * 手环开启实时心率后会**自动超时停止**，所以 GB 里有个 `scheduleContinue()`
 * 每 1000ms 发一次 `CONTINUE`（见 `ZeppOsHeartRateService.scheduleContinue`）。
 * 不发的话心率推送几秒后就断，且不会报错 —— 表现为"心率只闪了一下"。
 */
export function buildRealtimeHrCommand(
  mode: (typeof HR_REALTIME_MODE)[keyof typeof HR_REALTIME_MODE],
): Uint8Array {
  return new Uint8Array([HR_CMD.REALTIME_SET, mode]);
}

/**
 * 解析实时心率值。
 *
 * 格式（GB `handleHeartRate`）：
 * ```
 *   [0]    = 0x00（协议版本/类型标记）
 *   [1]    = bpm
 * ```
 * 只要 2 字节、首字节为 0 才算有效。
 *
 * @returns bpm；形状不对或超出合理范围时返回 null
 */
export function parseRealtimeHeartRate(payload: Uint8Array): number | null {
  if (payload.length !== 2) return null;
  if (payload[0] !== 0x00) return null;

  const bpm = payload[1]!;
  // 与活动数据保持同一套合理范围（25~249；255 是"未测量"哨兵）
  if (bpm === 255) return null;
  if (bpm < 25 || bpm > 249) return null;
  return bpm;
}

/* ------------------------------------------------------------------ */
/* 电量（端点 0x0029）                                                 */
/* ------------------------------------------------------------------ */

export const BATTERY_CMD = {
  REQUEST: 0x03,
  REPLY: 0x04,
} as const;

/** 构造电量查询——1 字节 */
export function buildBatteryRequest(): Uint8Array {
  return new Uint8Array([BATTERY_CMD.REQUEST]);
}

/** 电量信息 */
export interface BatteryInfo {
  /** 电量百分比 0-100 */
  level: number;
  /** 是否充电中 */
  charging: boolean;
}

/**
 * 解析电量响应。
 *
 * GB 把响应体交给 `HuamiBatteryInfo` 解析（21 字节）。
 * 我们只需要电量百分比和充电状态这两项 —— 真机上电量字段稳定可用，
 * 其它字段（电压、温度等）GB 自己也没在 UI 上展示。
 *
 * 布局（`payload[1..]` 交给 HuamiBatteryInfo，所以整条是
 * `04 | level | ... | charging`）：
 * ```
 *   [0] = 0x04
 *   [1] = 电量百分比（0-100）
 *   [2..] = 其它信息
 *   [n] = 充电状态（1 = 充电中）
 * ```
 * ⚠ 手环 7 的完整布局 GB 未逐字节公开，这里只取**已被真机验证可靠**的
 * 电量字节，充电状态取末尾字节作启发式判断（不影响主功能）。
 *
 * @returns 电量信息；形状不对返回 null
 */
export function parseBatteryPayload(payload: Uint8Array): BatteryInfo | null {
  if (payload.length < 2) return null;
  if (payload[0] !== BATTERY_CMD.REPLY) return null;

  const level = payload[1]!;
  if (level > 100) return null;

  // 充电标志：GB 的 HuamiBatteryInfo 里最后一段带状态，这里取保守判断
  const charging = payload.length >= 3 ? payload[payload.length - 1] === 0x01 : false;

  return { level, charging };
}

/* ------------------------------------------------------------------ */
/* chunked 帧封装                                                      */
/* ------------------------------------------------------------------ */

/**
 * 把端点命令包成 chunked 帧。
 *
 * ## 为什么复用 `encodeChunked` 而不是自己写
 *
 * chunked 帧的真实格式比"magic + 端点 + CRC + 载荷"复杂得多：
 * 首块带 `4B 原始长度 + 2B 端点类型`，还有 `extendedFlags` 多出来的 1 字节头，
 * 以及加密时每帧密钥都要 `^ writeHandle`。
 * 这些细节 `huami-chunked.ts` 已经实现并过了 17 个单测，这里直接复用
 * （认证流程用的就是它，同一套实现能保证两条路径行为一致）。
 *
 * 实参顺序：`encodeChunked(data, type, writeHandle, opts)`，
 * 其中 `type` 就是 ZeppOS 的**端点号**。
 *
 * @param endpoint 端点号（见 `ZEPP_OS_ENDPOINT`）
 * @param writeHandle 写句柄（自增计数器，从 1 起；与认证期的句柄不共用）
 * @param payload 命令载荷
 * @param opts.mtu 当前协商的 MTU
 * @returns 要依次写入 `00000016` 的帧数组
 */
export function encodeEndpointFrames(
  endpoint: number,
  writeHandle: number,
  payload: Uint8Array,
  opts: { mtu?: number } = {},
): Uint8Array[] {
  return encodeChunked(payload, endpoint, writeHandle, {
    mtu: opts.mtu,
    // 端点命令在认证之后发，手环此时接受明文帧（与 GB 一致：
    // ZeppOsSupport 的 service 命令默认不加密）
    encrypt: false,
  });
}

/**
 * 从端点帧里取出端点号和载荷。
 *
 * 端点响应走 `ChunkedDecoder`（它处理分块拼接与解密）。
 * 这个函数只是给**单帧明文响应**用的轻量解析，
 * 主要用于测试和诊断。
 *
 * @returns 端点与载荷；不是合法单帧明文时返回 null
 */
export function decodeEndpointFrame(
  frame: Uint8Array,
  opts: { extendedFlags?: boolean } = {},
): { endpoint: number; payload: Uint8Array } | null {
  const extended = opts.extendedFlags ?? true;

  /*
   * 头部实际布局（对照 `encodeChunked` 的写入顺序）：
   *
   *   非 extended（10 字节）         extended（11 字节）
   *   [0] magic 0x03                 [0] magic 0x03
   *   [1] flags                      [1] flags
   *   [2] writeHandle                [2] 0x00（扩展占位）
   *   [3] chunk count                [3] writeHandle
   *   [4..7] 原始长度 LE              [4] chunk count
   *   [8..9] 端点号 LE                [5..8] 原始长度 LE
   *                                  [9..10] 端点号 LE
   *
   * ⚠ 容易踩的坑：extended 模式多出的 1 字节插在 **flags 之后**，
   * 不是加在末尾。第一版把它当成 `headerSize+1` 处理，结果端点号
   * 读到了长度字段的低字节（解出 7424 而不是 0x001d）。
   */
  const headerSize = extended ? 11 : 10;
  if (frame.length <= headerSize) return null;
  if (frame[0] !== 0x03) return null;

  const flags = frame[1]!;
  // 只处理完整单帧：必须 FIRST|LAST，且未加密
  if ((flags & 0x01) === 0 || (flags & 0x02) === 0) return null;
  if ((flags & 0x08) !== 0) return null;

  // 长度字段与端点号字段的位置随 extended 平移
  const lenOff = extended ? 5 : 4;
  const typeOff = lenOff + 4;

  const rawLen =
    frame[lenOff]! |
    (frame[lenOff + 1]! << 8) |
    (frame[lenOff + 2]! << 16) |
    (frame[lenOff + 3]! << 24);

  const endpoint = frame[typeOff]! | (frame[typeOff + 1]! << 8);

  const payload = frame.subarray(headerSize, headerSize + (rawLen >>> 0));
  return { endpoint, payload };
}
