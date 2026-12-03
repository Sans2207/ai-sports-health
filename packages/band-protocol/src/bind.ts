/**
 * 本地绑定（Local Bind v2）—— **自己完成绑定、自己拿到 authkey**，
 * 不再依赖「小米运动健康日志里的 token」。
 *
 * ## 为什么这是路线 2 的钥匙（2026-10-18 真机结论）
 * 手环有一个死结：
 *   - **已绑定态**：有 authkey，但**不对外广播** → 扫不到、连不上；
 *   - **未绑定态**（屏幕二维码）：**会广播**、能连、能握手，但**authkey 失效**。
 * 小米运动健康之所以“扫个码就行”，是因为它**自己发起绑定**、在绑定流程里现场协商出
 * 一份新密钥 —— 而不是“先有 authkey 再去认证”。本文件实现的就是这一步。
 *
 * 绑定成功后设备会给出 64B 密钥材料，切分成：
 *   [0..16)  dec_key   [16..32) enc_key   [32..36) dec_nonce   [36..40) enc_nonce
 *   [40..56) authkey（16B，等价于小米运动健康日志里那个 32 位 hex token）
 *   [56..64) 保留
 * ⇒ 拿到 authkey 之后，就能走已有的 XiaomiPhoneSession 认证流程。
 *
 * ## 协议流程（5 步，全部走 L2 Pb 通道 / Account 消息）
 *   app  → device  BindStartV2 (id=17)  {check_dynamic_code:false, hash_user_id:MD5(userId), device_name}
 *   dev  → app     BindInfoV2  (id=17)  {verify_mode, oob_mode, serial, mac, model, did, device_random}
 *   app  → device  BindVerify  (id=18)  BindLocal.AppVerify {app_device_id, app_public_key}
 *   dev  → app     BindLocal.DeviceVerify  {device_public_key, device_random, device_sign}
 *   app  → device  BindConfirm (id=19)  BindLocal.AppConfirm {app_random, app_sign}
 *   dev  → app     LocalDeviceConfirm (id=20) {confirm_result}
 *   app  → device  BindResultV2 (id=25) {encrypt_result_info}   ← 用会话密钥加密的 ResultInfo
 *   dev  → app     ErrorCode 0 (id=25)  ← 成功
 *
 * 密钥协商：**ECDH P-256**（双方各出一对临时密钥）→ shared(32B)，
 *   然后用 **HKDF-SHA256(salt = app_random ‖ device_random, info = "miwear-bind")** 扩展 64B。
 *   设备签名验证：HMAC-SHA256(shared, device_random) === device_sign。
 *   App 签名：    HMAC-SHA256(shared, app_random)    → app_sign。
 *
 * ## 实现边界（重要，别越界）
 * - 只用 **WebCrypto 的 P-256 ECDH**（crypto.subtle，Node 16+/所有现代 WebView 都有），
 *   不需要引入任何椭圆曲线库；HKDF 用本包已有的 hmacSha256 手写（与 node:crypto 对拍过）。
 * - **不碰任何线上私钥**：临时密钥每轮现场生成，绑定完成即丢弃。
 * - 协议事实来源：AstroBox-NG（AGPL）与 Gadgetbridge 的公开逆向成果；
 *   本文件按互操作必需的事实**独立实现**，未搬运其代码。
 *
 * 零 Node 依赖：P-256 走 WebCrypto、SHA/HMAC/HKDF/AES-CCM 走本包纯 JS 实现。
 */
import { aes128CcmSeal } from './aes.ts';
import { hmacSha256, randomBytes } from './crypto.ts';
import { concatBytes } from './util.ts';
/* ------------------------------------------------------------------ */
/* 常量（线上格式，不可改）                                             */
/* ------------------------------------------------------------------ */

/** Account.AccountID 里与本流程相关的编号 */
export const BIND_ACCOUNT_ID = {
  /** 设备回 BindInfoV2（含 verify_mode/oob_mode/序列号等） */
  bindInfoV2: 17,
  /** app 发 BindVerify（BindLocal.AppVerify），设备回 LocalDeviceVerify */
  bindVerify: 18,
  /** app 发 BindConfirm（BindLocal.AppConfirm） */
  bindConfirm: 19,
  /** 设备回 LocalDeviceConfirm（confirm_result） */
  localDeviceConfirm: 20,
  /** 设备回 ErrorCode（0=成功） */
  errorCode: 25,
} as const;

export const BIND_VERIFY_MODE = { serverPsk: 1, appLocal: 2 } as const;
export const BIND_OOB_MODE = { noOob: 0, numericComparison: 1, dynamicCode: 2, buttonConfirm: 3 } as const;

