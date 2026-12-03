/**
 * AES-128（ECB 分组原语）/ AES-CTR / AES-CCM —— 纯 JS，零 Node 依赖。
 *
 * 为什么自己写：device-bridge 原来直接用 Node 内置 crypto 模块的 aes-128-ctr /
 * aes-128-ccm，而产品最终要跑在 Capacitor WebView 里（没有这些内置模块）。
 * WebCrypto 也不够用：
 * 它没有 CCM（只有 AES-GCM/CBC/CTR），而小米这条链路认证步 2 用的是 **AES-CCM**，
 * 所以只能自带实现。
 *
 * 只实现**加密方向**的分组函数就够了 —— CTR 与 CCM 都只调用 E(K, ·)：
 *  - CTR：密钥流 = E(IV+i)，解密与加密同一套；
 *  - CCM：CBC-MAC 只用 E，标签 = E(A0) ⊕ MAC，解密时重算标签做校验。
 * 因此这里没有逆 S 盒 / InvMixColumns，减少一份需要逐字节验证的代码。
 *
 * 互操作事实（不可改）：
 *  - CCM 标签长度 = **4 字节**（小米链路是 CCM(AES128, U4, U12)，见 kdf.ts）；
 *  - CTR 的 IV 有两种取法，见 l2.ts 的 CtrIvMode。
 *
 * 正确性由单测保证：NIST SP 800-38A 已知向量 + 与 Node 内置 crypto 逐字节对拍
 * （测试里可以用它做对照，src 不许用）。
 */

/* ------------------------------ GF(2^8) / S 盒 ------------------------------ */

/** GF(2^8) 乘法，模 AES 的不可约多项式 0x11b */
function gmul(a: number, b: number): number {
  let product = 0;
  let x = a & 0xff;
  let y = b & 0xff;
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) product ^= x;
    const highBit = x & 0x80;
    x = (x << 1) & 0xff;
    if (highBit !== 0) x ^= 0x1b;
    y >>= 1;
  }
  return product & 0xff;
}

function gpow(base: number, exponent: number): number {
  let result = 1;
  let b = base & 0xff;
  let e = exponent;
  while (e > 0) {
    if ((e & 1) !== 0) result = gmul(result, b);
    b = gmul(b, b);
    e >>= 1;
  }
  return result;
}

/** 字节循环左移（S 盒仿射变换用） */
function rotl8(value: number, n: number): number {
  return ((value << n) | (value >>> (8 - n))) & 0xff;
}

function buildSBox(): Uint8Array {
  const sbox = new Uint8Array(256);
  for (let x = 0; x < 256; x++) {
    // 有限域乘法逆元（0 的逆元定义为 0），再做仿射变换
    const inv = x === 0 ? 0 : gpow(x, 254);
    sbox[x] = (inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63) & 0xff;
  }
  return sbox;
}

const SBOX = buildSBox();

/** 逆 S 盒（解密用） */
const INV_SBOX = (() => {
  const inv = new Uint8Array(256);
  for (let i = 0; i < 256; i++) inv[SBOX[i]!] = i;
  return inv;
})();

/** 轮常量 RCON[1..10]（AES-128 只用 10 个） */
const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]);

/* --------------------------------- AES-128 --------------------------------- */

/** AES-128 密钥扩展 → 176 字节轮密钥（11 轮 × 16 字节） */
function expandKey128(key: Uint8Array): Uint8Array {
  const roundKeys = new Uint8Array(176);
  roundKeys.set(key);
  for (let word = 4; word < 44; word++) {
    const prev = (word - 1) * 4;
    let t0 = roundKeys[prev]!;
    let t1 = roundKeys[prev + 1]!;
    let t2 = roundKeys[prev + 2]!;
    let t3 = roundKeys[prev + 3]!;
    if (word % 4 === 0) {
      // RotWord + SubWord + Rcon
      const first = t0;
      t0 = SBOX[t1]! ^ RCON[word / 4 - 1]!;
      t1 = SBOX[t2]!;
      t2 = SBOX[t3]!;
      t3 = SBOX[first]!;
    }
    const base = (word - 4) * 4;
    roundKeys[word * 4] = roundKeys[base]! ^ t0;
    roundKeys[word * 4 + 1] = roundKeys[base + 1]! ^ t1;
    roundKeys[word * 4 + 2] = roundKeys[base + 2]! ^ t2;
    roundKeys[word * 4 + 3] = roundKeys[base + 3]! ^ t3;
  }
  return roundKeys;
}

