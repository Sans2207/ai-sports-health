/**
 * SHA-256 / HMAC-SHA256（纯 JS，零 Node 依赖）。
 *
 * 为什么自己写：device-bridge 原本用 Node 内置的 crypto 模块，WebView 里没有它；
 * 而 kdf_miwear 认证链全部建立在 HMAC-SHA256 上，所以这是协议栈能否搬进
 * 手机 App 的前置条件。算法本身是公开标准（FIPS 180-4 / RFC 2104），
 * 单测用 NIST / RFC 4231 已知向量 + Node 内置 crypto 逐字节对拍钉死等价性。
 */
import { concatBytes } from './util.ts';

/** SHA-256 轮常量：前 64 个素数立方根小数部分的前 32 位 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** 32 位循环右移 */
function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/** SHA-256(message) → 32 字节摘要 */
export function sha256(message: Uint8Array): Uint8Array {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  // 补位：0x80 + 若干 0 + 64 位大端比特长度，总长补齐到 64 字节整数倍
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  // 64 位长度的高 32 位 = floor(len * 8 / 2^32) = floor(len / 2^29)
  const bitLenHi = Math.floor(message.length / 0x20000000);
  const bitLenLo = (message.length * 8) >>> 0;
  padded[paddedLength - 8] = (bitLenHi >>> 24) & 0xff;
  padded[paddedLength - 7] = (bitLenHi >>> 16) & 0xff;
  padded[paddedLength - 6] = (bitLenHi >>> 8) & 0xff;
  padded[paddedLength - 5] = bitLenHi & 0xff;
  padded[paddedLength - 4] = (bitLenLo >>> 24) & 0xff;
  padded[paddedLength - 3] = (bitLenLo >>> 16) & 0xff;
  padded[paddedLength - 2] = (bitLenLo >>> 8) & 0xff;
  padded[paddedLength - 1] = bitLenLo & 0xff;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let t = 0; t < 16; t++) {
      const base = offset + t * 4;
      w[t] = ((padded[base]! << 24) | (padded[base + 1]! << 16) | (padded[base + 2]! << 8) | padded[base + 3]!) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const w15 = w[t - 15]!;
      const w2 = w[t - 2]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) >>> 0;
    }

    let a = h[0]!;
    let b = h[1]!;
    let c = h[2]!;
    let d = h[3]!;
    let e = h[4]!;
    let f = h[5]!;
    let g = h[6]!;
    let hh = h[7]!;

    for (let t = 0; t < 64; t++) {
      const sigma1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + sigma1 + ch + SHA256_K[t]! + w[t]!) >>> 0;
      const sigma0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const word = h[i]!;
    out[i * 4] = (word >>> 24) & 0xff;
    out[i * 4 + 1] = (word >>> 16) & 0xff;
    out[i * 4 + 2] = (word >>> 8) & 0xff;
    out[i * 4 + 3] = word & 0xff;
  }
  return out;
}

/** HMAC-SHA256(key, m1 ‖ m2 ‖ …) → 32 字节（RFC 2104，块长 64） */
export function hmacSha256(key: Uint8Array, ...messages: Uint8Array[]): Uint8Array {
  const blockSize = 64;
  const normalizedKey = key.length > blockSize ? sha256(key) : key;
  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(normalizedKey);

  const innerPad = new Uint8Array(blockSize);
  const outerPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    innerPad[i] = keyBlock[i]! ^ 0x36;
    outerPad[i] = keyBlock[i]! ^ 0x5c;
  }

  const innerHash = sha256(concatBytes(innerPad, ...messages));
  return sha256(concatBytes(outerPad, innerHash));
}

/** 密码学安全随机字节（globalThis.crypto：Node 19+ 与所有现代浏览器/WebView 都有） */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) throw new Error('随机字节长度必须是非负整数');
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}
