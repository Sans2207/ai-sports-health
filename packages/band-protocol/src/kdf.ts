/**
 * 小米穿戴认证密码学：kdf_miwear 密钥派生 + AES-128-CCM（认证步 2 用）。
 *
 * kdf_miwear(secret16, phoneNonce16, watchNonce16) -> 64B：
 *   1) init_key   = phoneNonce ‖ watchNonce（32B，作 HMAC key）
 *   2) hmac_key   = HMAC-SHA256(init_key, secret)
 *   3) 扩展 64B   = T(1)‖T(2)‖T(3) 截取，T(i) = HMAC(hmac_key, T(i-1) ‖ "miwear-auth" ‖ [i])
 *   切分：[0..16)=dec_key, [16..32)=enc_key, [32..36)=dec_nonce, [36..40)=enc_nonce
 *
 * 认证密钥（authkey）= 32 位十六进制字符串 → 16 字节。
 * 这些是与设备互操作必需的协议事实（来源：AstroBox-NG 公开的逆向成果 +
 * Gadgetbridge 同款实现），本文件为独立改写，不是移植其代码。
 *
 * 零 Node 依赖：HMAC-SHA256 / AES-CCM / hex 解析 / 常量时间比较全部换成本包的
 * 纯 JS 实现（./crypto.ts、./aes.ts、./util.ts），行为与原 Node 内置 crypto 版本
 * 逐字节等价（单测用 Node 内置 crypto 对拍）。
 */
import { aes128CcmOpen, aes128CcmSeal } from './aes.ts';
import { hmacSha256, randomBytes } from './crypto.ts';
import { asciiToBytes, concatBytes, equalBytesConstantTime, hexToBytes } from './util.ts';

export interface SessionKeys {
  decKey: Uint8Array; // 16B
  encKey: Uint8Array; // 16B
  decNonce: Uint8Array; // 4B
  encNonce: Uint8Array; // 4B
}

/** CCM 认证标签长度（线上事实：4 字节，不是常见的 16） */
export const CCM_TAG_LEN = 4;

/** kdf 扩展阶段固定拼接的 ASCII 标签 */
const MIWEAR_AUTH_TAG = asciiToBytes('miwear-auth');

/** 32 位十六进制 authkey（小米运动健康日志里的 token）→ 16 字节密钥 */
export function authkeyToBytes(authkey: string): Uint8Array {
  const hex = authkey.trim();
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) {
    throw new Error('authkey 应为 32 位十六进制字符串（来自小米运动健康日志的 token）');
  }
  return hexToBytes(hex);
}

/** kdf_miwear：由 16B secret + 双方 16B nonce 派生 4 段会话密钥材料 */
export function kdfMiwear(secret16: Uint8Array, phoneNonce16: Uint8Array, watchNonce16: Uint8Array): SessionKeys {
  if (secret16.length !== 16 || phoneNonce16.length !== 16 || watchNonce16.length !== 16) {
    throw new Error('kdf 输入必须是 16 字节');
  }

  const initKey = concatBytes(phoneNonce16, watchNonce16);
  const hmacKey = hmacSha256(initKey, secret16);

  const okm = new Uint8Array(64);
  let prev: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (let counter = 1; counter <= 3 && offset < 64; counter++) {
    prev = hmacSha256(hmacKey, prev, MIWEAR_AUTH_TAG, Uint8Array.of(counter));
    const take = Math.min(32, 64 - offset);
    okm.set(prev.subarray(0, take), offset);
    offset += take;
  }

  return {
    decKey: okm.slice(0, 16),
    encKey: okm.slice(16, 32),
    decNonce: okm.slice(32, 36),
    encNonce: okm.slice(36, 40),
  };
}

/** 设备签名的校验：HMAC-SHA256(decKey, watchNonce ‖ phoneNonce) === deviceSign */
export function verifyDeviceSign(keys: SessionKeys, watchNonce: Uint8Array, phoneNonce: Uint8Array, sign: Uint8Array): boolean {
  const expected = hmacSha256(keys.decKey, watchNonce, phoneNonce);
  return equalBytesConstantTime(sign, expected);
}

/** AppConfirm 里的 app_sign：HMAC-SHA256(encKey, phoneNonce ‖ watchNonce) */
export function computeAppSign(keys: SessionKeys, phoneNonce: Uint8Array, watchNonce: Uint8Array): Uint8Array {
  return hmacSha256(keys.encKey, phoneNonce, watchNonce);
}

/**
 * AES-128-CCM 加密（认证步 2 的 encrypt_companion_device 用）。
 * 输出布局：密文 ‖ **4B** 标签。
 *
 * 标签长度是 4 而不是 16：小米穿戴这条链路固定用 `CCM(AES128, U4, U12)`
 * （AstroBox crypto/aesccm.rs 与其配套的 decrypt_companion_device.py 都写死 4）。
 * 用 16 会让 encrypt_companion_device 字段多出 12 字节且标签校验不过，
 * 设备在认证步 2 直接判失败 —— 表现是「密钥明明对，但 confirm 永远不来」。
 */
export function aes128CcmEncrypt(key16: Uint8Array, nonce12: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (key16.length !== 16) throw new Error('CCM 密钥必须是 16 字节');
  if (nonce12.length !== 12) throw new Error('CCM nonce 必须是 12 字节（CCM(AES128, U4, U12)）');
  return aes128CcmSeal(key16, nonce12, plaintext, CCM_TAG_LEN);
}

/** AES-128-CCM 解密；标签校验失败抛错（不做部分输出） */
export function aes128CcmDecrypt(key16: Uint8Array, nonce12: Uint8Array, sealed: Uint8Array): Uint8Array {
  if (key16.length !== 16) throw new Error('CCM 密钥必须是 16 字节');
  if (nonce12.length !== 12) throw new Error('CCM nonce 必须是 12 字节（CCM(AES128, U4, U12)）');
  if (sealed.length < CCM_TAG_LEN) throw new Error(`CCM 密文长度不足（至少要有 ${CCM_TAG_LEN} 字节认证标签）`);
  return aes128CcmOpen(key16, nonce12, sealed, CCM_TAG_LEN);
}

/** 构造 CCM 用的 12B nonce：4B encNonce ‖ 8B 全 0 计数器 */
export function buildCcmNonce(encNonce4: Uint8Array): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce.set(encNonce4, 0);
  return nonce;
}

/** 16 字节随机（认证步 1 的 phone_random） */
export function randomBytes16(): Uint8Array {
  return randomBytes(16);
}
