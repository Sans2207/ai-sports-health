/**
 * Web Push 订阅（规格 §3.8「通知」：训练 / 经期 / 喝水 / 点菜提醒）
 *
 * 关键设计：
 *  - VAPID 公钥从环境变量 `NEXT_PUBLIC_VAPID_PUBLIC_KEY` 读；**私钥只在服务端**。
 *  - 没有配置 VAPID 公钥时必须**优雅降级**：明确告诉用户「服务端未配置、无法开启」，
 *    绝不假装成功、绝不弹假通知。具体状态由 getPushCapability() 汇报给 UI。
 *  - 订阅需要 Service Worker + 安全上下文（https / localhost）。
 */

import { fetchJson } from '@/lib/utils';

/** 推送可用性快照（UI 据此决定按钮可用与提示文案） */
export interface PushCapability {
  /** 浏览器 / 环境是否支持 Web Push */
  supported: boolean;
  /** 通知权限；不支持时为 'unsupported' */
  permission: NotificationPermission | 'unsupported';
  /** 服务端是否配置了 VAPID 公钥 */
  configured: boolean;
  /** 服务端下发的公钥（未配置为 null） */
  publicKey: string | null;
}

export interface PushActionResult {
  ok: boolean;
  message: string;
  endpoint?: string;
}

/** 从服务端读 VAPID 公钥（未配置返回 null，不抛错） */
export async function getVapidPublicKey(): Promise<string | null> {
  try {
    const result = await fetchJson<{ data: { configured: boolean; publicKey: string | null } }>(
      '/api/push/vapid',
    );
    if ('error' in result) return null;
    return result.data.publicKey;
  } catch {
    return null;
  }
}

/** Base64URL → Uint8Array（PushManager 需要二进制 applicationServerKey） */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  // 显式用 ArrayBuffer 承载：PushManager 的 applicationServerKey 只接受 ArrayBuffer 视图
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** 汇总推送能力（UI 首次渲染时调用） */
export async function getPushCapability(): Promise<PushCapability> {
  if (typeof window === 'undefined') {
    return { supported: false, permission: 'unsupported', configured: false, publicKey: null };
  }

  const supported =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    window.isSecureContext;

  const permission: PushCapability['permission'] = 'Notification' in window ? Notification.permission : 'unsupported';
  const publicKey = await getVapidPublicKey();

  return { supported, permission, configured: Boolean(publicKey), publicKey };
}

/**
 * 确保有一个可用的 Service Worker 注册。
 * 正常情况下由 <OfflineRegister> 注册；这里兜底（用户显式点「开启推送」时才走到）。
 */
export async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

/** 当前已有的订阅（未订阅返回 null） */
export async function getExistingSubscription(): Promise<PushSubscription | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

/**
 * 开启推送：请求权限 → 订阅 → 上报服务端。
 * 任一环节不满足都返回 ok:false + 明确原因（不假装成功）。
 */
export async function registerForPush(): Promise<PushActionResult> {
  const capability = await getPushCapability();

  if (!capability.supported) {
    return {
      ok: false,
      message: '当前环境不支持推送',
    };
  }

  if (!capability.configured || !capability.publicKey) {
    return {
      ok: false,
      message: '服务端未配置推送密钥，暂时无法开启推送',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      message: '通知权限未授予',
    };
  }

  try {
    const registration = await ensureServiceWorker();
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(capability.publicKey),
      }));

    const result = await fetchJson<{ data: { message: string } }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });

    if ('error' in result) {
      return { ok: false, message: `订阅已建立，但保存到服务端失败：${result.error.message}` };
    }

    return { ok: true, message: '推送已开启', endpoint: subscription.endpoint };
  } catch (error) {
    const detail = error instanceof Error ? error.message : '未知错误';
    return { ok: false, message: `开启推送失败：${detail}` };
  }
}

/** 关闭推送：取消本地订阅 + 让服务端删掉这条记录 */
export async function unregisterPush(): Promise<PushActionResult> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return { ok: true, message: '没有可取消的订阅' };
  }

  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  if (!subscription) return { ok: true, message: '没有订阅' };

  const endpoint = subscription.endpoint;
  await subscription.unsubscribe().catch(() => undefined);

  // 通知服务端清理（过渡方案：JSON 文件，见 route.ts 注释）
  await fetchJson<{ data: { message: string } }>(
    `/api/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`,
    { method: 'DELETE' },
  ).catch(() => undefined);

  return { ok: true, message: '已关闭推送。' };
}
