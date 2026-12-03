'use client';

/**
 * 手环连接配置的本地持久化 + 一键连接。
 *
 * 为什么要持久化：小米协议（xiaomi-ble / spp）握手必须带 authkey 与设备地址，
 * 而设备桥**自己不落盘任何配置**（authkey 只在内存里用完即弃）。
 * 所以「下次点一下就重连」这件事只能由浏览器记住——存 localStorage，
 * 不上传、不入库（与「手环数据不出本机」的取向一致）。
 *
 * 只有一份配置（KEY 唯一）：用户在 `/band` 填的那套就是「一键连接」要用的那套。
 */

import { bandStore, connectBand } from './store';

export type BandMode = 'mock' | 'ble-hrs' | 'xiaomi-ble' | 'spp';

/** 模式显示名（`/band` 的下拉与首页/运动页的一键连接共用一套，避免两处各写一份） */
export const BAND_MODE_LABELS: Record<BandMode, string> = {
  mock: '模拟手环',
  'ble-hrs': '心率广播（A）',
  'xiaomi-ble': '小米协议·BLE（B）',
  spp: '小米协议·串口（B）',
};

export interface BandConnectionConfig {
  mode: BandMode;
  /** BLE 模式的设备 MAC */
  address?: string;
  /** SPP 模式串口名（如 COM7） */
  port?: string;
  /** 小米协议 authkey（32 位十六进制） */
  authKey?: string;
}

const KEY = 'ash.band.connection';

const MODES: BandMode[] = ['mock', 'ble-hrs', 'xiaomi-ble', 'spp'];

function clean(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function loadBandConfig(): BandConnectionConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BandConnectionConfig>;
    const mode = parsed?.mode as BandMode | undefined;
    if (!mode || !MODES.includes(mode)) return null;
    return {
      mode,
      address: clean(parsed.address),
      port: clean(parsed.port),
      authKey: clean(parsed.authKey),
    };
  } catch {
    return null;
  }
}

export function saveBandConfig(config: BandConnectionConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(config));
  } catch {
    /* 隐私模式 / 配额满：记不住就下次再填，不影响本次连接 */
  }
}

/* ------------------------------------------------------------------ */
/* 手机中继（②a 心率广播）的本地偏好                                     */
/* ------------------------------------------------------------------ */

/**
 * 中继偏好单独一个 key（`ash.band.relay`），**不塞进上面那份连接配置**：
 * 上面那份的不变量是「只有一套、只服务于一键连接的设备桥」，字段校验也按 mode 走；
 * 中继的 deviceId / 令牌 / 上报地址跟那套是两回事，混在一起会让 loadBandConfig 的
 * 「mode 不合法就整体作废」把中继配置一起清掉。
 *
 * 同样只落 localStorage：`bridgeToken` 是 `x-bridge-token` 的明文，
 * 沿用本文件既有约定——密钥不进仓库、不进日志、只留在本机（见规格 §10.3）。
 */
const RELAY_KEY = 'ash.band.relay';

/** 入库用的 deviceId 默认值（与设备桥同一个设备口径，见 .env 的 BRIDGE_DEVICE_ID） */
export const RELAY_DEVICE_ID_DEFAULT = 'xiaomi-band-11';

export interface RelayPrefs {
  /** POST /api/health/stream 的 deviceId */
  deviceId: string;
  /** 扫描时按名称前缀过滤（空 = 不过滤，把扫到的都列出来当广播探针） */
  namePrefix: string;
  /** 只列出了广播 0x180D 的设备（关掉它才能看出"手环到底有没有在广播心率"） */
  onlyHeartRateService: boolean;
  /** x-bridge-token：用户在界面里填一次，之后从本机偏好读；**绝不留进源码/日志** */
  bridgeToken: string;
  /** 上报基址（如 http://192.168.1.5:3100）；留空=用壳当前加载的 origin */
  ingestBase: string;
}

export const RELAY_PREFS_DEFAULT: RelayPrefs = {
  deviceId: RELAY_DEVICE_ID_DEFAULT,
  namePrefix: '',
  onlyHeartRateService: false,
  bridgeToken: '',
  ingestBase: '',
};

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() || fallback : fallback;
}

export function loadRelayPrefs(): RelayPrefs {
  if (typeof window === 'undefined') return { ...RELAY_PREFS_DEFAULT };
  try {
    const raw = window.localStorage.getItem(RELAY_KEY);
    if (!raw) return { ...RELAY_PREFS_DEFAULT };
    const parsed = JSON.parse(raw) as Partial<RelayPrefs>;
    return {
      deviceId: str(parsed.deviceId, RELAY_PREFS_DEFAULT.deviceId).slice(0, 64),
      namePrefix: str(parsed.namePrefix, ''),
      onlyHeartRateService: parsed.onlyHeartRateService === true,
      bridgeToken: str(parsed.bridgeToken, ''),
      ingestBase: str(parsed.ingestBase, ''),
    };
  } catch {
    return { ...RELAY_PREFS_DEFAULT };
  }
}

/** 局部更新（界面每次只交改动的字段）；写失败与 saveBandConfig 同样的处理：记不住就下次再填 */
export function saveRelayPrefs(patch: Partial<RelayPrefs>): RelayPrefs {
  const next: RelayPrefs = { ...loadRelayPrefs(), ...patch };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RELAY_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式 / 配额满 */
    }
  }
  return next;
}

/**
 * 一键连接（首页/运动页的「设备」卡用）。
 *
 * 复用上次在 `/band` 保存的配置；**从没配过就不硬猜**——把可执行的下一步写进
 * `bandStore.error`（全站唯一的错误出口），让界面直接把它显示出来，
 * 而不是用 mock 假装连上了真手环。
 */
export async function connectBandWithSavedConfig(): Promise<void> {
  const config = loadBandConfig();
  if (!config) {
    bandStore.update((p) => ({
      ...p,
      error: '还没配置过手环连接：先到「手环」页填一次（模式 / 地址 / authkey），之后这里就能一键连',
    }));
    return;
  }
  await connectBand(config.mode, {
    address: config.address,
    port: config.port,
    authKey: config.authKey,
  });
}