function addRoundKey(state: Uint8Array, roundKeys: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i++) state[i] = state[i]! ^ roundKeys[offset + i]!;
}

function subBytes(state: Uint8Array): void {
  for (let i = 0; i < 16; i++) state[i] = SBOX[state[i]!]!;
}

/** 状态按「列主序」存：index = 4*列 + 行；ShiftRows 让第 r 行左移 r 个字节 */
function shiftRows(state: Uint8Array): void {
  const shifted = new Uint8Array(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      shifted[4 * col + row] = state[4 * ((col + row) & 3) + row]!;
    }
  }
  state.set(shifted);
}

function mixColumns(state: Uint8Array): void {
  for (let col = 0; col < 4; col++) {
    const base = col * 4;
    const a0 = state[base]!;
    const a1 = state[base + 1]!;
    const a2 = state[base + 2]!;
    const a3 = state[base + 3]!;
    const d0 = gmul(a0, 2);
    const d1 = gmul(a1, 2);
    const d2 = gmul(a2, 2);
    const d3 = gmul(a3, 2);
    state[base] = d0 ^ (d1 ^ a1) ^ a2 ^ a3;
    state[base + 1] = a0 ^ d1 ^ (d2 ^ a2) ^ a3;
    state[base + 2] = a0 ^ a1 ^ d2 ^ (d3 ^ a3);
    state[base + 3] = (d0 ^ a0) ^ a1 ^ a2 ^ d3;
  }
}

/** AES-128 单块加密原语（可复用一个实例连续加密多块，避免重复密钥扩展） */
export class Aes128 {
  private readonly roundKeys: Uint8Array;

  constructor(key: Uint8Array) {
    if (key.length !== 16) throw new Error('AES-128 密钥必须是 16 字节');
    this.roundKeys = expandKey128(key);
  }

  /** E(K, block) —— block 必须 16 字节，返回新数组 */
  encryptBlock(block: Uint8Array): Uint8Array {
    if (block.length !== 16) throw new Error('AES 分组必须是 16 字节');
    const state = new Uint8Array(block);

    addRoundKey(state, this.roundKeys, 0);
    for (let round = 1; round <= 9; round++) {
      subBytes(state);
      shiftRows(state);
      mixColumns(state);
      addRoundKey(state, this.roundKeys, round * 16);
    }
    subBytes(state);
    shiftRows(state);
    addRoundKey(state, this.roundKeys, 160);
    return state;
  }

  /**
   * D(K, block) —— 解密单块，是 encryptBlock 的严格逆运算。
   *
   * 手环 7 的活动数据是 AES-128-ECB 加密的（每 16 字节一块），
   * 没有这个函数就没法把样本读出来。
   */
  decryptBlock(block: Uint8Array): Uint8Array {
    if (block.length !== 16) throw new Error('AES 分组必须是 16 字节');
    const state = new Uint8Array(block);

    addRoundKey(state, this.roundKeys, 160);
    for (let round = 9; round >= 1; round--) {
      invShiftRows(state);
      invSubBytes(state);
      addRoundKey(state, this.roundKeys, round * 16);
      invMixColumns(state);
    }
    invShiftRows(state);
    invSubBytes(state);
    addRoundKey(state, this.roundKeys, 0);
    return state;
  }
}

/** 逆 S 盒替换 */
function invSubBytes(state: Uint8Array): void {
  for (let i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]!]!;
}

/** 逆 ShiftRows：第 r 行右移 r 个字节 */
function invShiftRows(state: Uint8Array): void {
  const shifted = new Uint8Array(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      shifted[4 * ((col + row) & 3) + row] = state[4 * col + row]!;
    }
  }
  state.set(shifted);
}

/** 逆列混合：每列乘固定的逆矩阵（0e 0b 0d 09） */
function invMixColumns(state: Uint8Array): void {
  for (let base = 0; base < 16; base += 4) {
    const a0 = state[base]!;
    const a1 = state[base + 1]!;
    const a2 = state[base + 2]!;
    const a3 = state[base + 3]!;
    state[base] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
    state[base + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
    state[base + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
    state[base + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
  }
}

/** 一次性 AES-128 单块加密（内部做密钥扩展；批量请用 {@link Aes128}） */
export function aes128EncryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  return new Aes128(key).encryptBlock(block);
}

/** AES-128-ECB 加密（长度必须是 16 的整数倍；只用于测试向量对照，协议链路不用 ECB） */
export function aes128EcbEncrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  if (data.length % 16 !== 0) throw new Error('ECB 明文长度必须是 16 的整数倍');
  const aes = new Aes128(key);
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 16) {
    out.set(aes.encryptBlock(data.subarray(offset, offset + 16)), offset);
  }
  return out;
}

