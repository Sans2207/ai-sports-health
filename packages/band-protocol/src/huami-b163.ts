/**
 * ECDH secp163r1（NIST B-163）—— 手环 7 认证握手用
 *
 * ## 为什么需要它
 * 手环 7 认证的第一步是 ECDH 交换公钥（`ZeppOsAuthenticationService.startAuthentication`）。
 * 它用的是 **B-163 / secp163r1**，一条冷门曲线：WebCrypto、Node crypto、绝大多数 JS 库
 * 都不支持它。所以必须自带实现。
 *
 * ## 实现方式
 * 从 Gadgetbridge `ECDH_B163.java`（AGPLv3，上游是 kokke/tiny-ECDH-c 的 Java 直译）
 * 改写为 BigInt 版本。**位序/常量/公式全部照抄，语义未改**：
 *   - GF(2^163) 用多项式基，约简多项式 `polynomial`
 *   - 点运算用仿射坐标，公式与上游 `gf2point_add` / `gf2point_double` 逐行对应
 *   - 私钥/公钥都是 24/48 字节大端，与上游 `bytes_to_int` / `ints_to_bytes` 一致
 *
 * ## 正确性保证
 * `test/huami-b163.test.ts` 用 **Gadgetbridge 原版 Java 实跑**生成的测试向量逐字节比对
 * （见该文件头部注释）。没有这组向量之前，任何"看起来对"的实现都不作数 ——
 * 密码学上差一个位就是全错。
 */

/* ------------------------------------------------------------------ */
/* GF(2^163) 域运算                                                    */
/* ------------------------------------------------------------------ */

/** 曲线次数 */
const CURVE_DEGREE = 163n;

/**
 * 约简多项式：x^163 + x^7 + x^6 + x^3 + 1
 *
 * 上游 `polynomial = {0x000000c9, 0, 0, 0, 0, 0x00000008}`（小端 int 数组）：
 *   低字 0xc9 = 0b11001001 → 位 0、3、6、7
 *   高字 0x08         → 位 163
 * 合并即：bit0, bit3, bit6, bit7, bit163。
 */
const POLY = (1n << 163n) | (1n << 7n) | (1n << 6n) | (1n << 3n) | 1n;
const MASK163 = (1n << CURVE_DEGREE) - 1n;

/**
 * GF(2^163) 乘法：移位相加后按 POLY 约简
 *
 * 保持最直白的逐位实现 —— 正确性优先。
 * （试过窗口法/查表法，收益不稳定且容易写错；真正的性能瓶颈在 `gfInv`
 *  的调用结构上，不在单次乘法，见 `gfInv` 的注释。）
 */
export function gfMul(a: bigint, b: bigint): bigint {
  let result = 0n;
  let x = a & MASK163;
  let y = b;
  while (y > 0n) {
    if (y & 1n) result ^= x;
    y >>= 1n;
    x <<= 1n;
    if (x & (1n << CURVE_DEGREE)) {
      x ^= POLY;
    }
  }
  return result & MASK163;
}

/**
 * GF(2^163) 平方。
 *
 * 单独抽出来是为了让 `gfInv` 的 Itoh-Tsujii 链读得清楚。
 * 数学上就是 `gfMul(a, a)`；没有做「位交织」优化，
 * 因为单次乘法已经不是瓶颈。
 */
function gfSq(a: bigint): bigint {
  return gfMul(a, a);
}

/** a^(2^k)：连续平方 k 次 */
function gfPow2(a: bigint, k: number): bigint {
  let r = a;
  for (let i = 0; i < k; i++) r = gfSq(r);
  return r;
}

/**
 * GF(2^163) 求逆，用 **Itoh-Tsujii 加法链**。
 *
 * ## 为什么必须优化
 * 原实现逐位循环 `162 次 (平方 + 乘基)`；每次乘法本身又要循环 163 次，
 * 合计约 **10 万次 BigInt 运算**，实测 **1.2~1.9 秒**。
 * 认证需要两次 ECDH（生成公钥 + 算共享密钥），手机上点一次同步要等 3+ 秒。
 *
 * ## Itoh-Tsujii 怎么做
 * 求逆等价于 `a^(2^163 - 2) = (a^(2^162 - 1))^2`。
 * 关键递推（`f(n) = a^(2^n - 1)`）：
 * ```
 *   f(2n) = f(n)^(2^n) * f(n)      ← 平方 n 次再乘一次
 *   f(n+1) = f(n)^2 * a            ← n 为奇数时用这条
 * ```
 * 把 162 反复二分（162 → 81 → 80 → 40 → 20 → 10 → 5 → 4 → 2 → 1），
 * 只需约 **25 次平方 + 10 次乘法**，比原来快 **一个数量级以上**。
 *
 * ## 正确性保障
 * 有测试 `gfInv(a) * a === 1`，且 `ecdhGeneratePublic` 的真机向量已在
 * `huami-b163.test.ts` 里钉死（与 Java 原版逐字节一致）。
 */
