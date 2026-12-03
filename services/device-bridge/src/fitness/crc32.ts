/**
 * CRC32（标准反射算法，IEEE 802.3 / zlib 兼容）——**纯 JS，零 Node 依赖**。
 *
 * 为什么不用 `node:zlib`：`docs/设备桥-时序格式.md` §2 的 CRC 属于设备文件容器层，
 * 将来要随 `@ash/band-protocol` 搬进 Capacitor WebView 复用，不能依赖 Node 内置模块。
 *
 * 算法依据（docs §1 证据 22）：`CRCUtil#CRC32` 最后 `return ByteUtil.fromInt(~i)`，
 * `ByteUtil.fromInt` 按 `(byte)(n >>> (i*8))` 写出 → **小端 4 字节**；标准反射多项式
 * `0xEDB88320`、初值 `0xFFFFFFFF`、结果异或 `0xFFFFFFFF`。
 *
 * 未验证项：APK 里只看到 `~i` 的收尾，初值/反射细节由标准 CRC32 推断；
 * 拿到真机文件后应先用 `crc32(fileWithoutCrc) === 尾部 4B(LE)` 做一次回归（doc §9-1）。
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC32 的"魔数"自检值：`crc32(utf8("123456789")) === 0xCBF43926` */
export const CRC32_CHECK_VALUE = 0xcbf43926;

/**
 * 计算 `[start, end)` 范围的标准 CRC32（无符号 32 位）。
 *
 * @param bytes 输入字节
 * @param start 起始偏移（含）
 * @param end   结束偏移（不含），默认到末尾
 */
export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > bytes.length) {
    throw new RangeError(`crc32 范围非法: [${String(start)}, ${String(end)}) / length=${String(bytes.length)}`);
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    const byte = bytes[i] ?? 0;
    c = (CRC32_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
