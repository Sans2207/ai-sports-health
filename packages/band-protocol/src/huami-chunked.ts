/**
 * Huami 2021 chunked 传输层 —— 手环 7 真正在用的封装格式
 *
 * ## 为什么需要这一层（重要的认知修正）
 *
 * 一开始我以为手环 7 用老的 `00000009` 认证特征直接收发裸包。**真机扫描证明这是错的**：
 *
 * ```
 * 服务 fee0
 *   00000004-...  [writeWithoutResponse, notify]   ← 活动数据控制
 *   00000005-...  [notify]                          ← 活动数据
 *   00000016-...  [writeWithoutResponse, notify]   ← chunked 2021 **写**
 *   00000017-...  [writeWithoutResponse, notify]   ← chunked 2021 **读**
 *   00000009        ← 不存在！
 * ```
 *
 * 手环 7（ZeppOS）把所有应用层数据都塞进 `0x03` 开头的 chunked 帧，
 * 认证请求体（`04 02 00 02 + 公钥`）只是这个帧的**载荷**。
 * 所以必须先实现这一层，否则发出去的字节手环根本不认。
 *
 * ## 帧格式（逐字节对照 Gadgetbridge `Huami2021ChunkedEncoder`）
 *
 * ```
 * 偏移  长度  含义
 *  0     1    固定 0x03
 *  1     1    flags: bit0=首块 bit1=末块 bit2=要ack bit3=载荷已加密
 *  2     1    writeHandle（自增计数器，从 1 开始）
 *  3     1    chunk 序号（从 0 开始）
 *  4..   变长  首块额外带：4B 原始长度(LE) + 2B 端点类型(LE)，然后才是数据
 * ```
 *
 * 加密时（extended_flags + encrypt）载荷构造：
 * ```
 *   payload = data || seqNr(4B LE) || crc32(data||seqNr)(4B LE) || 补零到 16 对齐
 *   key     = sessionKey[i] ^ writeHandle   (i = 0..15)
 *   wire    = AES-128-ECB(key, payload)
 * ```
 * 注意每帧的 AES 密钥都被 writeHandle 异或过 —— 这是它和"普通 ECB"最大的区别。
 *
 * ## 解码要点
 * 首块的 flags bit0 置位时，先读 4B 长度 + 2B 类型，才是数据；
 * 末块到达后才解密（密钥 = sessionKey ^ handle），并按原始长度截断。
 *
 * ## 来源
 * 协议事实来自 Gadgetbridge（AGPLv3）的 `Huami2021ChunkedEncoder/Decoder.java`、
 * `ZeppOsSupport.java`、`CryptoUtils.java`，按互操作必需独立改写为 TypeScript。
 * 本项目个人自用、不分发。
 */

import { aes128EcbEncrypt, aes128EcbDecrypt } from './aes.ts';
import { crc32 } from './crc32-huami.ts';

/* ------------------------------------------------------------------ */
/* 常量                                                               */
/* ------------------------------------------------------------------ */

/** 帧首字节 */
export const CHUNK_MAGIC = 0x03;

/** flags 位 */
export const CHUNK_FLAG = {
  FIRST: 0x01,
  LAST: 0x02,
  NEEDS_ACK: 0x04,
  ENCRYPTED: 0x08,
} as const;

/** 写到设备的特征（chunked 2021 write） */
export const CHUNK_WRITE_UUID = '00000016-0000-3512-2118-0009af100700';
/** 从设备读的特征（chunked 2021 read） */
export const CHUNK_READ_UUID = '00000017-0000-3512-2118-0009af100700';

/** MTU 默认能写的最大块（ATT 头 3 字节，23-3=20） */
export const DEFAULT_MTU = 23;

/* ------------------------------------------------------------------ */
/* 编码                                                               */
/* ------------------------------------------------------------------ */

/**
 * 单块最大可写载荷。
 *
 * Gadgetbridge `calcMaxWriteChunk(mMTU)`：Windows/Android 上 MTU 23 时得到 20。
 * 保守取 `MTU - 3`，与 BLE 规范一致。
 */
export function calcMaxWriteChunk(mtu: number): number {
  return Math.max(20, mtu - 3);
}

export interface EncodeOptions {
  /** GATT MTU（默认 23，握手后可协商到 247） */
  mtu?: number;
  /** 会话密钥（加密时必须给） */
  sessionKey?: Uint8Array;
  /** 加密序号（每帧 +1，来自 ECDH 共享密钥前 4 字节） */
  seqNr?: number;
  /** 是否加密载荷 */
  encrypt?: boolean;
  /** 是否用 extended header（多 1 字节；ZeppOS 手环用 true） */
  extendedFlags?: boolean;
}

/**
 * 把应用层数据编码成一串 chunked 帧。
 *
 * @returns 帧数组（按顺序依次写入 CHUNK_WRITE_UUID）
 */