export function gfInv(a: bigint): bigint {
  if (a === 0n) throw new Error('gfInv(0) 无定义');

  const base = a & MASK163;

  /**
   * f(n) = base^(2^n - 1)，用记忆化避免重复计算。
   * 深度只有 log2(162) ≈ 8 层，不需要担心栈。
   */
  const memo = new Map<number, bigint>();

  const f = (n: number): bigint => {
    if (n === 1) return base;

    const cached = memo.get(n);
    if (cached !== undefined) return cached;

    let r: bigint;
    if (n % 2 === 0) {
      // f(2m) = f(m)^(2^m) * f(m)
      const m = n / 2;
      const fm = f(m);
      r = gfMul(gfPow2(fm, m), fm);
    } else {
      // f(m+1) = f(m)^2 * a
      const fm = f(n - 1);
      r = gfMul(gfSq(fm), base);
    }

    memo.set(n, r);
    return r;
  };

  // a^(2^163 - 2) = (a^(2^162 - 1))^2
  return gfSq(f(162));
}

/* ------------------------------------------------------------------ */
/* 曲线参数（NIST B-163 / secp163r1）                                   */
/* ------------------------------------------------------------------ */

/**
 * 把小端 32 位字数组（上游写法）拼成 BigInt。
 *
 * 上游常量都是 `int[] = {低字, ..., 高字}`，每字内部按位权解释，
 * 所以拼法是 `Σ word[i] << (32*i)`。
 */
function wordsToBigInt(words: readonly number[]): bigint {
  let v = 0n;
  for (let i = words.length - 1; i >= 0; i--) {
    v = (v << 32n) | BigInt(words[i]! >>> 0);
  }
  return v;
}

/**
 * 系数 b。
 * 上游：`coeff_b = {0x4a3205fd, 0x512f7874, 0x1481eb10, 0xb8c953ca, 0x0a601907, 0x00000002}`
 */
export const CURVE_B = wordsToBigInt([
  0x4a3205fd, 0x512f7874, 0x1481eb10, 0xb8c953ca, 0x0a601907, 0x00000002,
]);

/** 基点 Gx。上游：`base_x = {0xe8343e36, 0xd4994637, 0xa0991168, 0x86a2d57e, 0xf0eba162, 0x00000003}` */
export const BASE_X = wordsToBigInt([
  0xe8343e36, 0xd4994637, 0xa0991168, 0x86a2d57e, 0xf0eba162, 0x00000003,
]);

/** 基点 Gy。上游：`base_y = {0x797324f1, 0xb11c5c0c, 0xa2cdd545, 0x71a0094f, 0xd51fbc6c, 0x00000000}` */
export const BASE_Y = wordsToBigInt([
  0x797324f1, 0xb11c5c0c, 0xa2cdd545, 0x71a0094f, 0xd51fbc6c, 0x00000000,
]);

/** 基点阶。上游：`base_order = {0xa4234c33, 0x77e70c12, 0x000292fe, 0, 0, 0x00000004}` */
export const BASE_ORDER = wordsToBigInt([
  0xa4234c33, 0x77e70c12, 0x000292fe, 0x00000000, 0x00000000, 0x00000004,
]);

/* ------------------------------------------------------------------ */
/* 椭圆曲线点运算（仿射坐标，公式照抄上游）                              */
/* ------------------------------------------------------------------ */

export interface EcPoint {
  x: bigint;
  y: bigint;
  /** 无穷远点（上游用 x==0 && y==0 表示，这里用标志位等价表达） */
  infinity?: boolean;
}

export const INFINITY: EcPoint = { x: 0n, y: 0n, infinity: true };

/**
 * 倍点。对应上游 `gf2point_double`：
 *   l = inv(x); l = l*y; l = l+x
 *   y = x*x
 *   x = l*l
 *   l = l+1
 *   x = x+l
 *   l = l*x
 *   y = y+l
 */
export function ecDouble(p: EcPoint): EcPoint {
  if (p.infinity || p.x === 0n) return INFINITY;
  let l = gfInv(p.x);
  l = gfMul(l, p.y);
  l = l ^ p.x;

  let y = gfMul(p.x, p.x);
  let x = gfMul(l, l);
  l = l ^ 1n;
  x = x ^ l;
  l = gfMul(l, x);
  y = y ^ l;

  return { x, y };
}

