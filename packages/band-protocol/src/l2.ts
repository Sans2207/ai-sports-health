/**
 * L2（应用层）：`1B channel + 1B opcode + payload`。
 *
 *  - channel：Pb=1（Protobuf 业务消息）；其余 Mass / File 系列 / Ota 等本桥暂不关心。
 *  - opcode：Write=1 / WriteEnc=2（payload 为会话加密后的字节）/ Read=3。
 *
 * 会话加密：AES-128-CTR，key 与 4 字节 nonce 来自认证派生（见 kdf.ts）。
 *
 * IV 怎么构造有争议，两种都留成可切换（见 CtrIvMode）：
 *  - `key`（默认）：IV = 该方向的会话密钥本身，计数器块恒为 0。
 *    这是 AstroBox `V2L2Cipher` 的做法（`aes128_ctr_crypt(enc_key, enc_key, ..)`，
 *    且从不递增），是目前唯一有真机背书的实现，先按它来。
 *  - `nonce-counter`：IV = enc_nonce(4B) ‖ 8B 递增计数器（大端）。
 *    这是「教科书式」CTR 的写法，但没有任何真机证据支持。
 * 两者都留是因为只在联调时才暴露对错：认证过了却解不开上报包，
 * 基本就是这里选错了，用 `BRIDGE_CTR_IV=nonce-counter` 翻面即可。
 *
 * 零 Node 依赖：CTR 由 ./aes.ts 的纯 JS 实现提供，行为与 Node 内置的
 * `aes-128-ctr` 一致（单测逐字节对拍）。
 */
import { aes128CtrCrypt } from './aes.ts';

export const L2_CHANNEL = {
  pb: 1,
  /** 历史数据文件流（通道号对齐 AstroBox `L2Channel::FileFitness = 5`，无消费方，只能靠真机抓包验证） */
  fileFitness: 5,
} as const;
export const L2_OPCODE = { write: 1, writeEnc: 2, read: 3 } as const;

export interface L2Packet {
  channel: number;
  opcode: number;
  payload: Uint8Array;
}

export function l2Encode(pkt: L2Packet): Uint8Array {
  const out = new Uint8Array(2 + pkt.payload.length);
  out[0] = pkt.channel;
  out[1] = pkt.opcode;
  out.set(pkt.payload, 2);
  return out;
}

export function l2Decode(buf: Uint8Array): L2Packet | null {
  if (buf.length < 2) return null;
  return { channel: buf[0]!, opcode: buf[1]!, payload: buf.slice(2) };
}

/**
 * 会话 CTR 的 IV 取法。
 *  - `key`：IV = 密钥本身（计数器块恒 0，等价于固定密钥流）
 *  - `nonce-counter`：IV = nonce(4B) ‖ 8B 大端递增计数器
 */
export type CtrIvMode = 'key' | 'nonce-counter';

/**
 * 单向会话计数器（加/解密各持一个实例）。
 *
 * ⚠️ 关键行为：每次 `update()` 都从 IV 重新开始一段密钥流（不是跨包连续流）。
 * 这与原 device-bridge 实现一致 —— 真机上是否该连成一条流属于未解之谜，
 * 不要「顺手优化」成连续计数器。
 */
export class CtrCipher {
  private counter = 0n;
  // Node strip-only 模式不支持「参数属性」，用显式字段赋值
  private readonly key: Uint8Array;
  private readonly nonce4: Uint8Array;
  private readonly mode: CtrIvMode;

  constructor(key: Uint8Array, nonce4: Uint8Array, mode: CtrIvMode = 'key') {
    this.key = key;
    this.nonce4 = nonce4;
    this.mode = mode;
  }

  private iv(): Uint8Array {
    if (this.mode === 'key') return this.key;
    const iv = new Uint8Array(16);
    iv.set(this.nonce4, 0);
    const c = this.counter++;
    for (let i = 0; i < 8; i++) {
      iv[8 + i] = Number((c >> BigInt(7 - i) * 8n) & 0xffn);
    }
    return iv;
  }

  update(data: Uint8Array): Uint8Array {
    return aes128CtrCrypt(this.key, this.iv(), data);
  }
}

/** 固定 IV 的一次性 CTR 解密（等价于用该 IV 重新起一段密钥流） */
export function ctrDecrypt(key: Uint8Array, iv16: Uint8Array, data: Uint8Array): Uint8Array {
  return aes128CtrCrypt(key, iv16, data);
}
