/**
 * 小米私有 GATT 的"按关键字挑特征"（纯函数，可单测）。
 *
 * 从 services/device-bridge/src/transports/xiaomi-gatt.ts 原样搬进共享包：
 * 手机 App（Capacitor WebView）与 PC 设备桥要给同一只手环挑同一对特征，
 * 两份实现迟早会漂移，所以选择逻辑只留一份。**语义未改**（搬运无损由
 * test/gatt.test.ts 钉住；device-bridge 那份只剩薄壳 re-export）。
 *
 * 两套证据，缺一不可：
 * 1) AstroBox-NG `modules/bluetooth/src/stdimp.rs`：对 128 位 UUID 做**子串包含**
 *    （service 找 `fe95`，写找 `005f`，通知找 `005e`），不对全 UUID 做等值比较；
 * 2) 交接文档 §14.1（本地 APK 逆向，2026-10-17）：小米运动健康对手环 11 用的是
 *    经典小米家族 `FEE0`（写 `FF01`、通知/认证 `FF0C`），dex 里**没有 fe95**。
 *    同一服务里关键字对不上时，退化为"该服务里任意 writable 当写、任意
 *    notifiable 当通知"（§14.1 原文）——不同固件/机型把角色放在别的特征上。
 *
 * 因此默认按 **fee0 → fe95** 的顺序尝试；显式 opts.serviceUuid / writeCharUuid /
 * notifyCharUuid 永远最高优先（固件差异时的逃生口，见 /connect 参数）。
 */

export interface GattCandidate {
  service: string;
  uuid: string;
  writable: boolean;
  notifiable: boolean;
}

/** 命中的家族：显式 serviceUuid 无法识别时记为 'explicit'，特征按任一可写/可通知退化 */
export type XiaomiGattFamily = 'fee0' | 'fe95' | 'explicit';

export interface XiaomiGattPick {
  service: string;
  /** 主机 → 设备 */
  write: string;
  /** 设备 → 主机（notify） */
  notify: string;
  /** 本次命中的家族，供传输层打日志/排错 */
  family: XiaomiGattFamily;
}

/** AstroBox 对齐的 16 位关键字（保留原导出名：既有测试钉住了它） */
export const XIAOMI_BLE_KEY = { service: 'fe95', write: '005f', notify: '005e' } as const;

/** 交接 §14.1：小米运动健康 / 手环 11 实测使用的经典家族 */
export const XIAOMI_FEE0_KEY = { service: 'fee0', write: 'ff01', notify: 'ff0c' } as const;

const norm = (s: string): string => s.toLowerCase().replace(/-/g, '');

/** 默认尝试顺序：fee0 优先，fe95 兜底 */
const DEFAULT_FAMILIES = [
  { family: 'fee0' as const, keys: XIAOMI_FEE0_KEY },
  { family: 'fe95' as const, keys: XIAOMI_BLE_KEY },
];

interface FamilyKeys {
  family: XiaomiGattFamily;
  write?: string;
  notify?: string;
}

