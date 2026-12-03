/**
 * 手环 7 认证模块 —— chunked 2021 传输层上的 ECDH B-163 握手
 *
 * ## 为什么认证和抓取是两个模块
 * 真机（2026-10-21）坐实了手环 7 用的是**两条完全不同的通道**：
 *
 * | 用途 | 特征 | 封装 | 模块 |
 * |---|---|---|---|
 * | 认证 | 写 `00000016` / 读 `00000017` | chunked 2021 帧（端点 0x0082） | **本文件** |
 * | 活动数据 | 写 `00000004` / 读 `00000004`+`00000005` | 明文裸包 | `huami-activity.ts` |
 *
 * 硬凑成一个模块只会让人以为两处都走 chunked —— 那是最初版本跑不通的根源。
 *
 * ## 认证流程（端点 0x0082，**全程明文帧**）
 * ```
 * 主机 → { 04 02 00 02 + 48B 公钥 }                      上报 ECDH 公钥
 * 设备 → { 10 04 01 + 16B 随机数 + 48B 设备公钥 }        回随机数 + 公钥
 * 主机   共享密钥 = ECDH(私钥, 设备公钥)
 *        会话密钥 = shared[8..24] XOR authkey
 *        加密序号 = uint32(shared[0..4])
 * 主机 → { 05 + AES(随机, authkey) + AES(随机, 会话密钥) }  双重加密随机数
 * 设备 → { 10 05 01 }  成功 / { 10 05 25 } authkey 错
 * ```
 *
 * ## ⚠ 为什么认证回复必须用**明文帧**
 * 上游 `ZeppOsAuthenticationService` 的构造函数是 `super(support, false)`，
 * 即 `isEncrypted() == false`。载荷内部的两层 AES 是**应用层**加密，
 * 与 chunked **传输层**加密是两回事，不能混用。
 *
 * 我第一次用加密帧发第二步，手环完全不理（真机实测：4 帧发出去无任何响应）。
 * 改成明文帧后立刻回 `10 05 01`。
 *
 * ## 来源
 * 协议事实来自 Gadgetbridge（AGPLv3）的 `ZeppOsAuthenticationService.java`、
 * `Huami2021ChunkedEncoder/Decoder.java`、`ZeppOsBtleSupport.java`。
 * 按互操作必需独立改写。本项目个人自用、不分发，AGPL 义务不触发。
 */

import { aes128EcbEncrypt } from './aes.ts';
import { ecdhGeneratePublic, ecdhGenerateShared, ecdhRandomPrivateKey } from './huami-b163.ts';
import { encodeChunked } from './huami-chunked.ts';

/* ------------------------------------------------------------------ */
/* GATT 常量（真机扫描确认）                                            */
/* ------------------------------------------------------------------ */

const UUID_BASE = '-0000-3512-2118-0009af100700';

/** 小米手环服务（FEE0） */
export const HUAMI_UUID_SERVICE_MIBAND = '0000fee0-0000-1000-8000-00805f9b34fb';

/**
 * 手环 7 用到的特征 —— **2026-10-21 真机扫描结果，不是照抄源码猜的**
 *
 * 真机在 `fee0` 下实际只列出：
 * ```
 *   2a2b      标准当前时间
 *   00000001 / 00000002 / 00000004 / 00000005 / 00000006
 *   00000016  chunked 2021 写
 *   00000017  chunked 2021 读
 * ```
 *
 * **没有 `00000009`** —— 我最初照 Gadgetbridge 的 `UUID_CHARACTERISTIC_AUTH`
 * 写死 `00000009`，真机上根本写不进去，且不会有任何报错（写个不存在的特征
 * 在 Android BLE 上表现为静默失败），排查了很久。
 */
export const HUAMI_UUID = {
  /** chunked 2021 写入（认证请求都写这里） */
  chunkedWrite: '00000016' + UUID_BASE,
  /** chunked 2021 读取（认证响应都从这里来） */
  chunkedRead: '00000017' + UUID_BASE,
} as const;

