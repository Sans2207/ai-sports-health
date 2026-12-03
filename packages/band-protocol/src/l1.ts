/**
 * L1 帧（传输层）—— 小米穿戴链路的分帧/序号/校验/确认层。
 *
 * 帧布局（全小端）：
 *   [0..1] magic 0xA5A5 | [2] type|frx | [3] seq | [4..5] length | [6..7] crc16 | payload
 *   type: Nak=0 / Ack=1 / Cmd=2 / Data=3（低 4 位）；frx 为 bit4 标志位。
 *
 * 协议事实来源：AstroBox-NG（AGPL）公开的 xiaomi 协议逆向成果；本文件为独立改写
 * （clean-room），仅描述互操作性必需的线上格式，未搬运其代码。
 *
 * 本文件零 Node 依赖（只依赖 ./crc.ts），是共享包里唯一处理字节流分帧的模块；
 * 序号/在途窗口等「会话状态」不在这里，留在 device-bridge 的 session.ts。
 */
import { crc16Arc } from './crc.ts';

export const L1_TYPE = { nak: 0, ack: 1, cmd: 2, data: 3 } as const;
export type L1Type = (typeof L1_TYPE)[keyof typeof L1_TYPE];

const MAGIC = 0xa5a5;
const HEADER_LEN = 8;
const TYPE_MASK = 0x0f;
const FRX_MASK = 0x10;

export interface L1Packet {
  type: L1Type;
  frx: boolean;
  seq: number;
  payload: Uint8Array;
}

export function l1Encode(pkt: Pick<L1Packet, 'type' | 'frx' | 'seq'> & { payload: Uint8Array }): Uint8Array {
  const out = new Uint8Array(HEADER_LEN + pkt.payload.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, MAGIC, true);
  out[2] = (pkt.type & TYPE_MASK) | (pkt.frx ? FRX_MASK : 0);
  out[3] = pkt.seq & 0xff;
  view.setUint16(4, pkt.payload.length, true);
  view.setUint16(6, crc16Arc(pkt.payload), true);
  out.set(pkt.payload, HEADER_LEN);
  return out;
}

export interface L1DecodeResult {
  packet: L1Packet;
  consumed: number;
}

/**
 * 从字节流头部解一帧。流式传输（SPP/BLE）会把帧切碎，调用方按返回值续读：
 *  - wantMore：字节还不够一帧，等更多
 *  - badMagic：帧头非法，调用方可跳 1 字节重新同步
 *  - badCrc：长度完整但校验不过（丢帧，等重传）
 */
export function l1TryDecode(buf: Uint8Array): L1DecodeResult | { wantMore: true } | { badMagic: true } | { badCrc: true } {
  if (buf.length < HEADER_LEN) return { wantMore: true };
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint16(0, true) !== MAGIC) return { badMagic: true };

  const tf = buf[2]!;
  const type = (tf & TYPE_MASK) as L1Type;
  // 类型只有 0..3：越界说明这 8 字节只是"碰巧以 A5A5 开头"的噪声，按 badMagic 处理让上层跳 1 字节重同步
  if ((tf & TYPE_MASK) > 3) return { badMagic: true };
  const frx = (tf & FRX_MASK) !== 0;
  const seq = buf[3]!;
  const length = view.getUint16(4, true);
  const crc = view.getUint16(6, true);

  if (buf.length < HEADER_LEN + length) return { wantMore: true };
  const payload = buf.slice(HEADER_LEN, HEADER_LEN + length);
  if (crc16Arc(payload) !== crc) return { badCrc: true };

  return { packet: { type, frx, seq, payload }, consumed: HEADER_LEN + length };
}