/** HKDF 扩展用的 info 标签（线上事实） */
export const BIND_HKDF_INFO = 'miwear-bind';
/** BindResultV2 的 AES-CCM 固定 nonce（线上事实：LOCAL BIND 用协议常量，不是传输计数器） */
export const BIND_RESULT_NONCE = Uint8Array.from([0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b]);
/** BindResultV2 的 AES-CCM 固定 AAD（线上事实：ASCII "bind-data"） */
export const BIND_RESULT_AAD = Uint8Array.from([0x62, 0x69, 0x6e, 0x64, 0x2d, 0x64, 0x61, 0x74, 0x61]);

/* ------------------------------------------------------------------ */
/* 密钥材料切分                                                        */
/* ------------------------------------------------------------------ */

/** 绑定得到的 64B 密钥材料的切分结果 */
export interface BoundKeys {
  /** [0..16) 设备→app 解密密钥 */
  decKey: Uint8Array;
  /** [16..32) app→设备 加密密钥 */
  encKey: Uint8Array;
  /** [32..36) */
  decNonce: Uint8Array;
  /** [36..40) */
  encNonce: Uint8Array;
  /** [40..56) = 32 位 hex 的 authkey（与小米运动健康日志里的 token 同物） */
  authKey: string;
  /** 原始 64B（调试/取证用，不要落盘到日志） */
  raw: Uint8Array;
}

/** 把 HKDF 扩展出的 64B 切成各段（切分口径是线上事实，见文件头） */
export function splitBoundKeys(okm64: Uint8Array): BoundKeys {
  if (okm64.length !== 64) throw new Error('绑定密钥材料应为 64 字节，实际 ' + okm64.length);
  const slice = (a: number, b: number): Uint8Array => okm64.slice(a, b);
  return {
    decKey: slice(0, 16),
    encKey: slice(16, 32),
    decNonce: slice(32, 36),
    encNonce: slice(36, 40),
    authKey: toHex(slice(40, 56)),
    raw: okm64,
  };
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}
/* ------------------------------------------------------------------ */
/* HKDF-SHA256 / MD5（WebView 里没有 node:crypto，必须自带）            */
/* ------------------------------------------------------------------ */

/**
 * HKDF-SHA256 扩展（RFC 5869）：expand(prk, info, length)。
 * 与 node:crypto.hkdfSync('sha256', ikm, salt, info, 64) 逐字节对拍过（单测钉住）。
 */
export function hkdfSha256Expand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let prev: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (let counter = 1; offset < length; counter++) {
    if (counter > 255) throw new Error('HKDF 输出过长（RFC 5869 上限 255 个块）');
    prev = hmacSha256(prk, prev, info, Uint8Array.of(counter));
    const take = Math.min(prev.length, length - offset);
    out.set(prev.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

/** HKDF-Extract：prk = HMAC-SHA256(salt, ikm) */
export function hkdfSha256Extract(salt: Uint8Array, ikm: Uint8Array): Uint8Array {
  return hmacSha256(salt, ikm);
}

/** MD5（RFC 1321）—— BindStartV2.hash_user_id 要求 MD5(user_id) */
export function md5(message: Uint8Array): Uint8Array {
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const bitLen = BigInt(message.length) * 8n;
  for (let i = 0; i < 8; i++) padded[paddedLength - 8 + i] = Number((bitLen >> BigInt(8 * i)) & 0xffn);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < paddedLength; offset += 64) {
    const M = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      const base = offset + i * 4;
      M[i] = (padded[base]! | (padded[base + 1]! << 8) | (padded[base + 2]! << 16) | (padded[base + 3]! << 24)) >>> 0;
    }
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + K[i]! + M[g]!) >>> 0;
      A = D;
      D = C;
      C = B;
      const shift = S[i]!;
      B = (B + (((F << shift) | (F >>> (32 - shift))) >>> 0)) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const words = [a0, b0, c0, d0];
  for (let i = 0; i < 4; i++) {
    const w = words[i]!;
    out[i * 4] = w & 0xff;
    out[i * 4 + 1] = (w >>> 8) & 0xff;
    out[i * 4 + 2] = (w >>> 16) & 0xff;
    out[i * 4 + 3] = (w >>> 24) & 0xff;
  }
  return out;
}
/* ------------------------------------------------------------------ */
/* ECDH P-256（WebCrypto）                                              */
/* ------------------------------------------------------------------ */

/** 一轮绑定的临时密钥对 */
export interface BindingKeyPair {
  privateKey: CryptoKey;
  /** 未压缩公钥：65B = 0x04 ‖ X(32) ‖ Y(32) */
  publicKeyRaw: Uint8Array;
}

