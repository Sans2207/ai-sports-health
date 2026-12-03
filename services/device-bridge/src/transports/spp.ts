/**
 * ⚠️ 对**小米手环11**这条路不成立（2026-10-17 实测结论）：Band 11 是 BLE-only，
 * 没有经典蓝牙，所以 SPP 不会映射出任何 COM 口——下面的描述只对"有 BR/EDR 的设备"有效。
 * 手环的实时数据请走手机中继（标准 BLE 心率广播 0x180D/0x2A37），
 * 见 docs/设备桥-手机中继方案.md §1–§4；这份实现保留作 PC 侧协议调试台与 M3 实验用。
 *
 * 路径 B 传输（真机，主力）：经典蓝牙 SPP —— Windows 把手环的 SPP Profile 映射成
 * 虚拟串口（先在系统蓝牙设置里与手环配对，设备管理器会多出"标准串行蓝牙
 * 连接(COMx)"，填**出方向**那个端口）。
 *
 * 桌面端优先走这条而不是 BLE：noble 在 Windows 上对适配器要求高、易扫不到，
 * 而 SPP 在配对后就是一根稳定的串口，串口参数被手环忽略（按 921600 打开即可）。
 * 会话层会在连上后先发一包小米 SPP 独有的 hello 才进认证（见 protocol/session.ts）。
 */
import type { BandTransport } from './types.ts';

export interface SppOptions {
  /** 例如 "COM7"（Windows）或 "/dev/rfcomm0"（Linux） */
  path: string;
  baudRate?: number;
}

export async function createSppTransport(opts: SppOptions): Promise<BandTransport> {
  let SerialPort: new (o: Record<string, unknown>) => {
    on(ev: string, cb: (arg?: unknown) => void): void;
    write(d: Uint8Array, cb?: (e?: Error | null) => void): void;
    close(cb?: () => void): void;
    isOpen: boolean;
  };
  try {
    const spec = 'serialport';
    const mod = (await import(spec)) as { SerialPort?: unknown; default?: { SerialPort?: unknown } };
    const Ctor = (mod.SerialPort ?? (mod.default as { SerialPort?: unknown } | undefined)?.SerialPort) as
      | typeof SerialPort
      | undefined;
    if (!Ctor) throw new Error('bad shape');
    SerialPort = Ctor;
  } catch {
    throw new Error('SPP 需要先安装依赖：pnpm add serialport --filter @ash/device-bridge');
  }

  let port: InstanceType<typeof SerialPort> | null = null;
  let dataCb: ((b: Uint8Array) => void) | null = null;
  let closeCb: ((r: string) => void) | null = null;

  return {
    label: `spp(${opts.path})`,
    kind: 'spp',
    async connect() {
      await new Promise<void>((resolve, reject) => {
        const p = new SerialPort({ path: opts.path, baudRate: opts.baudRate ?? 921600, autoOpen: false });
        port = p;
        p.on('open', () => {
          p.on('data', (d: unknown) => dataCb?.(new Uint8Array(d as Buffer)));
          p.on('close', () => closeCb?.('串口关闭'));
          p.on('error', (e: unknown) => closeCb?.(e instanceof Error ? e.message : String(e)));
          resolve();
        });
        p.on('error', (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
        (p as unknown as { open(cb: (e?: Error | null) => void): void }).open((err) => err && reject(err));
      });
    },
    write(bytes) {
      return new Promise<void>((resolve, reject) => {
        if (!port?.isOpen) {
          reject(new Error('串口未打开'));
          return;
        }
        port.write(bytes, (err) => (err ? reject(err) : resolve()));
      });
    },
    onData(cb) {
      dataCb = cb;
    },
    onClose(cb) {
      closeCb = cb;
    },
    async close() {
      await new Promise<void>((resolve) => (port?.isOpen ? port.close(() => resolve()) : resolve()));
    },
  };
}