export function encodeChunked(
  data: Uint8Array,
  type: number,
  writeHandle: number,
  opts: EncodeOptions = {},
): Uint8Array[] {
  const mtu = opts.mtu ?? DEFAULT_MTU;
  const encrypt = opts.encrypt ?? false;
  const extended = opts.extendedFlags ?? true;

  if (encrypt && !opts.sessionKey) {
    throw new Error('加密帧必须提供 sessionKey');
  }

  /** 首块头长度：2B(magic+flags) + 3B(ext+handle+count) + 4B(len) + 2B(type)；
   *  后续块不再带 len/type，所以会变短（用 let，循环里要改）。
   *  对照 Gadgetbridge：header_size 初值 10，extended 时 +1。 */
  let headerSize = extended ? 11 : 10;

  let wire: Uint8Array;
  const rawLength = data.length;

  if (encrypt) {
    const sessionKey = opts.sessionKey!;
    // 每帧密钥 = sessionKey ^ writeHandle（不是全局密钥！）
    const messageKey = new Uint8Array(16);
    for (let i = 0; i < 16; i++) messageKey[i] = sessionKey[i]! ^ (writeHandle & 0xff);

    // 明文 = data || seqNr(4) || crc32(data||seqNr)(4)，补零到 16 对齐
    let encLen = rawLength + 8;
    const overflow = encLen % 16;
    if (overflow > 0) encLen += 16 - overflow;

    const payload = new Uint8Array(encLen);
    payload.set(data, 0);

    const seq = (opts.seqNr ?? 0) >>> 0;
    payload[rawLength] = seq & 0xff;
    payload[rawLength + 1] = (seq >>> 8) & 0xff;
    payload[rawLength + 2] = (seq >>> 16) & 0xff;
    payload[rawLength + 3] = (seq >>> 24) & 0xff;

    // CRC32 覆盖 data + seqNr（不含 CRC 自身字段）
    const crc = crc32(payload.subarray(0, rawLength + 4));
    payload[rawLength + 4] = crc & 0xff;
    payload[rawLength + 5] = (crc >>> 8) & 0xff;
    payload[rawLength + 6] = (crc >>> 16) & 0xff;
    payload[rawLength + 7] = (crc >>> 24) & 0xff;

    wire = aes128EcbEncrypt(messageKey, payload);
  } else {
    wire = data;
  }

  /* ---- 切块 ---- */
  const frames: Uint8Array[] = [];

  // 零长度载荷也要发一帧（首块即末块），否则接收端永远等不到消息。
  // 这个情况真实存在：某些命令就是空体（如「开始拉数据」）。
  if (wire.length === 0) {
    let flags = CHUNK_FLAG.FIRST | CHUNK_FLAG.LAST | CHUNK_FLAG.NEEDS_ACK;
    if (encrypt) flags |= CHUNK_FLAG.ENCRYPTED;

    const frame = new Uint8Array(headerSize);
    frame[0] = CHUNK_MAGIC;
    frame[1] = flags;

    let j = 2;
    if (extended) {
      frame[j++] = 0;
      frame[j++] = writeHandle & 0xff;
      frame[j++] = 0;
    } else {
      frame[j++] = writeHandle & 0xff;
      frame[j++] = 0;
    }
    frame[j++] = rawLength & 0xff;
    frame[j++] = (rawLength >>> 8) & 0xff;
    frame[j++] = (rawLength >>> 16) & 0xff;
    frame[j++] = (rawLength >>> 24) & 0xff;
    frame[j++] = type & 0xff;
    frame[j++] = (type >>> 8) & 0xff;

    frames.push(frame);
    return frames;
  }

  let remaining = wire.length;
  let offset = 0;
  let count = 0;
  let isFirst = true;

  while (remaining > 0) {
    const maxChunk = calcMaxWriteChunk(mtu) - headerSize;
    const copyBytes = Math.min(remaining, Math.max(1, maxChunk));

    let flags = 0;
    if (encrypt) flags |= CHUNK_FLAG.ENCRYPTED;
    if (isFirst) flags |= CHUNK_FLAG.FIRST;
    if (remaining <= maxChunk) {
      flags |= CHUNK_FLAG.LAST;
      flags |= CHUNK_FLAG.NEEDS_ACK;
    }

    const frame = new Uint8Array(copyBytes + headerSize);
    frame[0] = CHUNK_MAGIC;
    frame[1] = flags;

    let i = 2;
    if (extended) {
      frame[i++] = 0; // extended 保留字节（Gadgetbridge 写 0）
      frame[i++] = writeHandle & 0xff;
      frame[i++] = count & 0xff;
    } else {
      frame[i++] = writeHandle & 0xff;
      frame[i++] = count & 0xff;
    }

    if (isFirst) {
      // 原始长度（未加密时的长度，4B 小端）
      frame[i++] = rawLength & 0xff;
      frame[i++] = (rawLength >>> 8) & 0xff;
      frame[i++] = (rawLength >>> 16) & 0xff;
      frame[i++] = (rawLength >>> 24) & 0xff;
      // 端点类型（2B 小端）
      frame[i++] = type & 0xff;
      frame[i++] = (type >>> 8) & 0xff;
    }

    frame.set(wire.subarray(offset, offset + copyBytes), i);
    frames.push(frame);

    offset += copyBytes;
    remaining -= copyBytes;
    count++;
    isFirst = false;

    // 首块之后头变短（不再带长度/类型）
    headerSize = extended ? 5 : 4;
  }

  return frames;
}

