/**
 * 路径 B 传输（真机）：BLE GATT 字节通道 —— 部分小米设备把同一套 L1/L2
 * 协议放在 GATT 的一对 rx/tx 特征上（写特征下行、通知特征上行）。
 * 手环 11 的私有服务/特征 UUID 由 `xiaomi-gatt.ts` 按家族优先级挑（fee0 优先、
 * fe95 兜底），也可用 /connect 的 serviceUuid/writeCharUuid/notifyCharUuid 覆盖。
 *
 * ===== 依赖实测（2026-10-17，Windows 11 家庭中文版 build 22000 / Node v24.15.0）=====
 * - 交接文档 §4.2 写的 `@stoprocent/bluetooth` 在 npm 上**不存在**（registry 404）。
 *   真实包名是 `@stoprocent/noble`（本仓库装的是 2.8.0）。这里按真名动态 import。
 * - 实测 1：`import('@stoprocent/noble')` 成功，导出为 noble 风格对象
 *   （`on` / `startScanning` / `stopScanning` 都是 function）。
 * - 实测 2：`stateChange` → `poweredOn`，`startScanning([], false, cb)` 回调无错、
 *   收到 `scanStart`，12 秒内持续收到 `discover`（40+ 台设备，id 为去冒号 MAC）。
 *   ⇒ **Windows 上 noble 2.8.0 不是"装了但用不了"，是真能扫描**。
 * - 实测 3（时序坑）：import 后 `noble.state` 初始是 `unknown`（约 100ms 后才
 *   `stateChange` 到 `poweredOn`）。此时直接 `startScanning` 会得到
 *   "Could not start scanning, state is unknown (not poweredOn)"，扫描根本没开始，
 *   只能干等到超时。所以 connect() 里必须先等 `state === 'poweredOn'` 再 startScanning。
 * - 后端路径：Windows 10 1903+（build >= 15063）自动走包内 WinRT 原生绑定
 *   （`prebuilds/win32-x64/node.napi.node`，NAPI 预编译，无需 Visual Studio）。
 *   optionalDependency `@stoprocent/bluetooth-hci-socket` 的原生编译在没装 VS 的
 *   Windows 上会失败，但那条是 HCI 后端、WinRT 路径不用它，不影响扫描。
 * - API 差异（重要）：该 fork 的 `peripheral.discoverServices(uuids, cb)` /
 *   `service.discoverCharacteristics(uuids, cb)` **必须传 uuids 数组**；老 noble 的
 *   `discoverServices(cb)` 写法在这里会把回调当成 uuids，永远等不到回调。本文件已适配。
 * - WinRT 的 `peripheral.id` 是去冒号的 MAC，`peripheral.address` 带冒号；匹配前归一化。
 * - 扫描不按 serviceUuid 过滤：手环的私有服务通常不在广播里，按 MAC 匹配更可靠。
 * - 前置条件（不是代码能解决的）：手环在附近、亮屏、未被小米运动健康占用；系统蓝牙已打开。
 *   若以上都满足仍连不上，才考虑 WSL/Linux（BlueZ/HCI）后端。
 */
import type { BandTransport } from './types.ts';
import { pickXiaomiGatt } from './xiaomi-gatt.ts';

export interface XiaomiBleOptions {
  address: string;
  /** 16bit 或 128bit UUID（小写十六进制，不带连字符也可） */
  serviceUuid?: string;
  writeCharUuid?: string;
  notifyCharUuid?: string;
  /** 单包最大写入长度（MTU 协商后一般 180~500） */
  chunkSize?: number;
}

/** 真名依赖：交接文档里的 @stoprocent/bluetooth 是笔误，npm 上 404 */
const NOBLE_PACKAGE = '@stoprocent/noble';

const normalizeMac = (s: string): string => s.toLowerCase().replace(/[^0-9a-f]/g, '');
const uuidEq = (a: string, b: string): boolean => a.toLowerCase().replace(/-/g, '') === b.toLowerCase().replace(/-/g, '');

interface NoblePeripheralLike {
  id: string;
  address?: string;
  advertisement?: { localName?: string };
  rssi?: number;
  connect(cb: (e: Error | null) => void): void;
  disconnect(cb?: () => void): void;
  discoverServices(uuids: string[], cb: (e: Error | null, services: unknown[]) => void): void;
}

interface NobleServiceLike {
  uuid: string;
  discoverCharacteristics(uuids: string[], cb: (e: Error | null, chars: unknown[]) => void): void;
}

