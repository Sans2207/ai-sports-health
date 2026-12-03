/**
 * 手机端字节通道：把 Capacitor BLE（GATT 的一对写/通知特征）包成
 * `XiaomiBandTransport`，让 `XiaomiPhoneSession` 不关心平台。
 *
 * 关键约束（插件 6.1.0 实测 API）：
 * - **没有 requestMtu**：只能 `getMtu()` 读协商结果（拿不到就按 20B/片写），
 *   写入必须自己分片；正常用 `write()`（带响应），失败时回退 `writeWithoutResponse` 重试一次。
 * - `getServices()` 返回 `BleService[]`；`characteristic.properties` 是**布尔对象**
 *   （write / writeWithoutResponse / notify / indicate…），不是字符串数组。
 * - notify 回调给的是 `DataView`，要转成 `Uint8Array` 再交给会话。
 * - 桌面浏览器里插件 import 得进来但原生侧不存在：能力探测必须拦住（见 ble-scan.ts），
 *   这里再兜一层——connect 失败会带着人话原因抛出去，绝不假装连上。
 *
 * ## 真机诊断（2026-10-17 用户报告之后补的，关键）
 * 手环 11 的私有协议可能落在两套家族上（都以 UUID 子串匹配，不是全等）：
 * - `fe95` 家族：service 含 `fe95`、写 `005f`、通知 `005e`（AstroBox 对齐）；
 * - `fee0` 家族：service 含 `fee0`、写 `ff01`、通知 `ff0c`（APK 逆向指向手环 11 实际使用）。
 * 真机出现过「连接成功、发 auth verify 写特征失败（Writing characteristic failed.）」，
 * 而当时诊断包 GATT 段是「未采集」，无法判断选错家族/特征还是写类型不对。
 * 因此本文件在**连接阶段一拿到 GATT 就写 diagnostics**（dump + pick + 绑定结果），
 * 写失败时记录目标特征/分片/写类型/插件原文，并自动用 writeWithoutResponse 重试一次。
 * 这些字段是下一次真机报告能直接定位问题的唯一依据，不要删。
 *
 * 动态 import：桌面浏览器打开 `/band` 时一行插件代码都不加载。
 */
import { pickXiaomiGatt, type GattCandidate } from '@ash/band-protocol';

import { describeStatus, extractStatusCode, xiaomiDiagnostics } from './diagnostics.ts';
import type { XiaomiGattSnapshot } from './types.ts';

/** 插件模块类型（只在原生壳里取得到实现） */
export type BleModule = typeof import('@capacitor-community/bluetooth-le');

/** 字节通道抽象：会话只认这五个方法（与 device-bridge `BandTransport` 同构） */
export interface XiaomiBandTransport {
  /** 实现标识：手机端固定 `capacitor-ble`（单测的 mock 也实现同一语义） */
  readonly kind: 'capacitor-ble';
  /** 人话标签（进日志/错误信息，不带 authkey） */
  readonly label: string;
  connect(): Promise<void>;
  write(bytes: Uint8Array): Promise<void>;
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): Promise<void>;
  /**
   * 当前 GATT 现场的一句话摘要（给 session 的认证失败日志/诊断包用）：
   * 选中 family、service/write/notify、写模式、写入错误。拿不到 GATT 时也要给原因。
   */
  describeGatt?(): string;
}

/** GATT 特征属性（布尔对象，原样留给诊断包） */
export type XiaomiGattProperties = Record<string, boolean>;

/** 诊断包用的全量 GATT dump：服务 → 特征（含属性） */
export interface XiaomiGattDumpService {
  uuid: string;
  characteristics: Array<{ uuid: string; properties: XiaomiGattProperties }>;
}

export interface CapacitorBleTransportOptions {
  deviceId: string;
  /** 强制分片大小（一般不用传；默认按 MTU 算，拿不到 MTU 用 20） */
  chunkSize?: number;
  /** 显式 GATT 覆盖（固件差异逃生口，透传给 pickXiaomiGatt） */
  serviceUuid?: string;
  writeCharUuid?: string;
  notifyCharUuid?: string;
}

