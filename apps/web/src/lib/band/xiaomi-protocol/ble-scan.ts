/**
 * 手机端 BLE 能力探测 + 扫描（Capacitor）。
 *
 * 三条硬规矩（与 phone-relay.ts 同一套，都是被文档点名的）：
 * 1. **桌面浏览器不假装能用**：`Capacitor.isNativePlatform()` 且插件真能取到实现，
 *    否则显式回「需在 App 内」，界面显示一个看得见的状态，绝不静默 no-op。
 * 2. 扫描窗口 12 秒（手环广播周期 1~2 秒，够覆盖）；结果按 `deviceId` 去重、
 *    按 RSSI 降序，广播里带 fe95/fee0 的排前面只是"像手环"的提示，不据此过滤
 *    （手环的私有服务经常不在广播里，按 UUID 过滤会把真手环筛掉）。
 * 3. 扫描/停止都必须是幂等的：用户连点两次「扫描」不能出现两个 LEScan。
 *
 * 动态 import：桌面浏览器打开 `/band` 时一行插件代码都不加载。
 */
import { loadBlePlugin, loadCapacitorCore, type BleModule } from './transport.ts';

/**
 * Android 扫描模式：SCAN_MODE_LOW_LATENCY = 2（最高占空比）。
 * 不从插件静态 import 枚举（那会让桌面浏览器也加载插件代码），直接写线上常量。
 */
const SCAN_MODE_LOW_LATENCY = 2 as const;
import type { XiaomiCapability, XiaomiScannedDevice } from './types.ts';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 一次扫描的默认窗口（与手机中继一致） */
/**
 * 扫描窗口。
 *
 * 2026-10-19 从 12s 提到 20s：手环 11 的广告包非常稀疏（有时十几秒才冒一次），
 * 12 秒经常刚好错过。软件层已有"扫到就停"（一键测试走这条），
 * 所以延长窗口只影响手动扫描的等待时间，不会拖慢自动化流程。
 */
export const XIAOMI_SCAN_WINDOW_MS = 20_000;

/** 能力探测结果（store 把前两个字段直接映射到快照） */
export interface XiaomiBleProbeResult {
  capability: XiaomiCapability;
  /** 可直接展示的人话原因；null = 没问题 */
  reason: string | null;
  pluginLoaded: boolean;
  /** 蓝牙适配器是否已打开；探测不到（桌面/失败）为 null */
  bleEnabled: boolean | null;
  nativePlatform: boolean;
}

/** 广播 UUID 里有没有小米私有服务关键字（只是提示，不参与过滤） */
export function looksLikeXiaomiBand(uuids: string[] | undefined): boolean {
  if (!uuids) return false;
  return uuids.some((uuid) => {
    const norm = uuid.toLowerCase().replace(/-/g, '');
    return norm.includes('fe95') || norm.includes('fee0');
  });
}

/**
 * 能力探测：原生壳 + 插件实现都在，才算 available。
 *
 * 不可用时 `reason` 必须是能直接展示的人话（含「需在 App 内」），
 * 让界面显示一个看得见的状态而不是一个按了没反应的按钮。
 */
export async function probeBleCapability(): Promise<XiaomiBleProbeResult> {
  if (typeof window === 'undefined') {
    return {
      capability: 'unavailable',
      reason: '需在 App 内：当前不在浏览器/原生壳的运行环境里（服务端渲染）',
      pluginLoaded: false,
      bleEnabled: null,
      nativePlatform: false,
    };
  }

  const core = await loadCapacitorCore();
  let nativePlatform = false;
  try {
    nativePlatform = core?.Capacitor.isNativePlatform() === true;
  } catch {
    nativePlatform = false;
  }
  if (!nativePlatform) {
    return {
      capability: 'unavailable',
      reason: '需在 App 内：桌面浏览器没有 BLE，请用出包后的 Android App 打开',
      pluginLoaded: false,
      bleEnabled: null,
      nativePlatform: false,
    };
  }

  const ble = await loadBlePlugin();
  if (!ble) {
    return {
      capability: 'unavailable',
      reason: '需在 App 内：原生壳在，但 BLE 插件实现取不到（重跑 npx cap sync android 再出包）',
      pluginLoaded: false,
      bleEnabled: null,
      nativePlatform: true,
    };
  }

  try {
    await ble.BleClient.initialize({ androidNeverForLocation: true });
  } catch (err) {
    return {
      capability: 'unavailable',
      reason: `需在 App 内并授予权限：蓝牙初始化失败（${messageOf(err)}）。到 设置→应用→权限 里允许"附近的设备"`,
      pluginLoaded: true,
      bleEnabled: null,
      nativePlatform: true,
    };
  }

  let enabled = await ble.BleClient.isEnabled().catch(() => false);
  if (!enabled) {
    // Android 会弹系统对话框；用户拒绝也不抛，重查一次再判定
    await ble.BleClient.requestEnable().catch(() => undefined);
    enabled = await ble.BleClient.isEnabled().catch(() => false);
  }
  if (!enabled) {
    return {
      capability: 'available',
      reason: '蓝牙没打开：到系统设置里打开蓝牙后回来再扫',
      pluginLoaded: true,
      bleEnabled: false,
      nativePlatform: true,
    };
  }

  return { capability: 'available', reason: null, pluginLoaded: true, bleEnabled: true, nativePlatform: true };
}

