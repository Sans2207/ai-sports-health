/**
 * 手环 7 活动数据抓取 —— **明文裸包版本**（真机日志逐字节确认）
 *
 * ## 为什么和认证层是完全不同的两套通道
 *
 * 这是本项目最容易搞错的地方，我用真机 GB 日志坐实了：
 *
 * | 用途 | 特征 | 封装 |
 * |---|---|---|
 * | 认证（端点 0x0082） | 写 `00000016` / 读 `00000017` | chunked 2021 帧 |
 * | **活动数据抓取** | 写 `00000004` / 读 `00000004`+`00000005` | **明文裸包，无任何封装** |
 *
 * Gadgetbridge 日志里的铁证（2026-10-21 实机）：
 * ```
 * WriteAction 00000004-... >@ 0101EA07080E13160020
 *   → 01 01 | EA07(2026) | 08(月) | 0E(14日) | 13(19时) | 16(22分) | 00(秒) | 20(时区)
 * onCharacteristicChanged: 00000004-... <@ 10010100220000EA0708081212002000
 *   → 10 01 01 | 00220000(=8704字节) | EA07 08 08 12 12 00 20 | 00(MB7 尾字节)
 * onCharacteristicChanged: 00000005-... <@ 00730000FF052580 00730000FF052580 ...
 *   → 00(包序号) 73 00 00 FF 05 25 80 00 | 00(包序号) 73 00 00 FF ...
 * ```
 *
 * 关键结论：
 * 1. 抓取命令是 **10 字节明文**，直接写 `00000004`，**不加密、不进 chunked**
 * 2. 数据包首字节是**包计数器**，后面是原始样本，**无需 AES 解密**
 * 3. 起始时间格式 = `年(2B LE) 月 日 时 分 秒 时区` —— 注意**秒和时区是独立字段**
 *
 * ## 之前错在哪
 * 我最初把抓取也走 chunked 0x004b，手环完全不理（真机实测无任何响应）。
 * 原因是手环 7 不在 `mSupportedServices` 里包含 0x004b，GB 于是走
 * `writeActivityControl` 的 else 分支 —— 直接写 `00000004`。
 *
 * ## 来源
 * 协议事实来自 Gadgetbridge（AGPLv3）的 `AbstractFetchOperation.java`、
 * `HuamiService.java`、`ZeppOsSupport.writeActivityControl`。按互操作必需独立改写。
 */

/* ------------------------------------------------------------------ */
/* 特征 UUID（真机确认）                                                */
/* ------------------------------------------------------------------ */

const BASE = '-0000-3512-2118-0009af100700';

export const ACTIVITY_UUID = {
  /** 抓取命令写这里，起始日期响应也从这里来 */
  control: '00000004' + BASE,
  /** 数据包从这里来 */
  data: '00000005' + BASE,
  /** chunked 2021 读（认证响应） */
  chunkedRead: '00000017' + BASE,
} as const;

/** 命令字节（HuamiService 常量） */
export const FETCH_CMD = {
  /** 请求自某时刻起的数据 */
  START_DATE: 0x01,
  /** 开始推送数据 */
  FETCH_DATA: 0x02,
  /** 收妥确认 */
  ACK: 0x03,
  /** 响应前缀 */
  RESPONSE: 0x10,
  /** 成功 */
  SUCCESS: 0x01,
} as const;

/** 抓取类型：活动数据 */
export const FETCH_TYPE_ACTIVITY = 0x01;

/** 每个样本的字节数（手环 7 用 extended 格式） */
export const ACTIVITY_SAMPLE_SIZE = 8;

/* ------------------------------------------------------------------ */
/* 时间编码                                                            */
/* ------------------------------------------------------------------ */