/** 认证服务端点号（放在 chunked 帧头的 2 字节 type 里） */
export const AUTH_ENDPOINT = 0x0082;

/* ------------------------------------------------------------------ */
/* 命令常量                                                            */
/* ------------------------------------------------------------------ */

export const AUTH = {
  /** 上报公钥 */
  PUB_KEY: 0x04,
  /** 提交会话密钥确认 */
  SESSION_KEY: 0x05,
  /** authkey 错（排错时最该看的字节） */
  WRONG_KEY: 0x25,
  /** 响应前缀 */
  RESPONSE: 0x10,
  /** 成功 */
  SUCCESS: 0x01,
} as const;

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

export interface AuthState {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  /** 认证成功后才有的会话密钥（抓取阶段不需要它，因为抓取是明文） */
  sessionKey?: Uint8Array;
  encryptionSequence?: number;
  phase: 'idle' | 'pubkey-sent' | 'await-confirm' | 'authenticated' | 'failed';
  error?: string;
  /** chunked 写句柄（每条消息 +1） */
  writeHandle: number;
}

/* ------------------------------------------------------------------ */
/* authkey                                                             */
/* ------------------------------------------------------------------ */

/**
 * authkey（32 位十六进制或 16 字节）→ 16 字节。
 *
 * 用户从小米运动健康日志里取到的是 32 位十六进制（如
 * `39b714ce837634d1bc7e214c8aa2cbae`），有时带 `0x` 前缀。
 */