/** 生成临时 ECDH P-256 密钥对 */
export async function generateBindingKeyPair(): Promise<BindingKeyPair> {
  const subtle = getSubtle();
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKeyRaw: raw };
}

/** ECDH：用我方私钥 + 对方公钥算出 32B shared secret */
export async function ecdhSharedSecret(myPrivateKey: CryptoKey, peerPublicKeyRaw: Uint8Array): Promise<Uint8Array> {
  const subtle = getSubtle();
  if (peerPublicKeyRaw.length !== 65 || peerPublicKeyRaw[0] !== 0x04) {
    throw new Error('对端 P-256 公钥格式不对：期望 65 字节未压缩点（0x04 开头），实际 ' + peerPublicKeyRaw.length + ' 字节');
  }
  // 复制成独立的 ArrayBuffer 视图：TS 的 BufferSource 不接受 buffer 类型为 SharedArrayBuffer 的视图
  const raw = new Uint8Array(peerPublicKeyRaw.length);
  raw.set(peerPublicKeyRaw);
  const peerKey = await subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await subtle.deriveBits({ name: 'ECDH', public: peerKey }, myPrivateKey, 256);
  return new Uint8Array(bits);
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前环境没有 WebCrypto（crypto.subtle）：绑定流程需要 P-256 ECDH，需要 HTTPS/安全上下文或原生壳');
  }
  return subtle;
}
/* ------------------------------------------------------------------ */
/* 绑定协议状态机（纯逻辑，不碰 BLE）                                    */
/* ------------------------------------------------------------------ */

/** 绑定失败原因（人话，直接给界面/报告用） */
export class BindingError extends Error {
  readonly stage: string;
  constructor(stage: string, message: string) {
    super(message);
    this.name = 'BindingError';
    this.stage = stage;
  }
}

export interface BindingConfig {
  /** 用户标识（会 MD5 后发给设备，不上传）：默认 ash-<随机>，存本机 */
  userId: string;
  /**
   * app 设备标识。
   *
   * ⚠️ **不是随便一个字符串**：小米运动健康里它是
   *   `MD5(phoneId + MAC(大写) + userId)`（见 LocalBindTool.generateAppDeviceIdWithPhoneId）。
   * 设备侧会用它认"哪个 App 在绑定"，乱填会被拒。用 {@link deriveAppDeviceId} 生成。
   */
  appDeviceId: string;
  /** 发给设备的 App 名（进 CompanionDevice.device_name） */
  deviceName?: string;
  /**
   * 带外确认码（OOB）。小米运动健康的 `deviceInfo.getOob()`，**非空时会拼进设备签名校验**：
   *   期望签名 = HMAC(shared, device_random ‖ oobBytes)
   * 我们拿不到这个值，所以只能按空处理（= 不拼）。设备若要求 OOB 会走
   * oob_mode=2/1 的分支，届时会在 handleBindInfoV2 明确报错。
   */
  oob?: string;
}

export const BINDING_DEFAULTS = {
  deviceName: 'Ash-Health-Phone',
} as const;

/**
 * 生成 `app_device_id` —— **必须按小米运动健康的算法**，不能随便填。
 *
 * 来源（真机逆向，`LocalBindTool.generateAppDeviceIdWithPhoneId`）：
 *   `MD5(phoneId + MAC.toUpperCase() + userId)`
 * 其中 phoneId 是不重复的手机标识（ANDROID_ID / 随机串均可），userId 与
 * `BindStartV2.hash_user_id` 用的**同一份** userId。
 *
 * 为什么不能乱填：设备把它当作"这个 App 的身份"参与绑定状态，乱填会被拒或
 * 让后续重连对不上。
 */
export function deriveAppDeviceId(phoneId: string, mac: string, userId: string): string {
  const macUpper = mac.toUpperCase();
  return toHex(md5(utf8Bytes(phoneId + macUpper + userId)));
}

/** 绑定进度（0=未开始 … 5=完成），用于界面与报告 */
export type BindingStep = 0 | 1 | 2 | 3 | 4 | 5;

export const BINDING_STEP_LABELS: Record<BindingStep, string> = {
  0: '未开始',
  1: '已发绑定请求（BindStartV2）',
  2: '已收到设备信息（BindInfoV2），已回 AppVerify',
  3: '已校验设备签名，已回 AppConfirm',
  4: '设备已确认，等待绑定结果',
  5: '绑定完成（已拿到 authkey）',
};