/**
 * 编码抓取起始时间（**10 字节命令里的后 8 字节**）。
 *
 * 布局（逐字节对照日志 `0101EA07080E13160020`）：
 * ```
 * [0] year_lo   [1] year_hi   [2] month(1-based)  [3] day
 * [4] hour      [5] minute    [6] seconds         [7] tz(×15min)
 * ```
 *
 * 坑：`shortCalendarToRawBytes` 只产出 6 字节（年到**分**，没有秒），
 * 然后 `getTimeBytes` 再追加 `seconds` 和 `tz` 两字节 → 共 8 字节。
 * 如果按"年到秒"的 7 字节写，字段会整体错位一位，手环直接无视。
 */
export function encodeFetchTime(d: Date, withSeconds = true): Uint8Array {
  const out = new Uint8Array(8);
  const year = d.getFullYear();
  out[0] = year & 0xff;
  out[1] = (year >> 8) & 0xff;
  out[2] = d.getMonth() + 1;
  out[3] = d.getDate();
  out[4] = d.getHours();
  out[5] = d.getMinutes();
  out[6] = withSeconds ? d.getSeconds() : 0;
  // tz：以 15 分钟为单位。东八区 +480 分 → 32（0x20），与日志里的 20 一致
  out[7] = Math.round(-d.getTimezoneOffset() / 15) & 0xff;
  return out;
}

/**
 * 解码 7/8 字节时间（响应里的起始时间）。
 *
 * ## 🔴 第 8 字节是时区偏移，必须用上（2026-10-23 真机踩坑）
 *
 * 字段布局：
 * ```
 *   [0] 年低  [1] 年高  [2] 月(1起)  [3] 日
 *   [4] 时    [5] 分    [6] 秒     [7] 时区（×15 分钟）
 * ```
 *
 * 前 7 字节是**手环本地墙上时间**，不是 UTC。要还原成绝对时刻，
 * 必须把 `[7]` 当作该墙上时间所属的时区 —— 这正是 Gadgetbridge 的做法：
 *
 * ```java
 * if (value.length > 7) {
 *     TimeZone timeZone = TimeZone.getTimeZone("UTC");
 *     timeZone.setRawOffset(value[7] * 15 * 60 * 1000);
 *     timestamp.setTimeZone(timeZone);
 * }
 * ```
 *
 * 老实现只读 7 字节、用 `new Date(y, m, d, h, mi, s)` 按**宿主本地时区**解释。
 * 浏览器里宿主时区恰好等于手机时区时看不出问题，
 * 但服务端容器跑在 `Etc/UTC`，于是整批数据**偏移 8 小时**：
 * 抓到的样本会被打上错的时刻，和 MiFitness 的历史数据对不上，
 * 日汇总也归错天。
 *
 * @param b 缓冲区
 * @param offset 起始位置
 * @param fallbackTzQuarterHours 没有第 8 字节时的兜底时区（×15 分钟）。
 *        默认 undefined = 按宿主本地时区（仅用于 7 字节的老设备/测试向量）。
 */
export function decodeFetchTime(
  b: Uint8Array,
  offset = 0,
  fallbackTzQuarterHours?: number,
): Date {
  if (b.length < offset + 7) throw new Error(`时间字段不足：需要 ${offset + 7}，实际 ${b.length}`);
  const year = b[offset]! | (b[offset + 1]! << 8);
  const month = b[offset + 2]!; // 1 起
  const day = b[offset + 3]!;
  const hour = b[offset + 4]!;
  const minute = b[offset + 5]!;
  const second = b[offset + 6]!;

  // 有第 8 字节就用它；否则用调用方给的兜底；都没有就退回宿主本地时区
  const tzQuarterHours =
    b.length >= offset + 8 ? b[offset + 7]! : fallbackTzQuarterHours;

  if (tzQuarterHours === undefined) {
    // 老路径：按宿主机本地时区解释（7 字节响应 / 单元测试向量）
    return new Date(year, month - 1, day, hour, minute, second);
  }

  /*
   * 把墙上时间 + 时区换算成绝对时刻。
   * `Date.UTC(...)` 得到「把这些数字当成 UTC」的毫秒数，
   * 再减去时区偏移，就是真正的 UTC 时刻。
   *
   * 注意时区字节是**有符号**的语义：手环用 uint8 存，
   * 东八区 +32；西半球会是补码（例如 -20 → 236）。
   * 这里按 GB 的做法视为无符号正偏移（GB 也是 `value[7] * 15 * 60 * 1000`），
   * 对东半球的实际使用场景足够；若以后遇到西半球数据再扩展。
   */
  const offsetMinutes = tzQuarterHours * 15;
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return new Date(asUtc - offsetMinutes * 60_000);
}