/** Capacitor 传输额外暴露的现场信息（只给诊断包/界面排错，不进协议流程） */
export interface CapacitorBleTransport extends XiaomiBandTransport {
  /** 本次连接实际选中的 GATT；connect 成功前 / 挑选失败后为 null */
  readonly gatt: XiaomiGattSnapshot | null;
  /** 连接后拿到的全部服务/特征（即使 GATT 挑选失败也会有，排错关键） */
  readonly gattDump: XiaomiGattDumpService[] | null;
  /** 协商到的 MTU；插件拿不到（web）或报错时为 null */
  readonly mtu: number | null;
  /** 实际使用的单片写入字节数 */
  readonly chunkSize: number;
  describeGatt(): string;
}

/** 单包写入长度：MTU-3（ATT 头），夹在 [20, 180]；拿不到 MTU 用 20 */
export const BLE_CHUNK_MIN = 20;
export const BLE_CHUNK_MAX = 180;
export const BLE_CHUNK_FALLBACK = 20;

export function chunkSizeFromMtu(mtu: number | null | undefined): number {
  if (mtu == null || !Number.isFinite(mtu) || mtu <= 0) return BLE_CHUNK_FALLBACK;
  return Math.max(BLE_CHUNK_MIN, Math.min(BLE_CHUNK_MAX, Math.floor(mtu) - 3));
}

const clampChunk = (n: number): number => Math.max(1, Math.min(BLE_CHUNK_MAX, Math.floor(n)));

/** GATT dump 里有没有 fee0 家族服务（小米穿戴私有协议的主通道） */
export function hasFee0Service(dump: XiaomiGattDumpService[]): boolean {
  return dump.some((service) => service.uuid.toLowerCase().replace(/-/g, '').includes('fee0'));
}

/**
 * 只发现 fe95、没有 fee0 时的提示。
 *
 * 2026-10-18 真机结论（PC 端 noble 全量 GATT dump，手环 11 / M2616B1）：**这台固件就是只有 fe95，
 * 没有 fee0**，私有通道 = service fe95 / 写 005f / 通知 005e，另外还带 180d(2a37) 心率、
 * fd2d、fdab 等。所以"没有 fee0"是**正常形态**，不是故障信号，更不是"未绑定"的证据
 * （未绑定/二维码态也一样只有 fe95）。文案必须中性，否则会把人往错误方向带。
 */
export const FE95_ONLY_HINT =
  '未发现 fee0 服务，只有 fe95：这是手环 11（M2616B1）的**正常形态**（真机 GATT dump 已确认），' +
  '私有通道就是 fe95 的 005f 写 / 005e 通知，不影响认证；连不上时别在这条上纠结，' +
  '看后面的认证/写特征日志';

/** 本固件私有特征只声明 writeWithoutResponse（真机 dump：005e/005f 都没有带响应写属性） */
export const WRITE_WITHOUT_RESPONSE_HINT =
  '手环 11 的 005e/005f 只声明 writeWithoutResponse（真机 GATT dump 确认），带响应写必然失败，属正常';

type CapacitorModule = typeof import('@capacitor/core');

let bleCache: Promise<BleModule | null> | null = null;
let coreCache: Promise<CapacitorModule | null> | null = null;

/** 动态装载 BLE 插件；桌面浏览器/SSR 取不到就返回 null（调用方负责给出人话原因） */
export function loadBlePlugin(): Promise<BleModule | null> {
  bleCache ??= import('@capacitor-community/bluetooth-le').catch(() => null);
  return bleCache;
}

