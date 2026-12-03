/**
 * Capacitor BLE 传输层 —— 把 `@capacitor-community/bluetooth-le` 包成 `BandTransport`
 *
 * 为什么要单独一层：
 *   - `band-direct.ts` 只依赖 `BandTransport` 接口，逻辑可以纯单测（用假实现）
 *   - 原生插件只在 Capacitor 壳里存在，桌面浏览器必须能干净地"不可用"而不是崩
 *
 * ## 手环 7 的 GATT 事实（2026-10-21 真机 + Gadgetbridge 源码核对）
 * 服务：`0000fee0-0000-1000-8000-00805f9b34fb`
 *   - `00000009-0000-3512-2118-0009af100700`  认证（写 + notify）
 *   - `00000004-0000-3512-2118-0009af100700`  活动数据控制（写 + notify）
 *   - `00000005-0000-3512-2118-0009af100700`  活动数据本体（notify）
 *
 * ## 三个真机上的注意点
 * 1. **不按 service 过滤扫描**：手环的 FEE0 通常不在广播包里，按 service 过滤扫不到。
 *    用名字/MAC 匹配更可靠。
 * 2. **写要分片**：默认 MTU 23 时单次只能写 20 字节，认证公钥包 52 字节必须切。
 * 3. **Android 需要位置权限**才能扫描 BLE；插件会弹系统框，用户拒绝就明确报错。
 */

import type { BandTransport } from './band-direct';
import { HUAMI_UUID, HUAMI_UUID_SERVICE_MIBAND } from '@ash/band-protocol/huami-auth';
import { ACTIVITY_UUID } from '@ash/band-protocol/huami-activity';

/** 插件能力的窄接口（避免把整个插件类型拖进来） */
interface BleClientLike {
  initialize(): Promise<void>;
  requestDevice(options: {
    services?: string[];
    namePrefix?: string;
    optionalServices?: string[];
  }): Promise<{ deviceId: string; name?: string; localName?: string }>;
  connect(deviceId: string, onDisconnect?: (id: string) => void): Promise<void>;
  disconnect(deviceId: string): Promise<void>;
  startNotifications(
    deviceId: string,
    service: string,
    characteristic: string,
    cb: (value: DataView) => void,
  ): Promise<void>;
  /**
   * 带响应写（`WRITE_TYPE_DEFAULT`）。
   *
   * ⚠ `options.writeType` 在插件原生端**被忽略**（写类型是硬编码的）。
   * 需要无响应写时必须用下面的 `writeWithoutResponse`，不要指望这个选项。
   */
  write(
    deviceId: string,
    service: string,
    characteristic: string,
    value: DataView,
    options?: { writeType?: 'default' | 'noResponse' },
  ): Promise<void>;
  /**
   * 无响应写（`WRITE_TYPE_NO_RESPONSE`）。
   *
   * 手环 7 的 FEE0 私有特征（`00000016` / `00000017` / `00000004` / `00000006`）
   * **只有 writeWithoutResponse 属性**，必须走这个方法，否则 Android 直接拒绝，
   * 报一句看不出原因的 `Writing characteristic failed.`
   *
   * 标为可选只为兼容老版本插件；拿到手环 7 必须存在。
   */
  writeWithoutResponse?(
    deviceId: string,
    service: string,
    characteristic: string,
    value: DataView,
  ): Promise<void>;
  requestMtu?(deviceId: string, mtu: number): Promise<number>;
  /**
   * 停止某特征的通知。
   *
   * 可选：老版本插件可能没有，所以调用方要特性检测。
   * 有这个能力时**一定要用** —— 只靠标志位忽略回调，
   * 通道其实还开着，手环会持续推送、耗电，且重复订阅会叠加。
   */
  stopNotifications?(
    deviceId: string,
    service: string,
    characteristic: string,
  ): Promise<void>;
}

/** 手环默认 MTU 下的可写长度；协商成功后由 requestMtu 提高 */
const DEFAULT_CHUNK = 20;

export interface CapacitorTransportOptions {
  /** 手环 MAC（带不带冒号都行）。省略则扫描时按名字挑 */
  mac?: string;
  /** 名字前缀，默认按机型名匹配 */
  namePrefix?: string;
  /** 单次写入字节数，默认 20（未协商 MTU 时的安全值） */
  chunkSize?: number;
  /** 是否尝试把 MTU 提到 247（Android 一般能成） */
  requestHigherMtu?: boolean;
}

/**
 * 创建 Capacitor BLE 传输层。
 *
 * @throws 在桌面浏览器（非 Capacitor 环境）调用时抛带说明的错误
 */