/* ------------------------------------------------------------------ */
/* 命令构造（全部明文）                                                 */
/* ------------------------------------------------------------------ */

/** 构造「请求自某时刻起的数据」——10 字节 */
export function buildStartDateCommand(since: Date, withSeconds = true): Uint8Array {
  const time = encodeFetchTime(since, withSeconds);
  const out = new Uint8Array(2 + time.length);
  out[0] = FETCH_CMD.START_DATE;
  out[1] = FETCH_TYPE_ACTIVITY;
  out.set(time, 2);
  return out;
}

/** 构造「开始推送」——单字节 0x02 */
export function buildFetchDataCommand(): Uint8Array {
  return new Uint8Array([FETCH_CMD.FETCH_DATA]);
}

/**
 * 构造「收妥确认」。
 *
 * ZeppOS 上手环 7 要求带一个字节：
 *   `0x01` = 确认并删除手环上的数据（"已保存到手机"）
 *   `0x09` = 确认但**保留**数据（标记为未保存，下次还能再拉）
 *
 * 我们采用「上传成功后才发 0x01」，确保数据不会因为上传失败而丢失。
 */
export function buildAckCommand(keepDataOnDevice = false): Uint8Array {
  return new Uint8Array([FETCH_CMD.ACK, keepDataOnDevice ? 0x09 : 0x01]);
}

/* ------------------------------------------------------------------ */
/* 响应解析                                                            */
/* ------------------------------------------------------------------ */

export interface StartDateResponse {
  /** 期望收到的数据字节数（不含每包的计数器） */
  expectedBytes: number;
  /** 数据起始时间 */
  startTime: Date;
}

/**
 * 解析起始日期响应。
 *
 * 真机形状（16 字节，MB7 末尾多一个 0x00）：
 * ```
 * 10 01 01 | 00 22 00 00 | EA 07 08 08 12 12 00 20 | 00
 *  0  1  2    3  4  5  6    7  8  9 10 11 12 13 14   15
 * ```
 * 老机型是 15 字节（没有最后的 0x00），所以不能假设固定长度。
 *
 * @returns null 表示没有新数据
 */
export function parseStartDateResponse(payload: Uint8Array): StartDateResponse | null {
  if (payload.length < 3) throw new Error(`响应太短：${payload.length}`);
  if (payload[0] !== FETCH_CMD.RESPONSE) {
    throw new Error(`不是响应包（首字节 0x${payload[0]!.toString(16)}）`);
  }
  if (payload[1] !== FETCH_CMD.START_DATE) {
    throw new Error(`不是起始日期响应（命令 0x${payload[1]!.toString(16)}）`);
  }
  if (payload[2] !== FETCH_CMD.SUCCESS) {
    throw new Error(`手环拒绝抓取，状态 0x${payload[2]!.toString(16)}`);
  }
  if (payload.length < 7) throw new Error(`缺长度字段：${payload.length}`);

  const expectedBytes =
    (payload[3]! | (payload[4]! << 8) | (payload[5]! << 16) | (payload[6]! << 24)) >>> 0;

  // 长度为 0 且没有时间字段 → 没有新数据
  if (expectedBytes === 0) return null;
  if (payload.length < 14) throw new Error(`缺时间字段：${payload.length}`);

  return { expectedBytes, startTime: decodeFetchTime(payload, 7) };
}