interface NobleCharacteristicLike {
  uuid: string;
  properties?: string[];
  write(data: Uint8Array, withoutResponse: boolean, cb: (e: Error | null) => void): void;
  subscribe(cb: (e: Error | null) => void): void;
  on(ev: 'data', cb: (d: Buffer) => void): void;
}

interface NobleInstanceLike {
  state?: string;
  on(ev: string, cb: (arg?: unknown) => void): void;
  startScanning(uuids: string[], allowDuplicates: boolean, cb?: (e: Error | null) => void): void;
  stopScanning(): void;
}

export async function createXiaomiBleTransport(opts: XiaomiBleOptions, log: (line: string) => void): Promise<BandTransport> {
  let noble: NobleInstanceLike;
  try {
    const mod = (await import(NOBLE_PACKAGE)) as { default?: unknown };
    noble = (mod.default ?? mod) as NobleInstanceLike;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(
      `BLE 依赖 @stoprocent/noble 不可用（动态 import 失败：${reason}）。\n` +
        '请先安装：corepack pnpm --filter @ash/device-bridge add @stoprocent/noble\n' +
        'Windows 10 1903+/Windows 11 自带 WinRT 预编译绑定（本仓库实测可扫描），若 import 仍失败：' +
        '确认系统蓝牙已打开、Node 为 x64（node -p process.arch）、未被安全软件拦截。\n' +
        '仍不可用就只能换后端：WSL/Linux 的 BlueZ/HCI（需要可用适配器），不要声称当前环境可用。',
    );
  }
  log(`BLE 后端：${NOBLE_PACKAGE}（${process.platform}/${process.arch}，初始 state=${noble.state ?? 'unknown'}）`);

  let dataCb: ((b: Uint8Array) => void) | null = null;
  let closeCb: ((r: string) => void) | null = null;
  let writeFn: ((bytes: Uint8Array) => Promise<void>) | null = null;
  let connected: NoblePeripheralLike | null = null;

  return {
    label: `xiaomi-ble(${opts.address})`,
    kind: 'xiaomi-ble',
    async connect() {
      const target = normalizeMac(opts.address);
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          noble.stopScanning();
          reject(
            new Error(
              `15 秒内没扫到/连上设备（noble state=${noble.state ?? 'unknown'}；确认手环在附近且亮屏、` +
                '未被小米运动健康占用、系统蓝牙已打开；扫描日志里能看到全部发现的设备 MAC）',
            ),
          );
        }, 15_000);

        noble.on('discover', (arg?: unknown) => {
          if (settled) return;
          const p = arg as NoblePeripheralLike;
          const isTarget = normalizeMac(p.id) === target || (p.address ? normalizeMac(p.address) === target : false);
          if (!isTarget) {
            // 打日志方便第一次真机侦察时挑 MAC（address 与 id 在 WinRT 下格式不同）
            log(
              `BLE 发现 ${p.id}${p.address && normalizeMac(p.address) !== normalizeMac(p.id) ? `(${p.address})` : ''} ` +
                `${p.advertisement?.localName ?? '(无名字)'} rssi=${p.rssi ?? '?'}`,
            );
            return;
          }
          settled = true;
          clearTimeout(timer);
          noble.stopScanning();
          try {
            p.connect(async (err) => {
              if (err) {
                reject(err);
                return;
              }
              connected = p;
              try {
                await bindGatt(p, opts, log, (bytes) => dataCb?.(bytes), (w) => (writeFn = w));
                resolve();
              } catch (e) {
                reject(e instanceof Error ? e : new Error(String(e)));
              }
            });
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        });

        // noble 刚 import 时 state 还是 'unknown'（实测约 100ms 后才 powerOn），
        // 必须先等适配器就绪再 startScanning，否则回调直接报
        // "Could not start scanning, state is unknown (not poweredOn)"。
        let scanning = false;
        const beginScan = (): void => {
          if (settled || scanning) return;
          scanning = true;
          noble.startScanning([], false, (err) => {
            if (err) {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              noble.stopScanning();
              reject(
                new Error(
                  `开始 BLE 扫描失败（noble state=${noble.state ?? 'unknown'}）：${err.message}；确认系统蓝牙已打开且适配器可用`,
                ),
              );
              return;
            }
            log(`BLE 开始扫描（目标 MAC ${opts.address}，noble state=${noble.state ?? 'poweredOn'}）`);
          });
        };
        if (noble.state === 'poweredOn') {
          beginScan();
        } else {
          log(`BLE 适配器未就绪（state=${noble.state ?? 'unknown'}），等待 poweredOn…`);
          noble.on('stateChange', (arg?: unknown) => {
            if ((arg as string) === 'poweredOn') beginScan();
          });
          // 补一次检查，避免"检查后被立刻 powerOn、监听还没挂上"的竞态
          if (noble.state === 'poweredOn') beginScan();
        }
      });
    },
    async write(bytes) {
      if (!writeFn) throw new Error('尚未绑定写特征');
      const chunk = opts.chunkSize ?? 180;
      for (let i = 0; i < bytes.length; i += chunk) {
        await writeFn(bytes.slice(i, i + chunk));
      }
    },
    onData(cb) {
      dataCb = cb;
    },
    onClose(cb) {
      closeCb = cb;
    },
    async close() {
      noble.stopScanning();
      try {
        connected?.disconnect();
      } catch {
        /* 已断开时忽略 */
      }
      closeCb?.('主动断开');
    },
  };
}

