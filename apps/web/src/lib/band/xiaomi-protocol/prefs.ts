/**
 * 小米私有协议的本机偏好（`ash.band.xiaomi`）。
 *
 * **authKey 只存本机 localStorage**：不上传、不入库、不进日志、不进诊断包。
 * 与 `connection.ts` 的 `ash.band.connection` 是两份独立 key：
 * 那份服务的是 PC 设备桥的一键连接；这份服务的是手机 App 自己连手环，
 * 混在一起会被 `loadBandConfig` 的「mode 不合法就整体作废」误清。
 *
 * 零依赖（不碰 React / Capacitor），读写都自己 try/catch：隐私模式/配额满时
 * 记不住就下次再填，绝不影响本次连接。
 */

export interface XiaomiPrefs {
  /** 32 位十六进制 authkey（小米运动健康日志里的 token）；**只在本机、绝不外传** */
  authKey?: string;
  /** 上次连接/扫描选中的设备 id（Android 上是 MAC） */
  deviceId?: string;
  /** 设备名（界面显示用；空则不显示） */
  deviceName?: string;
  /**
   * 本地绑定时用的本机用户标识（只存本机；发给设备的是它的 MD5）。
   * 必须**稳定**：设备侧用它识别"同一个账号"，每次变会被当成新用户。
   */
  bindUserId?: string;
  /** 本地绑定用的本机手机标识（参与 app_device_id = MD5(phoneId+MAC+userId)），只存本机 */
  bindPhoneId?: string;
}

/** localStorage key（沿用 `ash.` 前缀约定，见 connection.ts） */
export const XIAOMI_PREFS_KEY = 'ash.band.xiaomi';

export const XIAOMI_PREFS_DEFAULT: XiaomiPrefs = {};

interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** 取全局 localStorage；SSR/Node/被禁用时返回 null（走 globalThis 是为了测试能桩它） */
function store(): Store | null {
  if (typeof window === 'undefined') return null;
  const candidate = (globalThis as { localStorage?: unknown }).localStorage as Store | undefined;
  if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
    return null;
  }
  return candidate;
}

function clean(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 读本机偏好（读不到/坏了都回默认；不抛） */
export function loadXiaomiPrefs(): XiaomiPrefs {
  const ls = store();
  if (!ls) return { ...XIAOMI_PREFS_DEFAULT };
  try {
    const raw = ls.getItem(XIAOMI_PREFS_KEY);
    if (!raw) return { ...XIAOMI_PREFS_DEFAULT };
    const parsed = JSON.parse(raw) as Partial<XiaomiPrefs>;
    const prefs: XiaomiPrefs = {};
    const authKey = clean(parsed.authKey);
    const deviceId = clean(parsed.deviceId);
    const deviceName = clean(parsed.deviceName);
    const bindUserId = clean(parsed.bindUserId);
    const bindPhoneId = clean(parsed.bindPhoneId);
    if (authKey) prefs.authKey = authKey;
    if (deviceId) prefs.deviceId = deviceId;
    if (deviceName) prefs.deviceName = deviceName;
    if (bindUserId) prefs.bindUserId = bindUserId;
    if (bindPhoneId) prefs.bindPhoneId = bindPhoneId;
    return prefs;
  } catch {
    return { ...XIAOMI_PREFS_DEFAULT };
  }
}

/**
 * 局部更新（界面每次只交改动的字段）。传空串/undefined = 删掉该字段。
 * 写失败与 connection.ts 同一处理：记不住就下次再填。
 */
export function saveXiaomiPrefs(patch: Partial<XiaomiPrefs>): XiaomiPrefs {
  const merged: XiaomiPrefs = { ...loadXiaomiPrefs() };
  for (const key of ['authKey', 'deviceId', 'deviceName', 'bindUserId', 'bindPhoneId'] as const) {
    if (!(key in patch)) continue;
    const value = clean(patch[key]);
    if (value) merged[key] = value;
    else delete merged[key];
  }
  const ls = store();
  if (ls) {
    try {
      ls.setItem(XIAOMI_PREFS_KEY, JSON.stringify(merged));
    } catch {
      /* 隐私模式 / 配额满：记不住不影响本次连接 */
    }
  }
  return merged;
}

/** 填没填 authKey（界面/诊断包只该看到这个布尔，永远不要渲染值） */
export function hasXiaomiAuthKey(prefs: XiaomiPrefs = loadXiaomiPrefs()): boolean {
  return typeof prefs.authKey === 'string' && prefs.authKey.trim().length > 0;
}

/**
 * 快照里给界面的偏好摘要：**不含 authKey 明文**（界面只用 `authKeySet` 显示"已保存"）。
 * 输入框的草稿值由 UI 自己持有，保存时走 `savePrefs`，回显永远不是完整值。
 */
export interface XiaomiPrefsSummary {
  authKeySet: boolean;
  deviceId?: string;
  deviceName?: string;
}

export function summarizeXiaomiPrefs(prefs: XiaomiPrefs = loadXiaomiPrefs()): XiaomiPrefsSummary {
  const summary: XiaomiPrefsSummary = { authKeySet: hasXiaomiAuthKey(prefs) };
  if (prefs.deviceId) summary.deviceId = prefs.deviceId;
  if (prefs.deviceName) summary.deviceName = prefs.deviceName;
  return summary;
}