export interface ScanBandsOptions {
  /** 扫描窗口（默认 12s）；到点自动停 */
  durationMs?: number;
  /** 按名称前缀过滤（透传给插件；不填 = 全部列出，当广播探针用） */
  namePrefix?: string;
  /** 每扫到一台就回调一次：已去重、已按 rssi 降序的全量列表 */
  onUpdate?: (devices: XiaomiScannedDevice[]) => void;
  /** 扫描结束（窗口到点或手动 stopBandScan）回调一次最终列表 */
  onDone?: (devices: XiaomiScannedDevice[]) => void;
}

interface ActiveScan {
  seen: Map<string, XiaomiScannedDevice>;
  timer: ReturnType<typeof setTimeout> | null;
  onUpdate?: (devices: XiaomiScannedDevice[]) => void;
  onDone?: (devices: XiaomiScannedDevice[]) => void;
}

let activeScan: ActiveScan | null = null;

function sortDevices(seen: Map<string, XiaomiScannedDevice>): XiaomiScannedDevice[] {
  return [...seen.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
}

function toScannedDevice(result: {
  device: { deviceId: string; name?: string };
  localName?: string;
  rssi?: number;
  uuids?: string[];
}): XiaomiScannedDevice | null {
  const deviceId = result.device?.deviceId;
  if (!deviceId) return null;
  return {
    deviceId,
    name: result.localName ?? result.device.name ?? null,
    rssi: typeof result.rssi === 'number' ? result.rssi : null,
    uuids: result.uuids ?? [],
    xiaomiHint: looksLikeXiaomiBand(result.uuids),
  };
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

/**
 * 开始扫描。返回后扫描在后台继续，直到窗口到点、或调用 `stopBandScan()`。
 *
 * 失败（插件缺失 / 蓝牙没开 / 插件报错）一律抛出人话 Error，由 store 落进
 * `error` + 日志（桌面浏览器必须显示「需在 App 内」）。
 */
export async function scanBands(opts: ScanBandsOptions = {}): Promise<void> {
  const durationMs = opts.durationMs ?? XIAOMI_SCAN_WINDOW_MS;

  // 幂等：扫着的时候再点一次，先收掉旧的那轮
  if (activeScan) await stopBandScan();

  const ble: BleModule | null = await loadBlePlugin();
  if (!ble) {
    throw new Error('BLE 不可用：需在 App 内（桌面浏览器没有蓝牙，请用出包后的 Android App 打开）');
  }

  try {
    await ble.BleClient.initialize({ androidNeverForLocation: true });
  } catch (err) {
    throw new Error(
      `蓝牙初始化失败：${messageOf(err)}；需在 App 内并授予"附近的设备"权限（设置→应用→权限）`,
    );
  }

  let enabled = await ble.BleClient.isEnabled().catch(() => false);
  if (!enabled) {
    await ble.BleClient.requestEnable().catch(() => undefined);
    enabled = await ble.BleClient.isEnabled().catch(() => false);
  }
  if (!enabled) {
    throw new Error('蓝牙没打开：先到系统设置里打开蓝牙，再回来扫码');
  }

  const seen = new Map<string, XiaomiScannedDevice>();
  const current: ActiveScan = { seen, timer: null, onUpdate: opts.onUpdate, onDone: opts.onDone };
  activeScan = current;

  try {
    await ble.BleClient.requestLEScan(
      {
        ...(opts.namePrefix ? { namePrefix: opts.namePrefix } : {}),
        // ★ allowDuplicates: true —— 关键改动（2026-10-19）
        // 手环 11 的广告包很短、重复很少，默认 false 时 Android 会丢掉同一设备的后续广播，
        // 一旦第一次广播恰好在扫描间隙就再也等不到。AstroBox 的 Kotlin 侧用
        // SCAN_MODE_LOW_LATENCY + 全量回调，我们在这里对齐：
        //   - allowDuplicates: true（拿到每一包，不丢后续广播）
        //   - scanMode: SCAN_MODE_LOW_LATENCY（最高占空比，几乎一直在听）
        allowDuplicates: true,
        scanMode: SCAN_MODE_LOW_LATENCY,
      },
      (result) => {
        if (activeScan !== current) return; // 已被 stop 掉，迟到的回调直接丢
        const device = toScannedDevice(result);
        if (!device) return;
        const prev = seen.get(device.deviceId);
        // 同一台设备后续广播可能缺名字/RSSI：缺的字段沿用上一次的
        seen.set(device.deviceId, {
          ...device,
          name: device.name ?? prev?.name ?? null,
          rssi: device.rssi ?? prev?.rssi ?? null,
          uuids: device.uuids.length > 0 ? device.uuids : (prev?.uuids ?? []),
        });
        opts.onUpdate?.(sortDevices(seen));
      },
    );
  } catch (err) {
    activeScan = null;
    throw new Error(
      `扫描启动失败：${messageOf(err)}；确认蓝牙已打开、App 有"附近的设备"权限（部分机型还要打开定位）`,
    );
  }

  current.timer = setTimeout(() => {
    void stopBandScan();
  }, durationMs);
  unrefTimer(current.timer);
}

/** 停止扫描并返回最终列表（幂等：没在扫就返回空数组） */
export async function stopBandScan(): Promise<XiaomiScannedDevice[]> {
  const current = activeScan;
  if (!current) return [];
  activeScan = null;
  if (current.timer) {
    clearTimeout(current.timer);
    current.timer = null;
  }
  const ble = await loadBlePlugin();
  if (ble) await ble.BleClient.stopLEScan().catch(() => undefined);
  const devices = sortDevices(current.seen);
  current.onDone?.(devices);
  return devices;
}