/**
 * AES-128-ECB 解密（长度必须是 16 的整数倍）。
 *
 * 手环 7 的活动数据包就是「首字节计数器 + ECB 密文」，所以这条链路要用它。
 */
export function aes128EcbDecrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  if (data.length % 16 !== 0) throw new Error('ECB 密文长度必须是 16 的整数倍');
  const aes = new Aes128(key);
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 16) {
    out.set(aes.decryptBlock(data.subarray(offset, offset + 16)), offset);
  }
  return out;
}

/* -------------------------------- AES-CTR --------------------------------- */

/** 128 位大端计数器自增（CTR 块用） */
function incrementCounterBE(counter: Uint8Array): void {
  for (let i = counter.length - 1; i >= 0; i--) {
    counter[i] = counter[i]! + 1;
    if (counter[i] !== 0) return;
  }
}

/**
 * AES-128-CTR 加/解密（同一函数，对称）。
 *
 * 语义与 `createCipheriv('aes-128-ctr', key, iv)` 完全一致：IV 当作 128 位大端
 * 计数器初值，每块自增 1。**每次调用都从 IV 重新开始计数** —— 这是 l2.ts
 * `CtrCipher` 的关键行为（每个 L2 包一轮新密钥流，而不是全链路一条流）。
 */
export function aes128CtrCrypt(key: Uint8Array, iv16: Uint8Array, data: Uint8Array): Uint8Array {
  if (iv16.length !== 16) throw new Error('AES-CTR 的 IV 必须是 16 字节');
  const aes = new Aes128(key);
  const counter = new Uint8Array(iv16);
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 16) {
    const keyStream = aes.encryptBlock(counter);
    const chunk = Math.min(16, data.length - offset);
    for (let i = 0; i < chunk; i++) out[offset + i] = data[offset + i]! ^ keyStream[i]!;
    incrementCounterBE(counter);
  }
  return out;
}

/* -------------------------------- AES-CCM --------------------------------- */

/** CCM 允许的标签长度（RFC 3610：偶数 4..16） */
const CCM_TAG_LENGTHS: readonly number[] = [4, 6, 8, 10, 12, 14, 16];

function assertCcmParams(nonce: Uint8Array, tagLength: number): number {
  if (nonce.length < 7 || nonce.length > 13) {
    throw new Error('CCM nonce 长度必须是 7..13 字节（L = 15 - nonce 长度，2..8）');
  }
  if (!CCM_TAG_LENGTHS.includes(tagLength)) {
    throw new Error('CCM 认证标签长度必须是 4/6/8/10/12/14/16 之一');
  }
  return 15 - nonce.length; // L
}

function ccmCounterBlock(L: number, nonce: Uint8Array, counter: number): Uint8Array {
  const block = new Uint8Array(16);
  block[0] = L - 1; // 无 AAD、保留位为 0
  block.set(nonce, 1);
  // 计数器写在最后 L 字节（大端）
  for (let i = 0; i < L; i++) {
    block[15 - i] = Math.floor(counter / 2 ** (8 * i)) & 0xff;
  }
  return block;
}

/**
 * 把 AAD（附加认证数据）编码成 CBC-MAC 的输入块序列（RFC 3610 §2.2）。
 *
 * 只有绑定流程用得到（`BindResultV2` 的 AAD = ASCII "bind-data"）；认证/上报链路
 * 的 CCM 一律不带 AAD，所以这里保持"不传 aad 就完全走原路径"，不改变既有行为。
 */
function ccmAadBlocks(aad: Uint8Array): Uint8Array[] {
  if (aad.length === 0) return [];
  const blocks: Uint8Array[] = [];
  // 头部：a < 0xFF00 时 2 字节长度；0xFF00..0xFFFFFFFF 时 2 字节 0xFFFE + 4 字节长度。
  // 本项目的 AAD 只有 9 字节（"bind-data"），但按标准写全，避免将来遇到长 AAD 出错。
  const header: number[] = [];
  if (aad.length < 0xff00) {
    header.push((aad.length >> 8) & 0xff, aad.length & 0xff);
  } else {
    header.push(0xff, 0xfe, (aad.length >>> 24) & 0xff, (aad.length >>> 16) & 0xff, (aad.length >>> 8) & 0xff, aad.length & 0xff);
  }
  const head = Uint8Array.from(header);
  const first = new Uint8Array(16);
  first.set(head.subarray(0, Math.min(16, head.length)));
  first.set(aad.subarray(0, 16 - head.length), head.length);
  blocks.push(first);

  const consumed = 16 - head.length;
  for (let offset = consumed; offset < aad.length; offset += 16) {
    const block = new Uint8Array(16);
    block.set(aad.subarray(offset, Math.min(offset + 16, aad.length)));
    blocks.push(block);
  }
  return blocks;
}

