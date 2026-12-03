/**
 * 手环实时状态 store（lib/logic/store.ts 统一约定的第一个消费者）。
 *
 * 数据链路：设备桥（services/device-bridge，本机 :8790）──SSE──> 这里 ──> 手环页。
 * 入库不经过浏览器：设备桥按批直接 POST /api/health/stream（服务端到服务端）。
 *
 * EventSource 的监听绑在 onActive 里：只有页面在用 store 时才连接；
 * 断线由浏览器自动重连，重连成功时补拉一次 /status。
 */
'use client';

import { createStore } from '@/lib/logic/store';
import {
  liveEnergyTracker,
  loadLiveEnergyProfile,
  type LiveEnergySnapshot,
} from './live-energy.ts';

export const BRIDGE_BASE = (process.env.NEXT_PUBLIC_DEVICE_BRIDGE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');

export interface HrPoint {
  ts: number;
  hr: number;
}

export interface BasicData {
  steps: number;
  calories: number;
  distance?: number;
  heartRate?: number;
  intensity?: number;
  validStand?: number;
}

export interface BandState {
  bridgeReachable: boolean | null;
  sseReady: boolean;
  state: string;
  mode: string | null;
  label: string | null;
  lastHr: number | null;
  hrHistory: HrPoint[];
  lastBasic: (BasicData & { ts: number }) | null;
  log: string[];
  connecting: boolean;
  error: string | null;
  /** 训练中的实时能量累计；未开始或拿不到个体参数时为 null */
  energy: LiveEnergySnapshot | null;
  /** 个体参数是否已就绪（决定能量卡是显示数字还是显示原因） */
  energyReady: boolean;
}

const INITIAL: BandState = {
  bridgeReachable: null,
  sseReady: false,
  state: 'idle',
  mode: null,
  label: null,
  lastHr: null,
  hrHistory: [],
  lastBasic: null,
  log: [],
  connecting: false,
  error: null,
  energy: null,
  energyReady: false,
};

const HISTORY_MAX = 60;

/**
 * 实时能量跟踪器（单例，定义在 live-energy.ts）。
 * 模块级单例意味着 SSE 断开重连不会中断累计——心率按时间戳积分，
 * 断档时长会被 core 的 maxGapS 剪掉，而不是凭空补一段消耗。
 */
export { liveEnergyTracker };

export const bandStore = createStore<BandState>(INITIAL, {
  onActive: (store) => {
    let closed = false;
    let es: EventSource | null = null;

    const applyStatus = (snap: Record<string, unknown>) => {
      const prevState = store.get().state;
      store.update((prev) => ({
        ...prev,
        bridgeReachable: true,
        state: String(snap.state ?? prev.state),
        mode: (snap.mode as string | null) ?? null,
        label: (snap.label as string | null) ?? null,
        lastHr: typeof snap.lastHr === 'number' ? snap.lastHr : prev.lastHr,
        hrHistory: Array.isArray(snap.hrHistory) ? (snap.hrHistory as HrPoint[]) : prev.hrHistory,
        lastBasic: (snap.lastBasic as BandState['lastBasic']) ?? prev.lastBasic,
        log: Array.isArray(snap.log) ? (snap.log as string[]) : prev.log,
      }));

      // 连接就绪 → 开始一段新的实时累计
      if (prevState !== 'ready' && store.get().state === 'ready') {
        startEnergy();
      }
      // 断开 → 落地最终值并停掉 tracker（重连时重新开始一段）
      if (prevState === 'ready' && store.get().state !== 'ready') {
        stopEnergy();
      }
    };

    /** 拉个体参数并开始实时累计。拿不到参数时能量卡显示原因，不影响其他功能 */
    let energyLoading = false;
    async function startEnergy(): Promise<void> {
      if (energyLoading) return;
      energyLoading = true;
      try {
        if (!store.get().energyReady) {
          const profile = await loadLiveEnergyProfile('strength_training');
          if (profile) {
            liveEnergyTracker.setProfile(profile);
            store.update((p) => ({ ...p, energyReady: true }));
          }
        }
        liveEnergyTracker.start();
      } finally {
        energyLoading = false;
      }
    }

    function stopEnergy(): void {
      const final = liveEnergyTracker.stop();
      if (final) store.update((p) => ({ ...p, energy: final }));
    }

    const open = () => {
      if (closed) return;
      es = new EventSource(`${BRIDGE_BASE}/events`);
      es.addEventListener('open', () => store.update((p) => ({ ...p, sseReady: true })));
      es.addEventListener('status', (ev) => {
        try {
          applyStatus(JSON.parse((ev as MessageEvent).data) as Record<string, unknown>);
        } catch {
          /* 忽略坏帧 */
        }
      });
      es.addEventListener('hr', (ev) => {
        try {
          const { hr, ts } = JSON.parse((ev as MessageEvent).data) as HrPoint;
          // 心率样本同时驱动两件事：曲线 + 实时能量积分。
          // 积分是纯函数，失败也不该让曲线断掉，所以单独兜底。
          try {
            if (liveEnergyTracker.active) {
              liveEnergyTracker.push(hr, ts);
              const snap = liveEnergyTracker.snapshot(ts);
              if (snap && snap.elapsedS > 0) store.update((p) => ({ ...p, energy: snap }));
            }
          } catch {
            /* 能量累计失败不影响心率曲线 */
          }
          store.update((prev) => {
            const hist = [...prev.hrHistory, { ts, hr }];
            if (hist.length > HISTORY_MAX) hist.splice(0, hist.length - HISTORY_MAX);
            return { ...prev, lastHr: hr, hrHistory: hist };
          });
        } catch {
          /* 忽略坏帧 */
        }
      });
      es.addEventListener('basic', (ev) => {
        try {
          const { data, ts } = JSON.parse((ev as MessageEvent).data) as { data: BasicData; ts: number };
          store.update((prev) => ({ ...prev, lastBasic: { ...data, ts } }));
        } catch {
          /* 忽略坏帧 */
        }
      });
      es.onerror = () => {
        // EventSource 会自动重连；这里只把「可达性」标出来，供 UI 显示离线
        store.update((p) => ({ ...p, sseReady: false, bridgeReachable: false }));
      };
      void refreshStatus();
    };

    async function refreshStatus(): Promise<void> {
      try {
        const res = await fetch(`${BRIDGE_BASE}/status`, { signal: AbortSignal.timeout(4000) });
        if (res.ok) applyStatus((await res.json()) as Record<string, unknown>);
      } catch {
        store.update((p) => ({ ...p, bridgeReachable: false }));
      }
    }

    open();
    return () => {
      closed = true;
      es?.close();
    };
  },
});

/** 发起连接（失败信息落到 store.error，页面直接渲染） */
export async function connectBand(
  mode: 'mock' | 'ble-hrs' | 'xiaomi-ble' | 'spp',
  params: Record<string, string | undefined>,
): Promise<void> {
  bandStore.update((p) => ({ ...p, connecting: true, error: null }));
  try {
    const res = await fetch(`${BRIDGE_BASE}/connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode, ...params }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  } catch (err) {
    bandStore.update((p) => ({
      ...p,
      error: err instanceof Error ? err.message : String(err),
    }));
  } finally {
    bandStore.update((p) => ({ ...p, connecting: false }));
  }
}

export async function disconnectBand(): Promise<void> {
  try {
    await fetch(`${BRIDGE_BASE}/disconnect`, { method: 'POST', signal: AbortSignal.timeout(10_000) });
  } catch {
    /* 桥不在就等于断了 */
  }
}