export function pickXiaomiGatt(
  candidates: GattCandidate[],
  opts: { serviceUuid?: string; writeCharUuid?: string; notifyCharUuid?: string } = {},
): XiaomiGattPick {
  const has = (uuid: string, key: string): boolean => norm(uuid).includes(norm(key));

  // ---- 1. 选服务：显式参数 > fee0 > fe95 ----
  let service: GattCandidate | undefined;
  let family: FamilyKeys;

  if (opts.serviceUuid) {
    service = candidates.find((c) => has(c.service, opts.serviceUuid!));
    if (!service) {
      throw new Error(
        `没有服务匹配 ${opts.serviceUuid}；请核对扫描日志，或在参数里显式给 serviceUuid（扫描日志里有全部服务/特征）`,
      );
    }
    if (has(service.service, XIAOMI_FEE0_KEY.service)) {
      family = { family: 'fee0', write: XIAOMI_FEE0_KEY.write, notify: XIAOMI_FEE0_KEY.notify };
    } else if (has(service.service, XIAOMI_BLE_KEY.service)) {
      family = { family: 'fe95', write: XIAOMI_BLE_KEY.write, notify: XIAOMI_BLE_KEY.notify };
    } else {
      // 显式指定了未知服务：关键字无从判断，角色走"任意可写/可通知"退化
      family = { family: 'explicit' };
    }
  } else {
    const hit = DEFAULT_FAMILIES.map((f) => ({
      f,
      svc: candidates.find((c) => has(c.service, f.keys.service)),
    })).find((x) => x.svc);
    if (!hit || !hit.svc) {
      throw new Error(
        '没有发现小米私有服务（UUID 含 fee0 或 fe95）；确认手环在广播；' +
          '若手环屏幕显示二维码/「正在配对」，说明它处于未绑定状态，先在小米运动健康里重新绑定' +
          '（绑定后 authkey 会变，要重取）；也可以在参数里显式给 serviceUuid（可选值见扫描日志）',
      );
    }
    service = hit.svc;
    family = { family: hit.f.family, write: hit.f.keys.write, notify: hit.f.keys.notify };
  }

  const inService = candidates.filter((c) => c.service === service!.service);

  const write = pickChar('write', inService, family, opts.writeCharUuid);
  let notify = pickChar('notify', inService, family, opts.notifyCharUuid);

  // 同一个特征不能既当"主机→设备"又当"设备→主机"：小米家族里关键字命中的写/通知
  // 从来是两个不同特征。fee0 / 显式未知家族在关键字对不上时会各自退化成 `pool[0]`，
  // 于是两边可能落到同一个特征上（真机 2026-10-17：手环 7 的 fee0 里 `00002a2b`
  // 同时被当成写和通知——那种组合写出去的帧不可能被正确接收，报告却会显示"连不上"）。
  // 有替代就换成另一个可通知特征（纯 notify 优先，其次任意其它可通知的）。
  if (notify.uuid === write.uuid) {
    const pureNotify = inService.find((c) => c.notifiable && !c.writable && c.uuid !== write.uuid);
    const otherNotify = inService.find((c) => c.notifiable && c.uuid !== write.uuid);
    const alternative = pureNotify ?? otherNotify;
    if (alternative) notify = alternative;
  }

  return { service: service.service, write: write.uuid, notify: notify.uuid, family: family.family };
}

/**
 * 在同一个服务里挑写/通知特征：
 * - 显式 UUID 最高优先（必须同时满足该角色属性；不满足就报错，不猜）；
 * - 家族关键字命中优先；
 * - fee0 / 未知家族关键字对不上时退化为该服务里任意 writable / notifiable（§14.1）。
 */
function pickChar(
  role: 'write' | 'notify',
  inService: GattCandidate[],
  family: FamilyKeys,
  explicitUuid: string | undefined,
): GattCandidate {
  const writable = role === 'write';
  const has = (uuid: string, key: string): boolean => norm(uuid).includes(norm(key));
  const label = writable ? '可写特征' : '通知特征';
  const pool = inService.filter((c) => (writable ? c.writable : c.notifiable));

  if (explicitUuid) {
    const hit = pool.find((c) => has(c.uuid, explicitUuid));
    if (!hit) {
      throw new Error(
        `服务 ${inService[0]?.service ?? '(未知)'} 下没有匹配 ${explicitUuid} 的${label}；` +
          `核对扫描日志里的 [W]/[N] 标记，或不再传该参数让关键字自动挑`,
      );
    }
    return hit;
  }

  const keyword = writable ? family.write : family.notify;
  if (keyword) {
    const hit = pool.find((c) => has(c.uuid, keyword));
    if (hit) return hit;
  }

  const allowFallback = family.family === 'fee0' || family.family === 'explicit';
  if (allowFallback) {
    const any = pool[0];
    if (any) return any; // §14.1：fee0 服务里关键字对不上，退化为任意可写/可通知
  }

  const service = inService[0]?.service ?? '(未知)';
  throw new Error(
    `服务 ${service} 下没有${label}` +
      `（${family.family} 家族${keyword ? `，UUID 含 ${keyword}` : ''}）；` +
      `核对扫描日志，或在参数里显式给 ${writable ? 'writeCharUuid' : 'notifyCharUuid'}`,
  );
}
