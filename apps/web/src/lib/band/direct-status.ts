/**
 * 手环 7 直连的**对外状态**。
 *
 * ## 为什么需要这个独立 store
 *
 * App 顶部那个徽标原来读的是 `xiaomiStore.state` —— 那是**手环 8/9/10/11**
 * （wear v2 协议）的连接状态。而用户的手环 7 走的是完全另一条链路
 * （FEE0 + ECDH + Huami 活动数据），跟那个 store 一点关系都没有。
 *
 * 后果很直接：手环 7 明明同步成功了、数据也进库了，顶部却一直显示「未连接」。
 * 这种"界面在说反话"的坏处比没显示更大 —— 用户会以为功能坏了。
 *
 * 所以给直连链路单独开一个 store：卡片往里写，App 外壳从里读。
 * 两者通过它解耦，不需要把状态一层层往上提。
 */
'use client';

import { createStore } from '@/lib/logic/store';

export interface DirectStatus {
  /** 正在同步 */
  running: boolean;
  /** 最近一次**成功**同步的时刻（失败不更新） */
  lastOkAt: number | null;
  /** 最近一次成功同步入库了多少条 */
  lastUploaded: number | null;
  /** 最近一次失败的原因（成功后清空） */
  lastError: string | null;
}

const INITIAL: DirectStatus = {
  running: false,
  lastOkAt: null,
  lastUploaded: null,
  lastError: null,
};

/**
 * 上次成功同步的信息落到 localStorage。
 *
 * ## 为什么必须持久化（真机才暴露的坑）
 *
 * 这个 store 是内存的，App 进程一结束就归零。结果：明明十分钟前刚同步成功、
 * 数据也都入库了，**杀掉 App 再打开，顶部徽标却写「未同步」** ——
 * 用户会以为同步白做了，于是又点一次，白等 30 秒。
 *
 * 只存"上次成功"这一类**结论性**信息，不存 running / lastError：
 *  - `running` 是瞬时态，存下来会变成"永远转圈"
 *  - 上次的失败原因跨重启没什么用：真没同步成功时，按 `lastOkAt` 算出来
 *    本来就是「未同步 / 待同步」，已经足够表达，不必把错误串也留着
 */
const PERSIST_KEY = 'ash.band.direct.lastOk';

interface Persisted {
  at: number;
  uploaded: number | null;
}

function loadPersisted(): Pick<DirectStatus, 'lastOkAt' | 'lastUploaded'> {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return { lastOkAt: null, lastUploaded: null };
    const p = JSON.parse(raw) as Partial<Persisted>;
    return {
      lastOkAt: typeof p.at === 'number' ? p.at : null,
      lastUploaded: typeof p.uploaded === 'number' ? p.uploaded : null,
    };
  } catch {
    return { lastOkAt: null, lastUploaded: null };
  }
}

function savePersisted(at: number, uploaded: number | null): void {
  try {
    localStorage.setItem(PERSIST_KEY, JSON.stringify({ at, uploaded } satisfies Persisted));
  } catch {
    /* localStorage 不可用：只丢"重启后的这个提示"，不影响同步本身 */
  }
}

export const directStatusStore = createStore<DirectStatus>({
  ...INITIAL,
  ...(typeof localStorage === 'undefined' ? {} : loadPersisted()),
});

/** 开始一轮同步 */
export function markDirectRunning(): void {
  directStatusStore.update((p) => ({ ...p, running: true }));
}

/** 一轮同步成功收尾 */
export function markDirectOk(uploaded: number): void {
  const at = Date.now();
  savePersisted(at, uploaded);
  directStatusStore.update(() => ({
    running: false,
    lastOkAt: at,
    lastUploaded: uploaded,
    lastError: null,
  }));
}

/**
 * 读上次成功同步的记录（同步、零网络）。
 *
 * 给「手环直连」卡首屏用：重启 App 后按钮不该还写「一键同步手环」，
 * 那会让人以为从来没同步过。
 */
export function lastSynced(): { at: number | null; uploaded: number | null } {
  if (typeof localStorage === 'undefined') return { at: null, uploaded: null };
  const p = loadPersisted();
  return { at: p.lastOkAt, uploaded: p.lastUploaded };
}

/** 一轮同步失败收尾 */
export function markDirectFailed(reason: string): void {
  directStatusStore.update((p) => ({ ...p, running: false, lastError: reason }));
}

/**
 * 顶部徽标该显示什么。
 *
 * 判据刻意做得宽松：只要**成功同步过**就认为"已连接"。
 *
 * 为什么不是"当前 BLE 是否连着"：我们每次同步都是连上—干活—断开
 * （见 band-direct-card 里的说明），断开是**正常状态**，不是掉线。
 * 如果按"当前是否连着"来判断，同步一结束徽标立刻变回「未连接」，
 * 又回到"界面说反话"的老问题。
 *
 * 超过 30 分钟没同步成功，才降级成「待同步」—— 那才是有意义的信号。
 */
export function directBadgeOf(s: DirectStatus): {
  tone: 'intake' | 'neutral' | 'kcal';
  text: string;
} {
  if (s.running) return { tone: 'neutral', text: '同步中…' };
  if (s.lastError && !s.lastOkAt) return { tone: 'kcal', text: '同步失败' };
  if (s.lastOkAt === null) return { tone: 'neutral', text: '未同步' };
  const age = Date.now() - s.lastOkAt;
  if (age > 30 * 60_000) return { tone: 'kcal', text: '待同步' };
  return { tone: 'intake', text: '已同步' };
}