/** 按该 fork 的签名发现全部服务/特征，交给纯函数挑；挑不中会抛出人话错误（含 fee0/fe95 线索） */
async function bindGatt(
  p: NoblePeripheralLike,
  opts: XiaomiBleOptions,
  log: (line: string) => void,
  onData: (b: Uint8Array) => void,
  setWriter: (w: (bytes: Uint8Array) => Promise<void>) => void,
): Promise<void> {
  const services = await new Promise<unknown[]>((resolve, reject) =>
    p.discoverServices([], (e, list) => (e ? reject(e) : resolve(list))),
  );

  // 收集 (serviceUuid, charUuid, properties)；日志保留全部候选，便于显式覆盖
  const candidates: Array<{ service: string; uuid: string; writable: boolean; notifiable: boolean }> = [];
  for (const s of services) {
    const svc = s as NobleServiceLike;
    const chars = await new Promise<unknown[]>((resolve, reject) =>
      svc.discoverCharacteristics([], (e, list) => (e ? reject(e) : resolve(list))),
    );
    for (const c of chars) {
      const ch = c as NobleCharacteristicLike;
      const props = ch.properties ?? [];
      candidates.push({
        service: svc.uuid,
        uuid: ch.uuid,
        writable: props.some((pp) => pp.includes('write')),
        notifiable: props.some((pp) => pp.includes('notify')),
      });
    }
  }
  log(`BLE 服务/特征：${candidates.map((c) => `${c.service}/${c.uuid}[${c.writable ? 'W' : ''}${c.notifiable ? 'N' : ''}]`).join(' ')}`);

  // 多家族发现（fee0 优先 / fe95 兜底），显式参数最高优先；挑不中会抛出人话错误
  const picked = pickXiaomiGatt(candidates, opts);
  log(`GATT 命中：family=${picked.family} service=${picked.service} write=${picked.write} notify=${picked.notify}`);

  let writerSet = false;
  let notifyBound = false;
  for (const s of services) {
    const svc = s as NobleServiceLike;
    if (!uuidEq(svc.uuid, picked.service)) continue;
    const chars = await new Promise<unknown[]>((resolve, reject) =>
      svc.discoverCharacteristics([], (e, list) => (e ? reject(e) : resolve(list))),
    );
    for (const cc of chars) {
      const ch = cc as NobleCharacteristicLike;
      if (!writerSet && uuidEq(ch.uuid, picked.write)) {
        setWriter(
          (bytes) =>
            new Promise<void>((resolve, reject) =>
              ch.write(Buffer.from(bytes), false /* withoutResponse=false：带响应写 */, (e) => (e ? reject(e) : resolve())),
            ),
        );
        writerSet = true;
      }
      if (!notifyBound && uuidEq(ch.uuid, picked.notify)) {
        await new Promise<void>((resolve, reject) =>
          ch.subscribe((e) => {
            if (e) {
              reject(e);
              return;
            }
            ch.on('data', (d) => onData(new Uint8Array(d)));
            resolve();
          }),
        );
        notifyBound = true;
      }
    }
  }
  if (!writerSet) {
    throw new Error(`选中的可写特征 ${picked.write} 在服务 ${picked.service} 下没绑上（核对扫描日志里的 [W] 标记）`);
  }
  if (!notifyBound) {
    throw new Error(`选中的通知特征 ${picked.notify} 在服务 ${picked.service} 下没绑上（核对扫描日志里的 [N] 标记）`);
  }
}