/** 动态装载 @capacitor/core（能力探测用） */
export function loadCapacitorCore(): Promise<CapacitorModule | null> {
  coreCache ??= import('@capacitor/core').catch(() => null);
  return coreCache;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 把 `BleService[]` 摊平成 pickXiaomiGatt 的候选（属性口径与 device-bridge 的 noble 映射一致） */
export function toGattCandidates(dump: XiaomiGattDumpService[]): GattCandidate[] {
  const out: GattCandidate[] = [];
  for (const service of dump) {
    for (const characteristic of service.characteristics) {
      const props = characteristic.properties;
      out.push({
        service: service.uuid,
        uuid: characteristic.uuid,
        // noble 侧是 props 里含 'write'（同时覆盖 writeWithoutResponse），这里等价展开
        writable: props.write === true || props.writeWithoutResponse === true,
        notifiable: props.notify === true || props.indicate === true,
      });
    }
  }
  return out;
}

/** 候选与选中结果的一句话摘要（写进 log extra，便于诊断包一眼看出挑了什么） */
function candidatesSummary(candidates: GattCandidate[]): string {
  if (candidates.length === 0) return '（0 个候选）';
  const shown = candidates.slice(0, 40).map((c) => {
    const flags = `${c.writable ? 'W' : ''}${c.notifiable ? 'N' : ''}` || ' ';
    return `${c.service}/${c.uuid}[${flags}]`;
  });
  const more = candidates.length > shown.length ? ` …还有 ${candidates.length - shown.length} 个` : '';
  return shown.join(' ') + more;
}

/**
 * 创建 Capacitor BLE 字节通道。
 *
 * 流程：`BleClient.connect(deviceId, onDisconnect)` → `discoverServices` →
 * `getServices` → `pickXiaomiGatt`（fee0 优先 / fe95 兜底）→
 * `getMtu` 算分片 → `startNotifications`（之后每次 `write` 按分片写；首选写类型由写特征的
 * 真实属性决定——手环 11 的 005f 只有 writeWithoutResponse，带响应写会必然失败一次）。
 */
export function createCapacitorBleTransport(opts: CapacitorBleTransportOptions): CapacitorBleTransport {
  const deviceId = opts.deviceId;

  let ble: BleModule | null = null;
  let gatt: XiaomiGattSnapshot | null = null;
  let gattDump: XiaomiGattDumpService[] | null = null;
  let mtu: number | null = null;
  let chunkSize = BLE_CHUNK_FALLBACK;
  let dataCb: ((bytes: Uint8Array) => void) | null = null;
  let closeCb: ((reason: string) => void) | null = null;
  let closed = false;
  /** 当前实际写成功的模式（诊断/日志用）；初始按"带响应"尝试 */
  let writeMode: 'with-response' | 'without-response' = 'with-response';
  /** writeWithoutResponse 是否被用过（说明带响应那条路失败过） */
  let fallbackUsed = false;
  /**
   * 首选写模式。2026-10-18 真机 GATT dump：手环 11 的 `005e/005f` **只有 writeWithoutResponse**
   * （没有 write 属性），所以对这类特征先用带响应写会**必然失败一次**、白等一个往返，
   * 还会在日志里留下一条吓人的 "Writing characteristic failed."。
   * 连接时按实际属性决定首选：属性里有 write 才走带响应，否则直接 writeWithoutResponse。
   */
  let preferredWriteMode: 'with-response' | 'without-response' = 'with-response';
  /** 最近一次写入失败原文（describeGatt 与诊断包用） */
  let lastWriteError: string | null = null;
  let firstWriteLogged = false;
  /** 系统层 LE 配对（bond）状态：null=没查/查不到；true/false=明确结果。排"写入被拒是否因为要加密"用 */
  let bondedState: boolean | null = null;
  /** 已记录过多少条原始通知帧（最多记 8 条，避免诊断包膨胀） */
  let rxTraceCount = 0;
  const RX_TRACE_MAX = 8;
  const RX_TRACE_BYTES = 64;

  const label = `Capacitor BLE ${deviceId}`;
  const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

  /** 订阅后/认证前也记录前几帧原始字节：判断"手环到底有没有回东西"（真机最缺这类证据） */
  const traceRx = (bytes: Uint8Array): void => {
    if (rxTraceCount >= RX_TRACE_MAX) return;
    const index = ++rxTraceCount;
    xiaomiDiagnostics.info('rx-raw', `通知帧 #${index}：${bytes.length}B`, {
      length: bytes.length,
      hex: hexOf(bytes.subarray(0, RX_TRACE_BYTES)),
      truncated: bytes.length > RX_TRACE_BYTES,
    });
  };

  const describeGatt = (): string => {
    const parts: string[] = [];
    if (gatt) {
      parts.push(`${gatt.family} 家族 service=${gatt.service} write=${gatt.write} notify=${gatt.notify}`);
    } else {
      const candidateCount = gattDump ? toGattCandidates(gattDump).length : 0;
      parts.push(`未选中 GATT（候选 ${candidateCount} 个特征）`);
    }
    if (gatt) parts.push(`写模式=${writeMode}${fallbackUsed ? '（首选写类型失败，已自动换另一种）' : ''}`);
    if (gatt) parts.push(`系统配对(bond)=${bondedState == null ? '未采集' : bondedState ? '是' : '否'}`);
    if (gatt?.family === 'fe95' && gattDump && !hasFee0Service(gattDump)) {
      // 只看到 fe95、没有 fee0：2026-10-18 真机 dump 确认这是手环 11 的正常形态，
      // 不再暗示"可能未绑定"（未绑定态 GATT 也是同一套服务）。
      parts.push('GATT 无 fee0（手环 11 正常形态：私有通道 fe95/005f/005e）');
    }
    parts.push(`MTU=${mtu ?? '未采集'} 分片=${chunkSize}B`);
    if (lastWriteError) parts.push(`最近写错误=${lastWriteError}`);
    return parts.join('；');
  };

  return {
    kind: 'capacitor-ble',
    get label(): string {
      return label;
    },
    get gatt(): XiaomiGattSnapshot | null {
      return gatt;
    },
    get gattDump(): XiaomiGattDumpService[] | null {
      return gattDump;
    },
    get mtu(): number | null {
      return mtu;
    },
    get chunkSize(): number {
      return chunkSize;
    },
    describeGatt,

    async connect(): Promise<void> {
      const loaded = await loadBlePlugin();
      if (!loaded) {
        throw new Error(
          'BLE 插件不可用：需在 App 内（桌面浏览器没有蓝牙，@capacitor-community/bluetooth-le 只在原生壳里有实现）',
        );
      }
      ble = loaded;
      closed = false;

      // 幂等：扫描时已经 initialize 过也会再调（防止用户直接点"上次的设备"而没扫过）
      await ble.BleClient.initialize({ androidNeverForLocation: true }).catch((err: unknown) => {
        throw new Error(
          `蓝牙初始化失败：${messageOf(err)}；需在 App 内并授予"附近设备"权限（设置→应用→权限）`,
        );
      });

      // ★★ 关键顺序修正（2026-10-19）：
      //
      // 事先建立 LE 配对，**再**连接 —— 这是 AstroBox 能连、我们连不上的真正原因。
      //
      // 证据链：
      // 1) 用户用 AstroBox 连手环时，**手环屏幕弹出「配对请求」确认框**（已拍照确认）；
      // 2) AstroBox 源码 connect_addressed_ble 里，connect_device 之后立刻 device.pair()；
      // 3) 我们的插件 connect() 在服务发现后请求 MTU、等回调，**从不主动配对**；
      // 4) 手环 11 的私有特征 fe95/005e/005f 要求加密链路，未配对时连 GATT 发现都可能失败。
      //
      // 所以顺序必须是：
      //   ① createBond（弹配对框 → 用户在表盘点「✓」）
      //   ② 配对完成后，链路带加密参数
      //   ③ 再 connect → 服务发现 → L1 握手 → 认证
      //
      // 注意：createBond 不需要先连接（插件内部走 getRemoteDevice + device.createBond()），
      // 所以可以在 connect 之前调用。配对失败不阻断（有的固件不需要配对）。
      try {
        const alreadyBonded = await ble.BleClient.isBonded(deviceId).catch(() => null);
        bondedState = alreadyBonded === true;
        if (!bondedState) {
          xiaomiDiagnostics.info(
            'gatt',
            '发起 LE 配对（手环可能弹「配对请求」，请在表盘点 ✓）…',
            { deviceId },
          );
          xiaomiDiagnostics.info('gatt', '正在配对：若手环屏幕弹出「配对请求」，请在表盘点 ✓ 确认', { deviceId });
          try {
            // 30s：要留出用户看屏幕、点确认的时间
            await ble.BleClient.createBond(deviceId, { timeout: 30_000 });
            bondedState = true;
            xiaomiDiagnostics.info('gatt', 'LE 配对成功', { deviceId });
            xiaomiDiagnostics.info('gatt', '配对成功', { deviceId });
          } catch (bondErr) {
            // 不阻断：有些固件不需要配对，或者系统层已存在配对记录
            xiaomiDiagnostics.warn(
              'gatt',
              `LE 配对失败（继续尝试连接）：${messageOf(bondErr)}`,
              { deviceId },
            );
          }
          // 配对后给系统一点时间稳定（配对会重建链路参数）
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 800);
            (timer as unknown as { unref?: () => void }).unref?.();
          });
        } else {
          xiaomiDiagnostics.info('gatt', '已配对（bond=是），跳过 createBond', { deviceId });
        }
      } catch (err) {
        bondedState = null;
        xiaomiDiagnostics.info('gatt', `配对状态查询失败：${messageOf(err)}`, { deviceId });
      }

      // ★ connect 带重试 + 更长超时（2026-10-19）
      //
      // 注：@capacitor-community/bluetooth-le 6.1.0 的连接判据原本依赖 MTU 回调
      // （onMtuChanged 里才 resolve("connect")），手环 11 不回 requestMtu(512) 就会
      // 假超时然后被插件主动断开。**出包脚本 build-apk.mjs 已给它打本地补丁**：
      // 服务发现成功即 resolve("connect")，不再依赖 MTU（详见 patchBlePluginConnect）。
      // 这里仍保留重试与 20s 超时：首连有时确实需要更久（对端在唤醒）。
      let connectAttempts = 0;
      const CONNECT_MAX_ATTEMPTS = 2;
      for (;;) {
        connectAttempts += 1;
        try {
          await ble.BleClient.connect(
            deviceId,
            (gone) => {
              if (closed || gone !== deviceId) return;
              closeCb?.('设备断开了链路（手环休眠 / 被小米运动健康抢连 / 走远了）');
            },
            { timeout: 20_000 },
          );
          break;
        } catch (err) {
          const msg = messageOf(err);
          const isTimeout = /timeout|超时/i.test(msg);
          xiaomiDiagnostics.warn(
            'gatt',
            `第 ${connectAttempts}/${CONNECT_MAX_ATTEMPTS} 次 connect 失败：${msg}`,
            { deviceId, attempt: connectAttempts, isTimeout },
          );
          if (connectAttempts >= CONNECT_MAX_ATTEMPTS) {
            // Gadgetbridge issue #5316 的已知现象：安卓系统仍标记"已连接"时，
            // 第三方再连会报 already connected / GATT 133。这与"链路被 App 抢"不同，
            // 需要在系统蓝牙里先断开（不是取消配对）。
            const lower = msg.toLowerCase();
            const looksAlreadyConnected =
              lower.includes('already connect') ||
              lower.includes('133') ||
              lower.includes('gatt_error') ||
              lower.includes('connection busy');
            if (looksAlreadyConnected) {
              throw new Error(
                `连接 ${deviceId} 失败：${msg}。这通常是**安卓系统蓝牙还保留着旧连接**。` +
                  '请到 手机「设置 → 蓝牙」→ 找到手环 → 点「断开连接」（不是取消配对）后再试；' +
                  '若手环不在系统列表里，关一次手机蓝牙开关再试',
              );
            }
            throw new Error(
              `连接 ${deviceId} 失败（已试 ${CONNECT_MAX_ATTEMPTS} 次）：${msg}。` +
                (isTimeout
                  ? '超时常见于：手环在休眠/没在广播，或链路被别的设备占着。请：① 点亮手环屏幕；' +
                    '② 关闭其它正连着手环的 App（小米运动健康 / AstroBox 都算）；' +
                    '③ 手机蓝牙里对手环点「断开连接」后再试'
                  : '确认手环就在旁边且亮屏；若小米运动健康还装着，建议卸载它'),
            );
          }
          // 第二次尝试前：先断开残留连接（避免 "already connected"）
          try {
            await ble.BleClient.disconnect(deviceId);
          } catch {
            /* 本来就没连上，忽略 */
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 800);
            (timer as unknown as { unref?: () => void }).unref?.();
          });
        }
      }
      if (connectAttempts > 1) {
        xiaomiDiagnostics.info('gatt', `connect 第 ${connectAttempts} 次重试成功`, { deviceId });
      }
      // 注：LE 配对已在 connect **之前**完成（见上文「关键顺序修正」）。
      // 这里不再重复 createBond —— 连接后链路已带加密参数。

      // ⚠️ 连上之后不能立刻 discoverServices：
      // 2026-10-19 实测（PC 端 WinRT）：connect 成功后立刻发现服务会报
      // "Device is unreachable while discovering services"——链路刚建立、对端还没准备好。
      // Gadgetbridge 处理小米新固件（Band 9 Pro 及以后）时同样需要重试。
      // 这里：先短暂静默，失败则退避重试（最多 3 次），把每次失败都写进诊断包。
      let servicesDiscovered = false;
      let discoverError: unknown = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (attempt === 1) {
            // 首次给 350ms 让链路稳定（Android GATT 栈 + 对端都要时间）
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, 350);
              (timer as unknown as { unref?: () => void }).unref?.();
            });
          }
          await ble.BleClient.discoverServices(deviceId);
          servicesDiscovered = true;
          if (attempt > 1) {
            xiaomiDiagnostics.info('gatt', `服务发现第 ${attempt} 次重试成功`, { deviceId, attempt });
          }
          break;
        } catch (err) {
          discoverError = err;
          xiaomiDiagnostics.warn(
            'gatt',
            `服务发现第 ${attempt}/3 次失败：${messageOf(err)}（链路刚建立时常见，退避后重试）`,
            { deviceId, attempt },
          );
          if (attempt < 3) {
            // 线性退避：600ms / 1200ms
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, attempt * 600);
              (timer as unknown as { unref?: () => void }).unref?.();
            });
          }
        }
      }
      try {
        if (!servicesDiscovered) throw discoverError ?? new Error('服务发现失败（未知原因）');
      } catch (err) {
        // 服务发现失败也要把"连上了"这一事实和错误原文留在诊断包里
        xiaomiDiagnostics.captureError('gatt', err, { deviceId, stage: 'discoverServices' });
        throw new Error(`服务发现失败：${messageOf(err)}（连上了但拿不到 GATT，重连一次或换个固件/机型再试）`);
      }

      let services: Awaited<ReturnType<BleModule['BleClient']['getServices']>>;
      try {
        services = await ble.BleClient.getServices(deviceId);
      } catch (err) {
        xiaomiDiagnostics.captureError('gatt', err, { deviceId, stage: 'getServices' });
        throw new Error(`读取 GATT 服务失败：${messageOf(err)}（排错需要这次的服务/特征列表）`);
      }

      gattDump = services.map((service) => ({
        uuid: String(service.uuid),
        characteristics: service.characteristics.map((characteristic) => ({
          uuid: String(characteristic.uuid),
          properties: { ...(characteristic.properties as unknown as XiaomiGattProperties) },
        })),
      }));
      const candidates = toGattCandidates(gattDump);

      // ★ 关键：拿到 GATT 立刻写诊断，**不依赖连接是否最终成功**
      xiaomiDiagnostics.setContext({ gatt: gattDump, gattPick: null });
      xiaomiDiagnostics.info('gatt', `拿到 GATT：${gattDump.length} 个服务 / ${candidates.length} 个特征候选`, {
        deviceId,
        services: gattDump.map((service) => service.uuid),
        candidates,
      });

      let picked: ReturnType<typeof pickXiaomiGatt>;
      try {
        picked = pickXiaomiGatt(candidates, {
          serviceUuid: opts.serviceUuid,
          writeCharUuid: opts.writeCharUuid,
          notifyCharUuid: opts.notifyCharUuid,
        });
      } catch (err) {
        // 挑选失败是"没选到 fee0/fe95"这一类问题：候选必须留在诊断包里
        xiaomiDiagnostics.setContext({ gatt: gattDump, gattPick: null });
        xiaomiDiagnostics.captureError('gatt', err, {
          deviceId,
          stage: 'pickXiaomiGatt',
          candidatesSummary: candidatesSummary(candidates),
          candidates,
        });
        throw new Error(`${messageOf(err)}；候选特征：${candidatesSummary(candidates)}`);
      }

      gatt = { service: picked.service, write: picked.write, notify: picked.notify, family: picked.family };
      // 按写特征的真实属性决定首选写类型：只有 writeWithoutResponse 的特征（手环 11 的 005f 就是）
      // 用带响应写必定失败一次，先试它就是白等一个往返 + 一条误导性的失败日志。
      const writeProps = gattDump
        .find((service) => service.uuid === picked.service)
        ?.characteristics.find((characteristic) => characteristic.uuid === picked.write)?.properties;
      preferredWriteMode = writeProps?.write === true ? 'with-response' : 'without-response';
      writeMode = preferredWriteMode;
      xiaomiDiagnostics.info(
        'gatt',
        `首选写类型=${preferredWriteMode}（写特征属性：${writeProps ? Object.entries(writeProps).filter(([, v]) => v === true).map(([k]) => k).join('/') || '未知' : '未知'}）`,
        { deviceId, write: picked.write, preferredWriteMode },
      );
      xiaomiDiagnostics.setContext({
        gatt: gattDump,
        gattPick: { family: gatt.family, service: gatt.service, write: gatt.write, notify: gatt.notify },
      });
      xiaomiDiagnostics.info(
        'gatt',
        `选中 ${gatt.family} 家族：service=${gatt.service} write=${gatt.write} notify=${gatt.notify}`,
        { deviceId, family: gatt.family },
      );
      if (gatt.family === 'fe95' && !hasFee0Service(gattDump)) {
        // 手环已绑定/正常界面时应该同时有 fee0（APK 逆向证据）；只剩 fe95 多半是未绑定的二维码状态
        xiaomiDiagnostics.warn('gatt', FE95_ONLY_HINT, { deviceId, family: gatt.family });
      }

      // 插件没有 requestMtu：只能读现状；读不到（web）就按 20B/片
      mtu = await ble.BleClient.getMtu(deviceId).catch(() => null);
      chunkSize = opts.chunkSize != null ? clampChunk(opts.chunkSize) : chunkSizeFromMtu(mtu);
      xiaomiDiagnostics.info('gatt', `MTU=${mtu ?? '未采集'} → 单片写入 ${chunkSize}B`, { mtu, chunkSize });

      try {
        await ble.BleClient.startNotifications(deviceId, gatt.service, gatt.notify, (value: DataView) => {
          // 回调的 DataView 可能引用同一块底层 buffer，复制一份再交给会话（L1 会自己拼流）
          const bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
          traceRx(bytes);
          dataCb?.(bytes);
        });
      } catch (err) {
        xiaomiDiagnostics.captureError('gatt', err, {
          deviceId,
          stage: 'startNotifications',
          family: gatt.family,
          service: gatt.service,
          notify: gatt.notify,
        });
        throw new Error(
          `订阅通知特征失败：${messageOf(err)}（family=${gatt.family} service=${gatt.service} notify=${gatt.notify}）`,
        );
      }
      xiaomiDiagnostics.info('gatt', '通知特征已订阅，等待手环推流', {
        service: gatt.service,
        notify: gatt.notify,
      });
    },

    async write(bytes: Uint8Array): Promise<void> {
      const currentBle = ble;
      const currentGatt = gatt;
      if (!currentBle) throw new Error('传输还没连接：先 connect()');
      if (!currentGatt) throw new Error('GATT 特征还没绑定：先 connect()');

      const totalChunks = Math.max(1, Math.ceil(bytes.length / chunkSize));
      let chunkIndex = 0;
      for (let offset = 0; offset < bytes.length; offset += chunkSize, chunkIndex++) {
        const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
        // 复制成独立 buffer：DataView 直接引用 subarray 时，底层 buffer 可能比视窗大
        const copy = new Uint8Array(slice);
        const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
        const context = {
          deviceId,
          family: currentGatt.family,
          service: currentGatt.service,
          characteristic: currentGatt.write,
          notifyCharacteristic: currentGatt.notify,
          chunkIndex: chunkIndex + 1,
          chunkCount: totalChunks,
          chunkBytes: copy.length,
          totalBytes: bytes.length,
          mtu,
          chunkSize,
        };

        // 首选写类型在连接时按 GATT 属性定（见 preferredWriteMode）：手环 11 的 005f 只有
        // writeWithoutResponse，先试带响应写必定失败一次。这里两条路都保留，
        // 只是把"首选"换成属性支持的那条，失败再换另一条。
        const tryWithResponseFirst = preferredWriteMode === 'with-response';
        try {
          if (tryWithResponseFirst) {
            await currentBle.BleClient.write(deviceId, currentGatt.service, currentGatt.write, view);
          } else {
            await currentBle.BleClient.writeWithoutResponse(deviceId, currentGatt.service, currentGatt.write, view);
          }
          writeMode = tryWithResponseFirst ? 'with-response' : 'without-response';
          if (!tryWithResponseFirst) fallbackUsed = false;
          if (!firstWriteLogged) {
            firstWriteLogged = true;
            xiaomiDiagnostics.info(
              'gatt-write',
              `首帧写入成功（${writeMode}，分片 ${chunkIndex + 1}/${totalChunks} ${copy.length}B）`,
              context,
            );
          }
        } catch (firstErr) {
          const firstMessage = messageOf(firstErr);
          lastWriteError = firstMessage;
          // 把插件原文里的 GATT 状态码捞出来：写被拒是"链路要加密（ATT 0x05）"还是
          // "GATT 忙/被占用（133）"含义完全不同，报告里必须能分开看（2026-10-17 报告原文
          // 只有一句 "Writing characteristic failed."，无法判断）。
          const firstCode = extractStatusCode(firstMessage);
          const retryMode: 'with-response' | 'without-response' = tryWithResponseFirst
            ? 'without-response'
            : 'with-response';
          xiaomiDiagnostics.error(
            'gatt-write',
            `${writeMode} 写失败（分片 ${chunkIndex + 1}/${totalChunks} ${copy.length}B）` +
              `：${firstMessage}` +
              (firstCode != null ? `；${describeStatus(firstCode, firstMessage)}` : '') +
              `；改用 ${retryMode} 重试一次`,
            {
              ...context,
              preset: writeMode,
              rawMessage: firstMessage,
              ...(firstCode != null ? { code: firstCode } : {}),
            },
          );

          try {
            if (retryMode === 'without-response') {
              await currentBle.BleClient.writeWithoutResponse(deviceId, currentGatt.service, currentGatt.write, view);
            } else {
              await currentBle.BleClient.write(deviceId, currentGatt.service, currentGatt.write, view);
            }
            writeMode = retryMode;
            fallbackUsed = true;
            firstWriteLogged = true;
            xiaomiDiagnostics.warn(
              'gatt-write',
              `${retryMode} 重试成功（分片 ${chunkIndex + 1}/${totalChunks} ${copy.length}B）`,
              { ...context, preset: retryMode, firstError: firstMessage },
            );
          } catch (secondErr) {
            const secondMessage = messageOf(secondErr);
            const secondCode = extractStatusCode(secondMessage);
            lastWriteError = `with-response: ${firstMessage} / without-response: ${secondMessage}`;
            xiaomiDiagnostics.error(
              'gatt-write',
              `写特征失败（两种写类型都失败）：分片 ${chunkIndex + 1}/${totalChunks} ${copy.length}B` +
                `，with-response=「${firstMessage}」，without-response=「${secondMessage}」` +
                (secondCode != null ? `；${describeStatus(secondCode, secondMessage)}` : ''),
              {
                ...context,
                preset: 'both-failed',
                firstError: firstMessage,
                secondError: secondMessage,
                ...(firstCode != null ? { firstCode } : {}),
                ...(secondCode != null ? { secondCode } : {}),
              },
            );
            throw new Error(
              `写特征失败（${currentGatt.family} 家族 service=${currentGatt.service} write=${currentGatt.write}，` +
                `分片 ${chunkIndex + 1}/${totalChunks} ${copy.length}B）：` +
                `带响应失败「${firstMessage}」，writeWithoutResponse 重试也失败「${secondMessage}」。` +
                '可能是选错家族/特征（手环 11 真机 dump 确认私有通道是 fe95 的 005f 写 / 005e 通知），' +
                '也可能手环屏幕正在显示二维码（未绑定态：先重新绑定并重取 authkey）；' +
                '把诊断包（含 GATT dump）整段发回',
            );
          }
        }
      }
    },

    onData(cb: (bytes: Uint8Array) => void): void {
      dataCb = cb;
    },

    onClose(cb: (reason: string) => void): void {
      closeCb = cb;
    },

    async close(): Promise<void> {
      closed = true;
      const currentBle = ble;
      ble = null;
      if (!currentBle) return;
      if (gatt) {
        await currentBle.BleClient.stopNotifications(deviceId, gatt.service, gatt.notify).catch(() => undefined);
      }
      await currentBle.BleClient.disconnect(deviceId).catch(() => undefined);
    },
  };
}