/** 设备在 BindInfoV2 里告知的信息 */
export interface BindingDeviceInfo {
  serialNumber: string;
  mac: string;
  model: string;
  did: string;
  deviceRandom: Uint8Array;
  verifyMode: number;
  oobMode: number;
}

/** 一轮绑定的上下文（持有临时密钥，完成后丢弃） */
export interface BindingExchange {
  config: BindingConfig;
  keyPair: BindingKeyPair;
  appRandom: Uint8Array;
  step: BindingStep;
  deviceInfo: BindingDeviceInfo | null;
  sharedSecret: Uint8Array | null;
  keys: BoundKeys | null;
}

/**
 * 开始一轮绑定：生成临时密钥与 app_random，产出 BindStartV2 需要的字段。
 */
export async function startBinding(config: BindingConfig): Promise<{
  exchange: BindingExchange;
  bindStart: { checkDynamicCode: boolean; hashUserId: Uint8Array; deviceName: string };
}> {
  if (!config.userId || config.userId.length > 64) {
    throw new BindingError('config', 'userId 必须是 1..64 字节');
  }
  if (!config.appDeviceId || config.appDeviceId.length > 64) {
    throw new BindingError('config', 'appDeviceId 必须是 1..64 字节');
  }
  const keyPair = await generateBindingKeyPair();
  const appRandom = randomBytes(16);
  return {
    exchange: {
      config,
      keyPair,
      appRandom,
      step: 0,
      deviceInfo: null,
      sharedSecret: null,
      keys: null,
    },
    bindStart: {
      // 小米运动健康发的是 deviceInfo.getCheckDynamicCode()。真机手环 11 的实测结果是：
      // 发 false 时设备直接回 verify_mode=1（SERVER_PSK，本地绑定做不了）→ 必须发 true。
      checkDynamicCode: true,
      hashUserId: md5(encodeUtf8(config.userId)),
      deviceName: config.deviceName ?? BINDING_DEFAULTS.deviceName,
    },
  };
}

/**
 * 处理 BindInfoV2：校验设备是否支持本地绑定，产出 AppVerify（app_device_id + 公钥）。
 *
 * 两种不支持的情况必须**明确报错**而不是继续：
 *  - verify_mode = SERVER_PSK(1)：设备要求走小米服务器 PSK 绑定，本地绑定做不了；
 *  - oob_mode 不是 NO_OOB / BUTTON_CONFIRM：需要用户输入动态码或数字比对，我们没实现。
 */
export function handleBindInfoV2(
  exchange: BindingExchange,
  info: BindingDeviceInfo,
): { appDeviceId: string; appPublicKey: Uint8Array } {
  if (info.verifyMode !== BIND_VERIFY_MODE.appLocal) {
    throw new BindingError(
      'bind-info',
      '手环要求「服务器 PSK 绑定」（verify_mode=' + info.verifyMode + '），本地绑定做不了：' +
        '请改用在小米运动健康里绑定后导出 authkey 的路线',
    );
  }
  if (info.oobMode !== BIND_OOB_MODE.noOob && info.oobMode !== BIND_OOB_MODE.buttonConfirm) {
    throw new BindingError('bind-info', '手环要求带外确认（oob_mode=' + info.oobMode + '：动态码/数字比对），当前未实现');
  }
  if (info.deviceRandom.length !== 16) {
    throw new BindingError('bind-info', '设备随机数应为 16 字节，实际 ' + info.deviceRandom.length);
  }
  exchange.deviceInfo = info;
  exchange.step = 2;
  return { appDeviceId: exchange.config.appDeviceId, appPublicKey: exchange.keyPair.publicKeyRaw };
}
/**
 * 处理 LocalDeviceVerify：ECDH → 校验设备签名 → 派生 64B 密钥 → 产出 AppConfirm。
 *
 * 签名公式（线上事实）：HMAC-SHA256(sharedSecret, device_random) 应等于 device_sign。
 * 校验失败说明对端不是我们以为的那台设备（或实现有错），**必须中断**，不能先继续。
 */