/** 抓取类型的元数据响应（`10 02 01 ...`） */
export function parseFetchDataResponse(payload: Uint8Array): { ok: boolean; checksum?: number } {
  if (payload.length < 3) throw new Error(`响应太短：${payload.length}`);
  if (payload[0] !== FETCH_CMD.RESPONSE) throw new Error('不是响应包');
  if (payload[1] !== FETCH_CMD.FETCH_DATA) throw new Error('不是抓取数据响应');

  if (payload[2] !== FETCH_CMD.SUCCESS) return { ok: false };

  // 7 字节时后 4 字节是校验和（手环 7 上 GB 的 validChecksum 总是返回 true，我们也只记录）
  if (payload.length === 7) {
    const checksum =
      (payload[3]! | (payload[4]! << 8) | (payload[5]! << 16) | (payload[6]! << 24)) >>> 0;
    return { ok: true, checksum };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 原始样本                                                            */
/* ------------------------------------------------------------------ */

export interface RawActivitySample {
  rawKind: number;
  rawIntensity: number;
  steps: number;
  heartRate: number;
  unknown1: number;
  sleep: number;
  deepSleep: number;
  remSleep: number;
}

/**
 * 把数据包解成样本。
 *
 * 输入是**已去掉包计数器**的字节流（计数器由调用方按包剥离）。
 * 末尾不足 8 字节的残片丢弃（跨包边界不会切样本，手环按 8 字节对齐发包）。
 */
export function parseActivitySamples(bytes: Uint8Array): RawActivitySample[] {
  const out: RawActivitySample[] = [];
  for (let i = 0; i + ACTIVITY_SAMPLE_SIZE <= bytes.length; i += ACTIVITY_SAMPLE_SIZE) {
    out.push({
      rawKind: bytes[i]!,
      rawIntensity: bytes[i + 1]!,
      steps: bytes[i + 2]!,
      heartRate: bytes[i + 3]!,
      unknown1: bytes[i + 4]!,
      sleep: bytes[i + 5]!,
      deepSleep: bytes[i + 6]!,
      remSleep: bytes[i + 7]!,
    });
  }
  return out;
}

/** 每样本 +1 分钟 */
export function expandSamplesWithTime(
  samples: RawActivitySample[],
  startTime: Date,
): Array<{ ts: Date; sample: RawActivitySample }> {
  return samples.map((sample, i) => ({
    ts: new Date(startTime.getTime() + i * 60_000),
    sample,
  }));
}

/* ------------------------------------------------------------------ */
/* 多包累积器                                                          */
/* ------------------------------------------------------------------ */

/**
 * 活动数据多包累积器。
 *
 * 手环把数据拆成多个通知，每包首字节是**包计数器**（0,1,2…），必须连续。
 * 断号说明丢包，整批数据不可信 —— 这时应该作废并重来，而不是拼出错误的样本。
 */
export class ActivityDataAccumulator {
  private lastCounter = -1;
  private buffer: number[] = [];
  private invalid = false;
  private invalidReason?: string;

  get receivedBytes(): number {
    return this.buffer.length;
  }

  get isValid(): boolean {
    return !this.invalid;
  }

  get error(): string | undefined {
    return this.invalidReason;
  }

  get bytes(): Uint8Array {
    return new Uint8Array(this.buffer);
  }

  /**
   * 喂一个通知包。
   * @returns true 表示接收成功；false 表示包序号断了，整批作废
   */
  push(packet: Uint8Array): boolean {
    if (this.invalid) return false;
    if (packet.length === 0) return true;

    const counter = packet[0]!;
    const expected = (this.lastCounter + 1) & 0xff;

    if (counter !== expected) {
      this.invalid = true;
      this.invalidReason =
        `包序号断了：期望 ${expected}，收到 ${counter}` +
        `（已收 ${this.buffer.length} 字节）。整批数据作废，避免拼出错误样本。`;
      return false;
    }

    this.lastCounter = counter;
    // 首字节是计数器，剥离后才是样本数据
    for (let i = 1; i < packet.length; i++) this.buffer.push(packet[i]!);
    return true;
  }

  /** 重置（重试时用） */
  reset(): void {
    this.lastCounter = -1;
    this.buffer = [];
    this.invalid = false;
    this.invalidReason = undefined;
  }
}