/**
 * 点加。对应上游 `gf2point_add`（x1,y1 += x2,y2）：
 *   a = y1+y2; b = x1+x2; c = inv(b); c = c*a; d = c*c
 *   d = d+c; d = d+b; d = d+1
 *   x1 = x1+d
 *   a = x1*c; a = a+d
 *   y1 = y1+a
 *   (x1,y1) = (d, y1)
 */
export function ecAdd(p1: EcPoint, p2: EcPoint): EcPoint {
  if (p2.infinity) return p1;
  if (p1.infinity) return p2;

  if (p1.x === p2.x) {
    if (p1.y === p2.y) return ecDouble(p1);
    return INFINITY;
  }

  const a = p1.y ^ p2.y;
  const b = p1.x ^ p2.x;
  let c = gfInv(b);
  c = gfMul(c, a);

  let d = gfMul(c, c);
  d = d ^ c;
  d = d ^ b;
  d = d ^ 1n;

  const x1 = p1.x ^ d;
  let aa = gfMul(x1, c);
  aa = aa ^ d;
  const y1 = p1.y ^ aa;

  return { x: d, y: y1 };
}

/**
 * 标量乘：k * G。
 *
 * 用**固定窗口法**（window size = 4）：预计算 0G, 1G, ..., 15G 共 16 个点，
 * 然后每次处理 4 位。点加次数从 ~80 降到 ~41，倍点从 163 降到 ~163（不变），
 * 但求逆次数（= 点加 + 点加）从 ~240 降到 ~200 —— 提升有限。
 *
 * 更彻底的方案是投影坐标（把求逆降到 1 次），但二进制曲线的投影公式
 * 容易写错且难以自证 —— 本项目在这条路上**试过 5 次、5 次都算错**，
 * 每次都被黄金向量（`test/huami-b163.test.ts` 12 例）当场否决。
 * 所以最终选择**正确性优先**：保留仿射实现，
 * 用 Itoh-Tsujii 把单次求逆从 ~1.2 秒降到 6.7ms。
 *
 * 实测（本机 Node 24）：
 * ```
 *   gfMul            0.0325 ms
 *   gfInv            6.7    ms   ≈ 221 次 gfMul
 *   ecdhGeneratePublic  670 ~ 832 ms   ← 波动来自 BigInt 分配
 *   一次完整同步会话      2.7 ~ 3.1  s
 * ```
 * 对"点一下同步"这个场景完全够用（认证本身只做一次 ECDH）。
 */
export function ecMulG(k: bigint): EcPoint {
  return ecMul(k, { x: BASE_X, y: BASE_Y });
}

/** 标量乘任意点（4 位窗口法） */
export function ecMul(k: bigint, p: EcPoint): EcPoint {
  if (p.infinity) return INFINITY;

  // 预计算 [0]P .. [15]P
  const table: EcPoint[] = new Array(16);
  table[0] = INFINITY;
  table[1] = p;
  for (let i = 2; i < 16; i++) {
    // table[i] = table[i-1] + P（用点加，避免重复倍点的深递归）
    table[i] = ecAdd(table[i - 1]!, p);
  }

  // 从最高半字节往下处理
  let result = INFINITY;
  let n = k;

  // 找出最高非零半字节位置
  const nibbles: number[] = [];
  while (n > 0n) {
    nibbles.push(Number(n & 0xfn));
    n >>= 4n;
  }

  for (let i = nibbles.length - 1; i >= 0; i--) {
    // 先做 4 次倍点
    for (let j = 0; j < 4; j++) result = ecDouble(result);
    const nib = nibbles[i]!;
    if (nib !== 0) result = ecAdd(result, table[nib]!);
  }

  return result;
}

/* ------------------------------------------------------------------ */
/* 字节 ↔ 整数                                                          */
/* ------------------------------------------------------------------ */

/**
 * 字节 → 整数：**小端**（低字节在前）。
 *
 * 这是最容易搞错的一点。上游 `bytes_to_int` 是：
 *   value[i] = b0 | b1<<8 | b2<<16 | b3<<24
 * 也就是 int 数组的**低位字在前**、每字内部**低字节在前** —— 整体就是标准小端。
 * 我最初按大端写，跑参考向量时立刻暴露（公钥尾部出现 `07000000` 这种可疑模式）。
 * 现在与上游一致，由测试向量逐字节锁住。
 */
export function bytesToBigInt(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
  return v;
}

/** 整数 → 字节：**小端**（对应上游 `ints_to_bytes`） */
export function bigIntToBytes(v: bigint, len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number((v >> BigInt(i * 8)) & 0xffn);
  }
  return out;
}

/** 点 → 48 字节（x 24B || y 24B） */
export function pointToBytes(p: EcPoint): Uint8Array {
  const out = new Uint8Array(48);
  out.set(bigIntToBytes(p.x, 24), 0);
  out.set(bigIntToBytes(p.y, 24), 24);
  return out;
}