export async function createCapacitorTransport(
  opts: CapacitorTransportOptions = {},
): Promise<BandTransport & { deviceId: string }> {
  const ble = await loadBleClient();

  let currentDeviceId: string | undefined;
  let currentMac = opts.mac ?? '';
  let negotiatedChunk = opts.chunkSize ?? DEFAULT_CHUNK;

  return {
    get deviceId(): string {
      return currentDeviceId ?? '';
    },

    async connect(onNotify) {
      await ble.initialize();

      /*
       * 拿设备句柄：两条路径，优先直连 MAC。
       *
       * ## 为什么优先 MAC
       * 手环 7 的**广播名是空的**（只在 GAP 里偶尔出现 "Xiaomi Smart Band 7 F293"，
       * 多数时候扫不到）。用 `namePrefix` 过滤会直接扫不到设备，
       * 表现为"点了同步，扫描窗口过去什么也没发生"。
       *
       * 用 MAC（Android 上 `requestDevice` 也接受已配对的 deviceId）最稳。
       * iOS 没有 MAC 概念，只能走扫描，所以保留 `namePrefix` 作为回退。
       */
      let device: { deviceId: string; name?: string; localName?: string };
      if (opts.mac) {
        // Android 上 BleClient 的 deviceId 就是 MAC 字符串
        const normalized = opts.mac.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
        const withColons = normalized.match(/.{2}/g)?.join(':') ?? opts.mac;
        device = { deviceId: withColons };
      } else {
        // 不按 service 过滤：FEE0 不在广播里，按服务扫会扫不到
        device = await ble.requestDevice({
          namePrefix: opts.namePrefix,
          optionalServices: [HUAMI_UUID_SERVICE_MIBAND],
        });
      }

      currentDeviceId = device.deviceId;
      // Android 上 deviceId 通常就是 MAC；iOS 是随机 UUID
      currentMac = opts.mac ?? device.deviceId;

      await ble.connect(currentDeviceId);

      if (opts.requestHigherMtu && ble.requestMtu) {
        try {
          const mtu = await ble.requestMtu(currentDeviceId, 247);
          negotiatedChunk = Math.max(DEFAULT_CHUNK, mtu - 3); // ATT 头 3 字节
        } catch {
          negotiatedChunk = DEFAULT_CHUNK;
        }
      }

      /*
       * 订阅三条特征，全部在 fee0 服务下（真机扫描确认）。
       *
       * ⚠ 顺序很重要：`band-direct.ts` 会**再**调一次 subscribe 来挂自己的回调，
       * 这里的订阅只是为了让通知通道打开（Android 上必须先 enable notification
       * 才能收到值）。重复 startNotifications 是幂等的，不会报错。
       *
       * ⚠ 这里**不包含** 00000009 —— 手环 7 上没有那个特征。
       */
      const subs: string[] = [
        HUAMI_UUID.chunkedRead, // 00000017：认证响应走这里
        ACTIVITY_UUID.control, // 00000004：起始日期响应走这里
        ACTIVITY_UUID.data, // 00000005：活动数据包走这里
      ];
      for (const char of subs) {
        try {
          await ble.startNotifications(currentDeviceId, HUAMI_UUID_SERVICE_MIBAND, char, (value) => {
            onNotify(char, new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
          });
        } catch {
          // 某条特征订阅失败不阻断连接：可能是权限或时序问题，
          // 真正的错误会在 band-direct 里以"超时/无响应"的形式暴露。
        }
      }

      return {
        deviceId: currentDeviceId,
        mac: currentMac,
        mtu: negotiatedChunk + 3, // 还原成 MTU 语义给协议层
      };
    },

    async write(uuid, data) {
      if (!currentDeviceId) throw new Error('尚未连接手环');

      /*
       * 写类型按特征选，不能全用 default。
       *
       * 真机 GATT 属性（2026-10-23 用 CDP 枚举，不是猜的）：
       *   00000016  chunked 写     → **writeWithoutResponse | notify**（没有 write！）
       *   00000017  chunked 读     → **writeWithoutResponse | notify**
       *   00000004  活动控制       → **writeWithoutResponse | notify**
       *   00000005  活动数据       → notify only（不可写）
       *   00000006  另一控制       → writeWithoutResponse | notify
       *   00002a2b  当前时间       → write | notify | read
       *
       * 🔴 **必须调 `writeWithoutResponse()`，不能给 `write()` 传 writeType 选项。**
       *
       * 这是真机踩出来的，坑很深：`@capacitor-community/bluetooth-le` 的
       * `write()` 在原生端把写类型**硬编码**成 `WRITE_TYPE_DEFAULT`：
       *
       * ```kotlin
       * fun write(call: PluginCall) {
       *     val writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT   // 写死
       *     ...
       * }
       * fun writeWithoutResponse(call: PluginCall) {
       *     val writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
       *     ...
       * }
       * ```
       *
       * 也就是说 `ble.write(..., { writeType: 'noResponse' })` 里那个选项
       * **被静默忽略** —— 原生只读 `value`，不读 `type`/`writeType`。
       * 而 `00000016` 只有 `writeWithoutResponse` 属性、没有 `write` 属性，
       * Android 的 `writeCharacteristic()` 直接返回 false，
       * 界面只看到一句 `Writing characteristic failed.`
       *
       * 排查代价：这句错误里没有特征名、没有写类型、没有状态码，
       * 完全看不出是"写类型选错"。只能靠 CDP 调插件枚举 GATT 属性 + 分别试两种
       * 写方法才定位到。**别再改回 `write(..., { writeType })` 那种写法。**
       */
      const useNoResponse =
        uuid === HUAMI_UUID.chunkedWrite ||
        uuid === HUAMI_UUID.chunkedRead ||
        uuid === ACTIVITY_UUID.control;

      // 分片写：BLE 单次写入受 MTU 限制，超长会被截断或报错
      for (let off = 0; off < data.length; off += negotiatedChunk) {
        const slice = data.subarray(off, Math.min(off + negotiatedChunk, data.length));
        const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);

        if (useNoResponse && ble.writeWithoutResponse) {
          await ble.writeWithoutResponse(
            currentDeviceId,
            HUAMI_UUID_SERVICE_MIBAND,
            uuid,
            view,
          );
        } else {
          /*
           * 走到这里有两种情况：
           *   1. 特征支持带响应写（如 00002a2b 当前时间）；
           *   2. 老版本插件没有 writeWithoutResponse 方法 —— 只能退回带响应，
           *      对手环 7 的 chunked 特征必然失败，但至少不会崩。
           */
          await ble.write(currentDeviceId, HUAMI_UUID_SERVICE_MIBAND, uuid, view);
        }
      }
    },

    async subscribe(uuid, onNotify) {
      if (!currentDeviceId) throw new Error('尚未连接手环');
      await ble.startNotifications(currentDeviceId, HUAMI_UUID_SERVICE_MIBAND, uuid, (value) => {
        onNotify(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      });
    },

    /**
     * 实时心率：走标准 GATT `180d`/`2a37`，**不是** FEE0 私有服务。
     *
     * 与 `subscribe` 的区别：
     *   - 用不同的 service（180d）
     *   - 返回退订函数（采完就停，避免一直占着通知通道）
     */
    async subscribeHeartRate(onNotify) {
      if (!currentDeviceId) throw new Error('尚未连接手环');

      const { HR_SERVICE_UUID, HR_MEASUREMENT_UUID } = await import('./hr-measurement');
      let unsubscribed = false;

      await ble.startNotifications(
        currentDeviceId,
        HR_SERVICE_UUID,
        HR_MEASUREMENT_UUID,
        (value) => {
          if (unsubscribed) return;
          onNotify(value);
        },
      );

      return () => {
        /*
         * 真正退订。
         *
         * 之前只翻 `unsubscribed` 标志位，通道其实还开着 ——
         * 后果是：手环持续推送 2a37（耗电），而且连点几次"测心率"
         * 会叠加多个订阅，回调被调用多次、样本数虚高。
         *
         * 现在优先调插件的 `stopNotifications`；
         * 老版本插件没有这个方法时退回标志位（行为同旧版）。
         */
        unsubscribed = true;

        const stop = ble.stopNotifications;
        if (typeof stop === 'function' && currentDeviceId) {
          stop.call(ble, currentDeviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID).catch(
            () => {
              /* 停止失败不影响主流程：标志位已挡住回调 */
            },
          );
        }
      };
    },

    async disconnect() {
      if (!currentDeviceId) return;
      try {
        await ble.disconnect(currentDeviceId);
      } finally {
        currentDeviceId = undefined;
      }
    },
  };
}

/**
 * 加载 BLE 插件。桌面浏览器会抛可操作错误，而不是 `undefined is not a function`。
 */
async function loadBleClient(): Promise<BleClientLike> {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.() !== true) {
    throw new Error(
      '蓝牙直连只能在手机 App 内使用（当前是普通浏览器）。\n' +
        '  两条替代路径：\n' +
        '   1) 用 Android 壳打开本页（Capacitor App），在手机上直连手环\n' +
        '   2) 在电脑上跑 sync-band.ps1，走 Gadgetbridge 导出 + 导入（离线兜底）',
    );
  }

  const mod = (await import('@capacitor-community/bluetooth-le')) as unknown as {
    BleClient: BleClientLike;
  };
  if (!mod?.BleClient) {
    throw new Error(
      '找不到 @capacitor-community/bluetooth-le 的原生实现。\n' +
        '  需要在 apps/mobile 里执行 `cap sync android` 让它注册到壳工程。',
    );
  }
  return mod.BleClient;
}

/**
 * 判断当前环境是否支持直连（给 UI 用，不抛异常）。
 */
export function isDirectBandAvailable(): { ok: boolean; reason?: string } {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.() !== true) {
    return { ok: false, reason: '需要在手机 App 内使用（浏览器不支持直连蓝牙）' };
  }
  return { ok: true };
}
