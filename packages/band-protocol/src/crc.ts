/**
 * CRC-16/ARC（多项式 0x8005 反射 = 0xA001，初值 0）—— L1 帧校验用。
 *
 * 小米穿戴链路的帧校验就是这个标准 CRC16（check("123456789") = 0xBB3D，
 * 单测里用该已知向量钉住，防止将来改坏）。
 */
export function crc16Arc(data: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x0001) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}
