/**
 * 路径 A —— 标准 BLE 心率广播（Generic Heart Rate Profile）。
 *
 * 小米手环11 官方支持「蓝牙心率广播」：对外就是 SIG 标准服务 0x180D /
 * 特征 0x2A37（notify），**不需要 authkey、不涉及私有协议**。
 * 依赖 @stoprocent/bluetooth（noble 维护分支）作为可选依赖：
 *   pnpm add @stoprocent/bluetooth --filter @ash/device-bridge
 * 未安装时连接会给出清晰提示，不影响其他模式。
 */
import type { BandTransport } from './types.ts';

export interface BleHrsOptions {
  /** 设备地址（Windows 上是 MAC）或按名称前缀匹配 */
  address?: string;
  namePrefix?: string;
}

/** 0x2A37 心率测量记录解析 */
export function parseHeartRateMeasurement(d: Uint8Array): { heartRate: number; rrIntervals: number[] } | null {
  if (d.length < 2) return null;
  const flags = d[0]!;
  const is16 = (flags & 0x01) !== 0;
  const heartRate = is16 ? (d[1]! | (d[2]! << 8)) : d[1]!;
  const rr: number[] = [];
  if ((flags & 0x10) !== 0) {
    // RR 间隔列表：uint16 LE，单位 1/1024 秒，从 value 之后开始
    let offset = is16 ? 3 : 2;
    if ((flags & 0x08) !== 0) offset += 2; // 跳过 energy expended
    for (; offset + 1 < d.length; offset += 2) {
      rr.push((d[offset]! | (d[offset + 1]! << 8)) / 1024);
    }
  }
  return { heartRate, rrIntervals: rr };
}

export async function createBleHrsTransport(opts: BleHrsOptions, onHr: (hr: number, rr: number[]) => void): Promise<BandTransport> {
  let noble: {
    on(ev: string, cb: (arg?: unknown) => void): void;
    off?(ev: string, cb: (arg?: unknown) => void): void;
    startScanning(uuids: string[] | null, allowDuplicates: boolean): void;
    stopScanning(): void;
  };
  try {
    // 懒加载：没装 BLE 依赖时只在 A 模式报错，不影响 mock / B。
    // 用变量说明符避开 tsc 对未安装模块的解析（依赖是可选的）。
    const spec = '@stoprocent/bluetooth';
    const mod = (await import(spec)) as { default?: unknown };
    noble = (mod.default ?? mod) as typeof noble;
  } catch {
    throw new Error('路径 A 需要先安装蓝牙依赖：pnpm add @stoprocent/bluetooth --filter @ash/device-bridge');
  }

  return {
    label: `ble-hrs(${opts.address ?? opts.namePrefix ?? '?'})`,
    kind: 'ble-hrs',
    async connect() {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('15 秒内没扫到手环（确认心率广播已在手环上开启）')), 15_000);
        const onState = (state: unknown) => {
          if (state === 'poweredOn') {
            noble.off?.('stateChange', onState);
            noble.startScanning(['180d'], false);
          }
        };
        noble.on('stateChange', onState);
        noble.on('discover', (peripheral?: unknown) => {
          const p = peripheral as {
            id: string;
            advertisement: { localName?: string };
            connect(cb: (e?: Error | null) => void): void;
          };
          const name = p.advertisement.localName ?? '';
          const hit =
            (opts.address && p.id.toLowerCase() === opts.address.toLowerCase()) ||
            (!opts.address && opts.namePrefix && name.startsWith(opts.namePrefix));
          if (!hit) return;
          clearTimeout(timer);
          noble.stopScanning();
          p.connect((err) => {
            if (err) {
              reject(err);
              return;
            }
            void subscribeHrs(p as never, onHr).then(resolve, reject);
          });
        });
        // 某些驱动没有 stateChange 事件（已经开机）
        onState('poweredOn');
      });
    },
    write() {
      /* HRS 是只读流，无需下行 */
    },
    onData() {
      /* 本协议不用 L1/L2 字节流；事件直接经 onHr 回调上报 */
    },
    onClose() {
      /* 断连由 server 侧轮询状态兜底 */
    },
    async close() {
      noble.stopScanning();
    },
  };
}

/** 发现 0x180D/0x2A37 并订阅 */
async function subscribeHrs(
  peripheral: {
    discoverSomeServicesAndCharacteristics(serviceUuids: string[], charUuids: string[], cb: (e: Error | null, s: unknown[], c: unknown[]) => void): void;
  },
  onHr: (hr: number, rr: number[]) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    peripheral.discoverSomeServicesAndCharacteristics(['180d'], ['2a37'], (err, _services, characteristics) => {
      if (err) {
        reject(err);
        return;
      }
      const ch = characteristics[0] as
        | { subscribe(cb: (e: Error | null) => void): void; on(ev: 'data', cb: (d: Buffer, isNotify: boolean) => void): void }
        | undefined;
      if (!ch) {
        reject(new Error('设备没有心率测量特征 0x2A37'));
        return;
      }
      ch.subscribe((subErr) => {
        if (subErr) {
          reject(subErr);
          return;
        }
        ch.on('data', (data) => {
          const parsed = parseHeartRateMeasurement(new Uint8Array(data));
          if (parsed) onHr(parsed.heartRate, parsed.rrIntervals);
        });
        resolve();
      });
    });
  });
}
