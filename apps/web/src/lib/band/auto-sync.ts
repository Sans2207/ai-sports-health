/**
 * 分钟级自动同步调度器
 *
 * ## 为什么单独成一个模块
 *
 * "每分钟自动去手环拉一次数据"看着就是个 `setInterval`，但在**手机上**跑
 * 有一堆必须处理的现实约束，塞进 React 组件里必然失控：
 *
 * 1. **手环是单链路**：上一次同步还没结束就启动下一次，会撞上「已被占用」。
 *    必须串行化 —— 上一轮没跑完，这一轮直接跳过（而不是排队堆积）。
 * 2. **页面不可见时要停**：WebView 进后台后 BLE 会被系统挂起，
 *    定时器空转只会刷一堆失败日志。用 visibility 事件暂停/恢复。
 * 3. **失败要退避**：手环没戴、被小米运动健康抢走、蓝牙关了……
 *    连续失败还死磕只会耗电。失败后按指数退避，最长 30 分钟。
 * 4. **单次失败不能停掉整个循环**：这是"自动"和"手动"最大的区别 ——
 *    手动失败用户会重试，自动失败必须自己扛过去。
 *
 * 这些逻辑单独放，才能用假定时器在 Node 里测（不依赖真机/浏览器）。
 */

/** 调度器配置 */
export interface AutoSyncConfig {
  /** 同步间隔（毫秒），默认 60_000 = 1 分钟 */
  intervalMs?: number;
  /**
   * 连续失败后的最大退避间隔（毫秒），默认 30 分钟。
   *
   * 退避策略：第 n 次连续失败后等 `min(intervalMs * 2^n, maxBackoffMs)`。
   * 成功一次就重置。
   */
  maxBackoffMs?: number;
  /**
   * 页面隐藏时是否暂停。默认 true。
   *
   * Capacitor 的 WebView 进后台后 BLE 会被系统挂起，
   * 定时轮询没有意义，还会刷一堆假失败。
   */
  pauseWhenHidden?: boolean;
}

/** 调度器对外的回调 */
export interface AutoSyncCallbacks {
  /** 执行一次同步。抛错 = 失败（会触发退避） */
  runOnce: () => Promise<void>;
  /** 状态变化时通知 UI（显示"上次同步 / 下次同步 / 连续失败次数"） */
  onStateChange?: (state: AutoSyncState) => void;
  /** 需要读页面可见性时注入（测试里可以传假实现） */
  isHidden?: () => boolean;
  /** 订阅可见性变化；返回取消订阅函数 */
  onVisibilityChange?: (cb: () => void) => () => void;
}

/** 调度器状态（供 UI 展示） */
export interface AutoSyncState {
  /** 是否正在运行循环 */
  running: boolean;
  /** 上次同步开始时刻 */
  lastRunAt: Date | null;
  /** 上次同步是否成功 */
  lastOk: boolean | null;
  /** 上次失败原因 */
  lastError: string | null;
  /** 连续失败次数（成功后归零） */
  consecutiveFailures: number;
  /** 下一次计划的同步时刻 */
  nextRunAt: Date | null;
  /** 页面隐藏导致暂停中 */
  paused: boolean;
}

const DEFAULT_INTERVAL = 60_000;
const DEFAULT_MAX_BACKOFF = 30 * 60_000;

/**
 * 分钟级自动同步调度器。
 *
 * 用法：
 * ```ts
 * const scheduler = new AutoSyncScheduler({ runOnce: () => syncBandDirect(...) });
 * scheduler.start();
 * // ...
 * scheduler.stop();
 * ```
 */
export class AutoSyncScheduler {
  private cfg: Required<Omit<AutoSyncConfig, 'pauseWhenHidden'>> & { pauseWhenHidden: boolean };
  private cb: AutoSyncCallbacks;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeVisibility: (() => void) | null = null;

  /** 当前是否有一轮同步在跑（防止并发撞单链路） */
  private inFlight = false;
  private state: AutoSyncState = {
    running: false,
    lastRunAt: null,
    lastOk: null,
    lastError: null,
    consecutiveFailures: 0,
    nextRunAt: null,
    paused: false,
  };