/** 计算 CBC-MAC（覆盖 B0 + AAD + 明文；长度已编码在 B0 里，所以末块只补零） */
function ccmComputeMac(
  aes: Aes128,
  L: number,
  tagLength: number,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const b0 = new Uint8Array(16);
  b0[0] = (aad.length > 0 ? 0x40 : 0) | (((tagLength - 2) / 2) << 3) | (L - 1); // Adata | (M-2)/2 | (L-1)
  b0.set(nonce, 1);
  for (let i = 0; i < L; i++) {
    b0[15 - i] = Math.floor(plaintext.length / 2 ** (8 * i)) & 0xff;
  }

  let mac = aes.encryptBlock(b0);
  const feed = (chunk: Uint8Array): void => {
    const block = new Uint8Array(16);
    block.set(chunk);
    for (let i = 0; i < 16; i++) block[i] = block[i]! ^ mac[i]!;
    mac = aes.encryptBlock(block);
  };
  for (const block of ccmAadBlocks(aad)) feed(block);
  for (let offset = 0; offset < plaintext.length; offset += 16) {
    feed(plaintext.subarray(offset, Math.min(offset + 16, plaintext.length)));
  }
  return mac;
}

/**
 * AES-128-CCM 加密，输出布局：密文 ‖ tagLength 字节认证标签。
 * 小米链路的线上事实是 tagLength = 4（见 kdf.ts 的 CCM_TAG_LEN）。
 */
export function aes128CcmSeal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  tagLength = 4,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const L = assertCcmParams(nonce, tagLength);
  const aes = new Aes128(key);
  const mac = ccmComputeMac(aes, L, tagLength, nonce, plaintext, aad);

  const out = new Uint8Array(plaintext.length + tagLength);
  for (let offset = 0, counter = 1; offset < plaintext.length; offset += 16, counter++) {
    const keyStream = aes.encryptBlock(ccmCounterBlock(L, nonce, counter));
    const chunk = Math.min(16, plaintext.length - offset);
    for (let i = 0; i < chunk; i++) out[offset + i] = plaintext[offset + i]! ^ keyStream[i]!;
  }
  const s0 = aes.encryptBlock(ccmCounterBlock(L, nonce, 0));
  for (let i = 0; i < tagLength; i++) out[plaintext.length + i] = mac[i]! ^ s0[i]!;
  return out;
}

/**
 * AES-128-CCM 解密：先验证标签（常量时间比较），通过才返回明文；否则抛异常。
 * 任何一处不对（密钥/nonce/密文/标签被篡改）都必须抛错，不能返回部分明文。
 */
export function aes128CcmOpen(
  key: Uint8Array,
  nonce: Uint8Array,
  sealed: Uint8Array,
  tagLength = 4,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const L = assertCcmParams(nonce, tagLength);
  if (sealed.length < tagLength) {
    throw new Error(`CCM 密文长度不足（至少要有 ${tagLength} 字节认证标签）`);
  }
  const aes = new Aes128(key);
  const ciphertextLength = sealed.length - tagLength;
  const plaintext = new Uint8Array(ciphertextLength);

  for (let offset = 0, counter = 1; offset < ciphertextLength; offset += 16, counter++) {
    const keyStream = aes.encryptBlock(ccmCounterBlock(L, nonce, counter));
    const chunk = Math.min(16, ciphertextLength - offset);
    for (let i = 0; i < chunk; i++) plaintext[offset + i] = sealed[offset + i]! ^ keyStream[i]!;
  }

  const mac = ccmComputeMac(aes, L, tagLength, nonce, plaintext, aad);
  const s0 = aes.encryptBlock(ccmCounterBlock(L, nonce, 0));
  let diff = 0;
  for (let i = 0; i < tagLength; i++) diff |= (mac[i]! ^ s0[i]!) ^ sealed[ciphertextLength + i]!;
  if (diff !== 0) {
    throw new Error('CCM 认证标签校验失败（密钥 / nonce 不对，或数据被篡改）');
  }
  return plaintext;
}
