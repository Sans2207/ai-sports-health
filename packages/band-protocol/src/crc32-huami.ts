/**
 * 标准 CRC-32（ISO-HDLC / Java `java.util.zip.CRC32` 语义）
 *
 * 手环 7 的 chunked 帧用它校验载荷：`crc32(data || seqNr)` 取 4 字节小端。
 * 与 `packages/band-protocol/src/crc.ts` 里的 `crc16Arc` 不是一回事
 * （那个用于 L1 分帧），所以单独一个文件，避免混淆。
 *
 * 参数（必须与 Java 一致，否则手环拒收）：
 *   多项式 0xEDB88320（反射形式）
 *   初值   0xFFFFFFFF
 *   结果   与 0xFFFFFFFF 异或（反射输出）
 */

/** 查表：多项式 0xEDB88320 */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

/**
 * 计算 CRC-32。
 * @returns 无符号 32 位整数（与 Java 的 `(int) crc.getValue()` 位模式相同）
 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ TABLE[(crc ^ data[i]!) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