  constructor(cb: AutoSyncCallbacks, cfg: AutoSyncConfig = {}) {
    this.cb = cb;
    this.cfg = {
      intervalMs: cfg.intervalMs ?? DEFAULT_INTERVAL,
      maxBackoffMs: cfg.maxBackoffMs ?? DEFAULT_MAX_BACKOFF,
      pauseWhenHidden: cfg.pauseWhenHidden ?? true,
    };
  }

  getState(): AutoSyncState {
    return { ...this.state };
  }

  /**
   * 启动循环。
   *
   * **立即跑一次**，然后按间隔循环 —— 用户点"开启自动同步"后
   * 不应该等一分钟才看到第一次结果。
   */
  start(): void {
    if (this.state.running) return;
    this.state.running = true;
    this.state.paused = false;
    this.emit();

    if (this.cfg.pauseWhenHidden && this.cb.onVisibilityChange) {
      this.unsubscribeVisibility = this.cb.onVisibilityChange(() => this.syncPausedState());
    }

    // 立即跑第一轮
    void this.tick();
  }

  /** 停止循环（不会中断正在跑的那一轮） */
  stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.unsubscribeVisibility) {
      this.unsubscribeVisibility();
      this.unsubscribeVisibility = null;
    }
    this.state.running = false;
    this.state.paused = false;
    this.state.nextRunAt = null;
    this.emit();
  }

  /** 手动立即跑一轮（不影响既有节奏） */
  async runNow(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.tick();
  }

  /** 页面可见性变化时调整 */
  private syncPausedState(): void {
    const hidden = this.cb.isHidden?.() ?? false;

    if (hidden && !this.state.paused) {
      // 进后台：停掉定时器，但保持 running=true（UI 上仍是"已开启"）
      this.state.paused = true;
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.state.nextRunAt = null;
      this.emit();
      return;
    }

    if (!hidden && this.state.paused) {
      // 回前台：恢复循环
      this.state.paused = false;
      this.emit();
      this.scheduleNext();
    }
  }

  /** 跑一轮，然后安排下一次 */
  private async tick(): Promise<void> {
    if (!this.state.running) return;

    /*
     * 上一轮还没跑完 → 本轮直接跳过。
     *
     * 手环是单链路：并发同步会互相踩（一个刚连上、另一个把它顶掉），
     * 表现是随机失败。跳过比排队好 —— 排队会越积越多，
     * 恢复时连发十几次同步，反而更容易失败。
     */
    if (this.inFlight) {
      this.scheduleNext();
      return;
    }

    this.inFlight = true;
    this.state.lastRunAt = new Date();
    this.emit();

    try {
      await this.cb.runOnce();
      this.state.lastOk = true;
      this.state.lastError = null;
      this.state.consecutiveFailures = 0;
    } catch (e) {
      this.state.lastOk = false;
      this.state.lastError = e instanceof Error ? e.message : String(e);
      this.state.consecutiveFailures += 1;
    } finally {
      this.inFlight = false;
    }

    this.emit();
    this.scheduleNext();
  }

  /** 安排下一轮（含失败退避） */
  private scheduleNext(): void {
    if (!this.state.running || this.state.paused) return;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    /*
     * 退避：连续失败时拉长间隔。
     * 第 1 次失败 → 2×interval，第 2 次 → 4×，直到 maxBackoffMs 封顶。
     *
     * 为什么需要：手环没戴/蓝牙关了这种情况会持续很久，
     * 死磕一分钟一次只会耗电 + 刷满日志。
     */
    const n = this.state.consecutiveFailures;
    const delay =
      n === 0
        ? this.cfg.intervalMs
        : Math.min(this.cfg.intervalMs * 2 ** n, this.cfg.maxBackoffMs);

    this.state.nextRunAt = new Date(Date.now() + delay);
    this.emit();

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, delay);
  }

  private emit(): void {
    this.cb.onStateChange?.({ ...this.state });
  }
}

/**
 * 给浏览器/Capacitor 用的默认可见性适配器。
 *
 * 非浏览器环境（Node 测试、SSR）返回安全空实现。
 */
export function browserVisibility(): {
  isHidden: () => boolean;
  onVisibilityChange: (cb: () => void) => () => void;
} {
  if (typeof document === 'undefined') {
    return { isHidden: () => false, onVisibilityChange: () => () => {} };
  }

  return {
    isHidden: () => document.visibilityState === 'hidden',
    onVisibilityChange: (cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    },
  };
}