export function parseAuthKey(authKey: string | Uint8Array): Uint8Array {
  if (authKey instanceof Uint8Array) {
    if (authKey.length !== 16) {
      throw new Error(`authkey 必须是 16 字节，得到 ${authKey.length} 字节`);
    }
    return authKey;
  }
  const s = authKey.trim().replace(/^0x/i, '');
  if (s.length !== 32) {
    throw new Error(`authkey 必须是 32 位十六进制字符，得到 ${s.length} 位：${authKey}`);
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const b = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(b)) throw new Error(`authkey 含非法字符：${s}`);
    out[i] = b;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 第一步：上报公钥                                                     */
/* ------------------------------------------------------------------ */

export interface AuthStartResult {
  state: AuthState;
  /** 要写出去的 chunked 帧（明文） */
  frames: Uint8Array[];
}

/**
 * 生成 ECDH 密钥对并产出认证请求帧。
 *
 * 计算量：`ecdhGeneratePublic` 约 0.7 秒（B-163 上的 163 位标量乘）。
 * UI 上应该给"正在算密钥…"的提示，不要让它看起来卡死。
 */
export function authStart(mtu = 23): AuthStartResult {
  const privateKey = ecdhRandomPrivateKey();
  const publicKey = ecdhGeneratePublic(privateKey);

  const state: AuthState = {
    privateKey,
    publicKey,
    phase: 'pubkey-sent',
    writeHandle: 1,
  };

  const payload = new Uint8Array(4 + 48);
  payload[0] = AUTH.PUB_KEY;
  payload[1] = 0x02;
  payload[2] = 0x00;
  payload[3] = 0x02;
  payload.set(publicKey, 4);

  const frames = encodeChunked(payload, AUTH_ENDPOINT, state.writeHandle, {
    encrypt: false,
    mtu,
  });

  return { state, frames };
}

/* ------------------------------------------------------------------ */
/* 第二步：提交双重加密随机数                                            */
/* ------------------------------------------------------------------ */

export interface AuthPubKeyResult {
  frames: Uint8Array[];
}

/**
 * 处理设备回的「随机数 + 公钥」，产出双重加密随机数的帧。
 *
 * @param payload 设备响应（`10 04 01` + 16B 随机数 + 48B 公钥 = 67 字节）
 */
export function authHandlePubKey(
  state: AuthState,
  payload: Uint8Array,
  authKey: Uint8Array,
  mtu = 23,
): AuthPubKeyResult {
  if (payload.length < 3 + 16 + 48) {
    throw new Error(`公钥响应太短：${payload.length} 字节（期望 ≥67）`);
  }
  if (payload[0] !== AUTH.RESPONSE) {
    throw new Error(`首字节不是 0x10：0x${payload[0]!.toString(16)}`);
  }
  if (payload[1] !== AUTH.PUB_KEY) {
    throw new Error(`命令不是 0x04：0x${payload[1]!.toString(16)}`);
  }
  if (payload[2] !== AUTH.SUCCESS) {
    throw new Error(`手环拒绝公钥，状态 0x${payload[2]!.toString(16)}`);
  }

  const remoteRandom = payload.subarray(3, 19);
  const remotePublicKey = payload.subarray(19, 67);

  const shared = ecdhGenerateShared(state.privateKey, remotePublicKey);
  if (!shared) throw new Error('设备公钥非法（不在曲线上），ECDH 失败');

  /*
   * 会话密钥派生（与上游逐字节一致）：
   *   sessionKey[i] = shared[i + 8] ^ authKey[i]      i = 0..15
   *   encryptionSequence = uint32_le(shared[0..4])
   *
   * 注意 shared 的前 8 字节是"加密序号"用的，会话密钥从第 8 字节起。
   */
  const sessionKey = new Uint8Array(16);
  for (let i = 0; i < 16; i++) sessionKey[i] = shared[i + 8]! ^ authKey[i]!;

  const encryptionSequence =
    (shared[0]! | (shared[1]! << 8) | (shared[2]! << 16) | (shared[3]! << 24)) >>> 0;

  state.sessionKey = sessionKey;
  state.encryptionSequence = encryptionSequence;
  state.phase = 'await-confirm';

  const enc1 = aes128EcbEncrypt(authKey, remoteRandom);
  const enc2 = aes128EcbEncrypt(sessionKey, remoteRandom);

  const cmd = new Uint8Array(33);
  cmd[0] = AUTH.SESSION_KEY;
  cmd.set(enc1.subarray(0, 16), 1);
  cmd.set(enc2.subarray(0, 16), 17);

  state.writeHandle = (state.writeHandle + 1) & 0xff;
  if (state.writeHandle === 0) state.writeHandle = 1;

  /*
   * ⚠ 用**明文帧**（encrypt: false）。
   * 上游认证服务是 `super(support, false)`，全程明文。
   * 载荷里的两层 AES 是应用层加密，与 chunked 传输层加密无关。
   * 用加密帧的后果：手环完全不响应（真机实测）。
   */
  const frames = encodeChunked(cmd, AUTH_ENDPOINT, state.writeHandle, {
    encrypt: false,
    mtu,
  });

  return { frames };
}

/* ------------------------------------------------------------------ */
/* 第三步：确认                                                         */
/* ------------------------------------------------------------------ */

/**
 * 处理认证确认。
 *
 * @returns true 表示认证成功
 */
export function authHandleConfirm(state: AuthState, payload: Uint8Array): boolean {
  if (payload.length < 3) {
    state.phase = 'failed';
    state.error = `确认包太短：${payload.length} 字节`;
    return false;
  }
  if (payload[0] !== AUTH.RESPONSE || payload[1] !== AUTH.SESSION_KEY) {
    state.phase = 'failed';
    state.error = `不是认证确认包：${hex(payload.subarray(0, 3))}`;
    return false;
  }
  if (payload[2] === AUTH.WRONG_KEY) {
    state.phase = 'failed';
    state.error =
      'authkey 不对（手环回 0x25）。请从小米运动健康日志重新取 huamiAuthKey，' +
      '或确认手环没被重置过（重置后 authkey 会变）。';
    return false;
  }
  if (payload[2] !== AUTH.SUCCESS) {
    state.phase = 'failed';
    state.error = `认证失败，状态 0x${payload[2]!.toString(16)}`;
    return false;
  }
  state.phase = 'authenticated';
  return true;
}

function hex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join(' ');
}
