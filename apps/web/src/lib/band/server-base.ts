/**
 * 「数据服务器地址」本机偏好（方案 B 的过渡件）。
 *
 * 本地打包的 App 里没有 Next 的 `/api/*`（那些在自托管后端上），所以凡是需要
 * 「入库 / 读库 / 服务器侧统计」的请求，都要先拿到后端基址。规则：
 *
 * - 默认空字符串 = **离线模式**：测试/蓝牙/报告全部照常，只是不往服务器写数据；
 * - 用户在设置里填了基址（例如 `http://192.168.1.3:3100` 或以后部署的
 *   `https://health.example.com`）才发请求；
 * - 只存 `localStorage`，不写死进包，换地址不用重装 APK。
 *
 * 为什么单独一个文件：会被 `phone-relay.ts` / `one-click-test.ts` / 本地 App 的设置页
 * 同时引用，放这里避免循环依赖。零 React、零 Node，`node --test` 可直接 import。
 */

const KEY = 'ash.server.base';

/** 归一化服务器基址：去首尾空白与末尾斜杠；非法（非 http/https）返回空串 */
export function normalizeServerBase(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim().replace(/\/+$/, '');
  if (!value) return '';
  if (!/^https?:\/\/[^\s/]+/i.test(value)) return '';
  return value;
}

/** 读本机保存的服务器基址；没有/非法返回空串（= 离线模式） */
export function getServerBase(): string {
  if (typeof window === 'undefined') return '';
  try {
    return normalizeServerBase(window.localStorage.getItem(KEY));
  } catch {
    return '';
  }
}

/** 保存服务器基址；传空串 = 切回离线模式。返回生效值（已归一化） */
export function setServerBase(raw: unknown): string {
  const value = normalizeServerBase(raw);
  if (typeof window !== 'undefined') {
    try {
      if (value) window.localStorage.setItem(KEY, value);
      else window.localStorage.removeItem(KEY);
    } catch {
      /* 隐私模式/配额满：本次仍返回归一化值，只是记不住 */
    }
  }
  return value;
}

/**
 * 拼 API 地址：有服务器基址 → `base + path`；没有 → 原样返回 path
 * （在 Next 网页端保持同源相对路径，行为不变）。
 */
export function apiUrl(path: string): string {
  const base = getServerBase();
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${suffix}` : suffix;
}

/** 是否处于「有后端」模式（否则调用方应走离线路径，而不是天天报错） */
export function hasServer(): boolean {
  return getServerBase() !== '';
}