export async function handleLocalDeviceVerify(
  exchange: BindingExchange,
  verify: { devicePublicKey: Uint8Array; deviceRandom: Uint8Array; deviceSign: Uint8Array },
): Promise<{ appRandom: Uint8Array; appSign: Uint8Array }> {
  if (!exchange.deviceInfo) throw new BindingError('verify', '状态机错：还没收到 BindInfoV2 就来 DeviceVerify 了');
  if (verify.deviceRandom.length !== 16) {
    throw new BindingError('verify', '设备随机数应为 16 字节，实际 ' + verify.deviceRandom.length);
  }
  if (verify.deviceSign.length !== 32) {
    throw new BindingError('verify', '设备签名应为 32 字节，实际 ' + verify.deviceSign.length);
  }

  const shared = await ecdhSharedSecret(exchange.keyPair.privateKey, verify.devicePublicKey);
  exchange.sharedSecret = shared;

  // 1) 校验设备签名：HMAC(shared, device_random [‖ oob]) === device_sign
  //    真机逆向依据（LocalWearBinderV2.q）：
  //      oob 为空：sign = HMAC(shared, device_random)
  //      oob 非空：sign = HMAC(shared, device_random ‖ oobBytes)
  //    我们通常没有 oob（拿不到 getOob()），所以走第一条；若设备要求 OOB，
  //    handleBindInfoV2 已经按 oob_mode 明确拒绝了。
  const oobText = exchange.config.oob ?? '';
  const signInput = oobText.length > 0 ? concatBytes(verify.deviceRandom, asciiBytes(oobText)) : verify.deviceRandom;
  const expected = hmacSha256(shared, signInput);
  if (!constantTimeEqual(expected, verify.deviceSign)) {
    throw new BindingError(
      'verify',
      '设备签名校验失败（HMAC 不匹配）：对端可能不是目标手环，或协议实现有偏差。已中断绑定，未写入任何密钥',
    );
  }

  // 2) 派生 64B：salt = app_random ‖ device_random，info = "miwear-bind"
  const salt = concatBytes(exchange.appRandom, verify.deviceRandom);
  const prk = hkdfSha256Extract(salt, shared);
  const okm = hkdfSha256Expand(prk, asciiBytes(BIND_HKDF_INFO), 64);
  exchange.keys = splitBoundKeys(okm);
  exchange.step = 3;

  // 3) App 签名：HMAC(shared, app_random)
  const appSign = hmacSha256(shared, exchange.appRandom);
  return { appRandom: exchange.appRandom, appSign };
}

/**
 * 处理 LocalDeviceConfirm：设备确认绑定，产出 BindResultV2 的加密 payload。
 *
 * ResultInfo 用 **encKey + 固定 nonce + AAD "bind-data"** 做 AES-128-CCM 加密
 * （注意：这里用的是协议常量 nonce，不是传输层计数器）。
 */
export function handleLocalDeviceConfirm(
  exchange: BindingExchange,
  confirm: { confirmResult: boolean },
  encodeResultInfo: (info: { userId: string; deviceName: string }) => Uint8Array,
): { encryptResultInfo: Uint8Array } {
  if (!confirm.confirmResult) {
    throw new BindingError('confirm', '设备拒绝了绑定请求（confirm_result=false）：手环上可能点了取消');
  }
  const keys = exchange.keys;
  if (!keys) throw new BindingError('confirm', '状态机错：还没派生密钥就来 DeviceConfirm 了');
  exchange.step = 4;

  const plain = encodeResultInfo({
    userId: exchange.config.userId,
    deviceName: exchange.config.deviceName ?? BINDING_DEFAULTS.deviceName,
  });
  return { encryptResultInfo: aes128CcmSeal(keys.encKey, BIND_RESULT_NONCE, plain, 4, BIND_RESULT_AAD) };
}

/**
 * 处理成功回执（ErrorCode 0）：把 exchange 收尾成可持久化的绑定结果。
 */
export function finishBinding(exchange: BindingExchange): {
  authKey: string;
  decKey: Uint8Array;
  encKey: Uint8Array;
  decNonce: Uint8Array;
  encNonce: Uint8Array;
  device: BindingDeviceInfo;
} {
  const keys = exchange.keys;
  const device = exchange.deviceInfo;
  if (!keys) throw new BindingError('finish', '状态机错：没有派生出的密钥');
  if (!device) throw new BindingError('finish', '状态机错：没有设备信息');
  exchange.step = 5;
  return {
    authKey: keys.authKey,
    decKey: keys.decKey,
    encKey: keys.encKey,
    decNonce: keys.decNonce,
    encNonce: keys.encNonce,
    device,
  };
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** UTF-8 编码（模块内别名，便于 deriveAppDeviceId 这类"算法即文档"的地方读起来直白） */
function utf8Bytes(text: string): Uint8Array {
  return encodeUtf8(text);
}

/** UTF-8 编码（Node/WebView 都有 TextEncoder） */
function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

/** 仅 ASCII → 字节 */
function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

/** 常量时间比较（避免按首个不同字节泄露位置） */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** 本机生成的默认 userId（第一次绑定时用，之后固定不变） */
export function createDefaultUserId(): string {
  return 'ash-' + toHex(randomBytes(8));
}