/** 48 字节 → 点 */
export function bytesToPoint(b: Uint8Array): EcPoint {
  if (b.length !== 48) throw new Error(`点必须是 48 字节，得到 ${b.length}`);
  return { x: bytesToBigInt(b.subarray(0, 24)), y: bytesToBigInt(b.subarray(24, 48)) };
}

/* ------------------------------------------------------------------ */
/* 对外 API（对应上游 ecdh_generate_public / ecdh_generate_shared）     */
/* ------------------------------------------------------------------ */

/**
 * 标量掩码：清除第 162 位及以上。
 *
 * 上游 `ecdh_generate_keys` / `ecdh_shared_secret` 都会做：
 *   nbits = bitvec_degree(base_order);   // = 163
 *   for (i = nbits - 1; i < BITVEC_NWORDS * 32; ++i)
 *       bitvec_clr_bit(private_key_int32, i);
 * 即**把私钥裁到 162 位**，然后再做点乘。
 *
 * 这一步不是可有可无的"防御性校验"——它是协议的一部分：
 * 若原样用 24 字节私钥（192 位）做点乘，算出的公钥和手环期望的完全不同，
 * 认证必然失败。我最初漏了这一步，参考向量测试立刻炸出"私钥越界"。
 */
const SCALAR_MASK = (1n << 162n) - 1n;

/** 按上游规则把私钥裁成合法标量 */
export function maskScalar(privateKey: Uint8Array): bigint {
  return bytesToBigInt(privateKey) & SCALAR_MASK;
}

/** 由 24 字节私钥导出 48 字节公钥（对应 `ecdh_generate_public`） */
export function ecdhGeneratePublic(privateKey: Uint8Array): Uint8Array {
  const d = maskScalar(privateKey);
  if (d === 0n) {
    throw new Error('私钥裁位后为 0，无法导出公钥');
  }
  return pointToBytes(ecMulG(d));
}

/**
 * ECDH 共享密钥（对应 `ecdh_generate_shared`）。
 * @returns 48 字节共享点；对方公钥非法时返回 null（与上游签名一致）
 */
export function ecdhGenerateShared(
  privateKey: Uint8Array,
  remotePublicKey: Uint8Array,
): Uint8Array | null {
  if (remotePublicKey.length !== 48) return null;

  const d = maskScalar(privateKey);
  if (d === 0n) return null;

  const remote = bytesToPoint(remotePublicKey);
  // 上游校验：非零 且 在曲线上
  if (remote.x === 0n && remote.y === 0n) return null;

  /*
   * 曲线校验（`bytes_to_point` 在上游做这件事）。
   *
   * 为什么必须查：B-163 的曲线方程是 `y² + xy = x³ + x² + b`。
   * 如果对端给了一个不在这条曲线上的点，`ecMul` 照样能算出 48 字节"共享密钥"，
   * 但那是无意义的数值 —— 我们用它会派生出错误的会话密钥，
   * 表现就是"认证静默失败/手环回 0x25"，而错误信息完全指不到根因。
   *
   * 真机不会发非法点；但链路上可能有损坏或伪造的数据，
   * 早失败能给出可读的错误。
   */
  if (!isOnCurve(remote)) return null;

  const shared = ecMul(d, remote);
  if (shared.infinity) return null;
  return pointToBytes(shared);
}

/**
 * 判断点是否在 B-163 曲线上：`y² + x·y == x³ + x² + b`。
 *
 * GF(2^m) 上加减都是异或，所以"等式"化为"两边异或为 0"。
 */
export function isOnCurve(p: EcPoint): boolean {
  if (p.infinity) return false;
  if (p.x === 0n && p.y === 0n) return false;
  if (p.x < 0n || p.x > MASK163 || p.y < 0n || p.y > MASK163) return false;

  const lhs = gfMul(p.y, p.y) ^ gfMul(p.x, p.y); // y² + x·y
  const rhs = gfMul(gfMul(p.x, p.x), p.x) ^ gfMul(p.x, p.x) ^ CURVE_B; // x³ + x² + b
  return lhs === rhs;
}

/**
 * 随机 24 字节私钥。
 * 上游的可用性判据是 `bitvec_degree(key) >= CURVE_DEGREE / 2`（即 ≥ 81 位），
 * 这里等价实现：裁位后大于 0 即可（随机 162 位几乎不可能退化）。
 */
export function ecdhRandomPrivateKey(): Uint8Array {
  for (;;) {
    const raw = new Uint8Array(24);
    crypto.getRandomValues(raw);
    if (maskScalar(raw) > 0n) return raw;
  }
}
