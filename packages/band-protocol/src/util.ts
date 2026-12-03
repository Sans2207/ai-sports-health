/**
 * 字节工具：hex 编解码 / 拼接 / 常量时间比较 / ASCII 编码。
 *
 * 零 Node 依赖：只操作 `Uint8Array`，不用 Node 专有的二进制缓冲类型，
 * 也不碰任何 Node 内置模块。
 * 这条约束是产品要求（见 README「为什么必须零 Node 依赖」）：同一份协议栈将来
 * 要跑在 Capacitor WebView 里，那里没有 Node 运行时，也没有那些内置模块。
 */

const HEX_DIGITS = '0123456789abcdef';

/** 字节 → 小写 hex（与 Node 内置的十六进制输出一致） */
export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    out += HEX_DIGITS[byte >>> 4]! + HEX_DIGITS[byte & 0x0f]!;
  }
  return out;
}

/** 小写 hex → 字节（严格：长度必须偶、字符必须在 0-9a-fA-F 内） */
export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('hex 字符串长度必须是偶数');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = hexNibble(hex.charCodeAt(i * 2));
    const lo = hexNibble(hex.charCodeAt(i * 2 + 1));
    out[i] = (hi << 4) | lo;
  }
  return out;
}

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30; // 0-9
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10; // a-f
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10; // A-F
  throw new Error('非法十六进制字符');
}

/** 顺序拼接若干字节数组（等价于 Node 内置的 concat，但不依赖它） */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * 常量时间比较（替代 Node 内置的 timingSafeEqual）。
 * 长度不同直接返回 false（长度本身不是秘密）；长度相同时逐字节异或累积，
 * 不做提前返回，避免按首个不同字节泄露位置。
 */
export function equalBytesConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** 仅 ASCII 文本 → 字节（协议常量如 "miwear-auth" 用；不做 UTF-8 展开） */
export function asciiToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}