/* ------------------------------------------------------------------ */
/* 解码                                                               */
/* ------------------------------------------------------------------ */

/** 一个完整的应用层消息 */
export interface DecodedMessage {
  /** 端点类型（如 0x0082 = 认证） */
  type: number;
  /** 解码后的载荷 */
  payload: Uint8Array;
  /** 需要回 ack 时非空 */
  ack?: { handle: number; count: number };
}

/**
 * 有状态的 chunked 解码器（一个连接一个实例）。
 *
 * 必须保留状态：一条消息可能被拆成多帧，要跨帧累积。
 */
export class ChunkedDecoder {
  private currentHandle: number | null = null;
  private currentType = 0;
  private currentLength = 0;
  private encrypted = false;
  private buffer: number[] = [];
  private extended: boolean;

  /** 最近一帧的 handle/count，回 ack 时要用 */
  lastHandle = 0;
  lastCount = 0;

  constructor(extendedFlags = true) {
    this.extended = extendedFlags;
  }

  /**
   * 喂一帧，可能返回一条完整消息（未收齐时返回 null）。
   */
  decode(frame: Uint8Array, sessionKey?: Uint8Array): DecodedMessage | null {
    if (frame.length < 4) return null;
    if (frame[0] !== CHUNK_MAGIC) return null;

    const flags = frame[1]!;
    const encrypted = (flags & CHUNK_FLAG.ENCRYPTED) !== 0;
    const firstChunk = (flags & CHUNK_FLAG.FIRST) !== 0;
    const lastChunk = (flags & CHUNK_FLAG.LAST) !== 0;
    const needsAck = (flags & CHUNK_FLAG.NEEDS_ACK) !== 0;

    let i = 2;
    if (this.extended) i++; // 跳过 extended 保留字节

    const handle = frame[i++]!;
    if (this.currentHandle !== null && this.currentHandle !== handle) {
      // handle 变了说明上一条没解完，丢弃重来
      this.reset();
    }
    this.lastHandle = handle;
    this.lastCount = frame[i++]!;

    if (firstChunk) {
      this.currentLength =
        (frame[i]! | (frame[i + 1]! << 8) | (frame[i + 2]! << 16) | (frame[i + 3]! << 24)) >>> 0;
      i += 4;
      this.currentType = frame[i]! | (frame[i + 1]! << 8);
      i += 2;
      this.currentHandle = handle;
      this.encrypted = encrypted;
      this.buffer = [];

      // 加密时实际收到的字节数是「原始长度 + 8 再补到 16 对齐」
      if (encrypted) {
        let encLen = this.currentLength + 8;
        const overflow = encLen % 16;
        if (overflow > 0) encLen += 16 - overflow;
        this.buffer = new Array(encLen).fill(0);
      } else {
        this.buffer = new Array(this.currentLength).fill(0);
      }
      this.buffer.fill(0);
      this.received = 0;
    }

    if (this.currentHandle === null) return null;

    // 累积数据（chunk 为空也要能走到末块处理，零长度消息就靠这个）
    const chunk = frame.subarray(i);
    for (let k = 0; k < chunk.length && this.received < this.buffer.length; k++) {
      this.buffer[this.received++] = chunk[k]!;
    }

    if (!lastChunk) return null;

    /* ---- 末块：解密/截断/回调 ---- */
    // 用 `new Uint8Array(...)` 而不是直接持有 this.buffer 的视图：
    //  ① 解密后要按原始长度截断，subarray 的泛型是 ArrayBufferLike，赋给
    //     Uint8Array<ArrayBuffer> 会报类型错；
    //  ② 复制一份也避免 reset() 后调用方拿到的引用变脏。
    let out: Uint8Array = new Uint8Array(this.buffer);

    if (this.encrypted) {
      if (!sessionKey) {
        this.reset();
        throw new Error('收到加密帧但没有 sessionKey');
      }
      const messageKey = new Uint8Array(16);
      for (let j = 0; j < 16; j++) messageKey[j] = sessionKey[j]! ^ (this.lastHandle & 0xff);

      const decrypted = aes128EcbDecrypt(messageKey, out);
      const cut = new Uint8Array(this.currentLength);
      cut.set(decrypted.subarray(0, Math.min(this.currentLength, decrypted.length)));
      out = cut;
    }

    const msg: DecodedMessage = {
      type: this.currentType,
      payload: out,
      ack: needsAck ? { handle: this.lastHandle, count: this.lastCount } : undefined,
    };

    this.reset();
    return msg;
  }

  private received = 0;

  private reset(): void {
    this.currentHandle = null;
    this.currentType = 0;
    this.currentLength = 0;
    this.buffer = [];
    this.received = 0;
  }
}

/** 构造 chunked ack 帧（写 CHUNK_READ_UUID） */
export function buildChunkedAck(handle: number, count: number): Uint8Array {
  return new Uint8Array([0x04, 0x00, handle & 0xff, 0x01, count & 0xff]);
}
