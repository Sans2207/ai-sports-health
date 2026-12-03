/**
 * 标准 BLE 心率服务的协议常量与报文解码（**零依赖的纯逻辑层**）
 *
 * 拆出来只为了一个原因：`node --test` 会直接执行这个文件（见
 * `__tests__/hr-measurement.test.ts`），一旦它 import 了带 `@/` 别名或
 * `'use client'` 的模块就跑不起来。跟 `lib/offline/queue-core.ts` 是同一套分层。
 *
 * 口径来源：Bluetooth SIG「Heart Rate Profile」6.2.63 Heart Rate Measurement
 * （设备端实现见 services/device-bridge/src/transports/ble-hrs.ts 的同名函数）。
 */

/** Heart Rate Service（SIG 分配 0x180D）；插件要求写成 128 位小写形式 */
export const HR_SERVICE_UUID = '0000180d-0000-1000-8000-00805f9b34fb';
/** Heart Rate Measurement 特征（SIG 分配 0x2A37，属性含 Notify） */
export const HR_MEASUREMENT_UUID = '00002a37-0000-1000-8000-00805f9b34fb';

export interface HeartRateMeasurement {
  /** 心率（次/分）；uint8 或 uint16 由 flags 的 bit0 决定 */
  heartRate: number;
  /** 传感器接触状态：设备没声明支持接触检测时是 null（不猜） */
  sensorContact: boolean | null;
  /** 是否有 Energy Expended 字段（我们不入库，只是解出来证明偏移算对了） */
  hasEnergyExpended: boolean;
  /** RR 间隔个数；**按方案忽略**（入库口径是"每 5 秒一个心率点"），只用于日志 */
  rrIntervalCount: number;
}

/**
 * 解析 0x2A37 的一帧通知。
 *
 * ```
 * byte0  Flags
 *        bit0  心率字段宽度：0 = uint8，1 = uint16（小端）
 *        bit1  Sensor Contact Support（该设备是否报告接触状态）
 *        bit2  Sensor Contact Status（bit1=1 时才有意义）
 *        bit3  Energy Expended 字段存在（uint16 小端，单位千焦）
 *        bit4  RR 间隔列表存在（若干个 uint16 小端，单位 1/1024 秒）
 * byte1.. Value（心率）→ [Energy Expended] → [RR...]
 * ```
 *
 * 关键点：**uint16 心率时后面所有字段的偏移都要 +1**，只按 bit0 判断宽度、
 * 按 bit3 跳过 2 字节能量，剩下的才是 RR——RR 个数不是定长，只能按剩余字节数算。
 *
 * 返回 null 的情况：帧长不够 / 心率非有限数 / 生理上不合理（≤0 或 >250）。
 * 0x2A37 偶发脏帧，脏帧一律不进库，免得污染曲线与能量积分。
 */
export function parseHeartRateMeasurement(view: DataView): HeartRateMeasurement | null {
  if (view.byteLength < 2) return null;

  const flags = view.getUint8(0);
  const is16Bit = (flags & 0x01) !== 0;
  const supportsContact = (flags & 0x02) !== 0;
  const contactStatus = (flags & 0x04) !== 0;
  const hasEnergyExpended = (flags & 0x08) !== 0;
  const hasRrIntervals = (flags & 0x10) !== 0;

  const hrWidth = is16Bit ? 2 : 1;
  if (view.byteLength < 1 + hrWidth) return null;

  const heartRate = is16Bit ? view.getUint16(1, true) : view.getUint8(1);
  if (!Number.isFinite(heartRate) || heartRate <= 0 || heartRate > 250) return null;

  // 往后走：能量字段（若有）占 2 字节，RR 列表才是剩余部分
  let offset = 1 + hrWidth;
  if (hasEnergyExpended) {
    if (view.byteLength < offset + 2) return null;
    offset += 2;
  }

  let rrIntervalCount = 0;
  if (hasRrIntervals) {
    const remaining = view.byteLength - offset;
    rrIntervalCount = Math.max(0, Math.floor(remaining / 2));
    // RR 值本身不入库（1/1024 秒），这里刻意不解出数组：省得被误当成心率用
  }

  return {
    heartRate,
    sensorContact: supportsContact ? contactStatus : null,
    hasEnergyExpended,
    rrIntervalCount,
  };
}
