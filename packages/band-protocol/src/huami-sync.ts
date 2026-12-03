/**
 * 手环 7 完整同步会话 —— 把认证与抓取串成一条可执行流程
 *
 * ## 两条通道，别搞混（这是本项目最大的认知门槛）
 *
 * ```
 * ┌─ 认证 ──────────────────────────────────────────────┐
 * │  写 00000016 / 读 00000017                          │
 * │  全部是 chunked 2021 帧（03 开头，带 flags/handle） │
 * │  端点号放在帧头：认证 = 0x0082                      │
 * │  ⚠ 认证**明文帧**（上游 super(support, false)）     │
 * └─────────────────────────────────────────────────────┘
 *
 * ┌─ 活动数据抓取 ──────────────────────────────────────┐
 * │  写 00000004 / 读 00000004（元数据）+ 00000005（数据）│
 * │  **明文裸包，完全没有封装**                          │
 * │  命令：01 01 + 8B 时间 / 02 / 03 01                 │
 * │  ⚠ 不走 chunked，也不加密（真机日志坐实）           │
 * └─────────────────────────────────────────────────────┘
 *
 * 这个差异来自 `ZeppOsSupport.writeActivityControl`：
 * 如果手环支持 0x004b 端点就走 chunked，否则直接写 00000004。
 * 手环 7 属于后者。
 *
 * ## 同步流程
 * ```
 * connect
 *   → 订阅 00000017 / 00000004 / 00000005
 *   → 认证（chunked 明文）
 *   → 请求自 since 起的数据（写 00000004）
 *   → 读响应拿 expectedBytes + startTime
 *   → 发 0x02 开始推送
 *   → 逐包收 00000005（剥计数器、拼样本）
 *   → 上传成功后发 03 01（手环删除本地数据）
 * ```
 *
 * ## 为什么 ACK 必须最后发
 * `0x03 0x01` 会让手环**删除**这批数据。先 ACK 再上传，一旦上传失败数据就永久没了。
 * 这里坚持「上传成功 → 才 ACK」的顺序；失败时发 `03 09`（保留）或干脆不发。
 */

import {
  ActivityDataAccumulator,
  ACTIVITY_SAMPLE_SIZE,
  ACTIVITY_UUID,
  buildAckCommand,
  buildFetchDataCommand,
  buildStartDateCommand,
  expandSamplesWithTime,
  parseActivitySamples,
  parseFetchDataResponse,
  parseStartDateResponse,
  type RawActivitySample,
} from './huami-activity.ts';
import {
  authHandleConfirm,
  authHandlePubKey,
  authStart,
  HUAMI_UUID,
  parseAuthKey,
  type AuthState,
} from './huami-auth.ts';
import { buildChunkedAck, ChunkedDecoder, type DecodedMessage } from './huami-chunked.ts';

/* ------------------------------------------------------------------ */
/* 传输接口（由宿主提供：Capacitor / noble / 测试假实现）                */
/* ------------------------------------------------------------------ */

/**
 * 会话需要的 BLE 能力。
 *
 * 故意做得这么窄：只暴露"写一个特征"和"订阅通知"两件事，
 * 这样测试里能用一个纯内存假实现跑完整流程，不需要真蓝牙。
 */
export interface BandLink {
  /** 写一个特征（自动分片由实现方负责；手环要求 MTU-3 分片） */
  write(chunkedWriteUuid: string, data: Uint8Array): Promise<void>;
  /** 订阅某特征的通知 */
  subscribe(uuid: string, onData: (data: Uint8Array) => void): Promise<void>;
  /** 当前 MTU（默认 23） */
  mtu?: number;
}

export type SyncPhase =
  | 'connecting'
  | 'subscribing'
  | 'authenticating'
  | 'requesting'
  | 'fetching'
  | 'decoding'
  | 'uploading'
  | 'acking'
  | 'done'
  | 'failed';

export interface SessionProgress {
  phase: SyncPhase;
  message: string;
  /** 抓取进度（0..1），仅在 fetching 阶段有值 */
  progress?: number;
  error?: string;
}

export type ProgressFn = (p: SessionProgress) => void;

/* ------------------------------------------------------------------ */
/* 会话实现                                                            */
/* ------------------------------------------------------------------ */

export interface SyncSessionOptions {
  authKey: string;
  /** 从哪个时刻开始抓（默认 3 天前） */
  since?: Date;
  mtu?: number;
  onProgress?: ProgressFn;
  /** 认证超时（毫秒） */
  authTimeoutMs?: number;
  /** 抓取超时（毫秒） */
  fetchTimeoutMs?: number;
  /**
   * 静默多久算「手环发完了」（毫秒，默认 2000）。
   *
   * 🔴 这是**唯一的正常结束判据**，不能改成「收够宣告字节数就算完」——
   * 真机实测手环 7 宣告 1441 字节，实际连发 8 包共 1920 载荷字节（240 样本）。
   * 按宣告值在 1440 处就会早停，白丢 60 条样本。
   */
  settleMs?: number;
}

export interface SyncSessionResult {
  /** 手环报告的字节数 */
  expectedBytes: number;
  /** 实际收到的样本数 */
  sampleCount: number;
  /** 展开时间后的样本 */
  timed: Array<{ ts: Date; sample: RawActivitySample }>;
  /** 是否已发 ACK（只有上层确认上传成功后才该是 true） */
  ackSent: boolean;
  /** 数据起始时间 */
  startTime: Date;
}

/**
 * 执行一次完整同步。
 *
 * 注意：这个函数**不负责上传**。它把数据交给调用方，由调用方上传成功后再调
 * `ack()`，避免"先 ACK 导致手环删数据、但上传失败"的丢数据场景。
 */
export class BandSyncSession {
  private link: BandLink;
  private mtu: number;
  private opts: Required<Omit<SyncSessionOptions, 'onProgress' | 'since'>> & {
    since: Date;
    onProgress?: ProgressFn;
  };

  private decoder = new ChunkedDecoder(true);
  private authState?: AuthState;
  private authKey: Uint8Array;

  /** 抓取阶段的状态 */
  private acc = new ActivityDataAccumulator();
  private expectedBytes = 0;
  private startTime: Date | null = null;
  /** 最后一个数据包到达时刻（静默判定的依据） */
  private lastPacketAt = 0;
  /** 静默巡检定时器 */
  private quietTimer: ReturnType<typeof setInterval> | null = null;

  /** 等待中的信号 */
  private authResolve?: (ok: boolean, err?: string) => void;
  private metaResolve?: (r: ReturnType<typeof parseStartDateResponse>) => void;
  private dataResolve?: () => void;

  private handle = 0;

  constructor(link: BandLink, opts: SyncSessionOptions) {
    this.link = link;
    this.mtu = opts.mtu ?? link.mtu ?? 23;
    this.authKey = parseAuthKey(opts.authKey);
    this.opts = {
      authKey: opts.authKey,
      since: opts.since ?? new Date(Date.now() - 3 * 24 * 3600 * 1000),
      mtu: this.mtu,
      onProgress: opts.onProgress,
      authTimeoutMs: opts.authTimeoutMs ?? 20_000,
      fetchTimeoutMs: opts.fetchTimeoutMs ?? 60_000,
      settleMs: opts.settleMs ?? 2000,
    };
  }

  private emit(phase: SyncPhase, message: string, extra?: { progress?: number; error?: string }) {
    this.opts.onProgress?.({ phase, message, ...extra });
  }

  /* ---------------- 通知分发 ---------------- */

  private onChunkedNotify = (data: Uint8Array) => {
    // chunk ack（0x04 开头）不是 chunked 帧
    if (data[0] === 0x04) return;

    let msg: DecodedMessage | null = null;
    try {
      msg = this.decoder.decode(data, this.authState?.sessionKey);
    } catch (e) {
      this.emit('failed', 'chunked 解码失败', { error: String(e) });
      return;
    }
    if (!msg) return;

    // 需要 ack 就回
    if (msg.ack) {
      void this.link.write(
        HUAMI_UUID.chunkedRead,
        buildChunkedAck(msg.ack.handle, msg.ack.count),
      );
    }

    // 认证响应（端点 0x0082）
    if (msg.type === 0x0082 && this.authState) {
      const p = msg.payload;
      if (p[0] === 0x10 && p[1] === 0x04) {
        try {
          const { frames } = authHandlePubKey(this.authState, p, this.authKey, this.mtu);
          for (const f of frames) void this.link.write(HUAMI_UUID.chunkedWrite, f);
        } catch (e) {
          this.authResolve?.(false, e instanceof Error ? e.message : String(e));
        }
      } else if (p[0] === 0x10 && p[1] === 0x05) {
        const ok = authHandleConfirm(this.authState, p);
        this.authResolve?.(ok, this.authState.error);
      }
    }
  };

  private onControlNotify = (data: Uint8Array) => {
    if (data.length < 3 || data[0] !== 0x10) return;

    // 起始日期响应
    if (data[1] === 0x01) {
      try {
        const r = parseStartDateResponse(data);
        this.metaResolve?.(r);
      } catch (e) {
        this.metaResolve?.(null);
        this.emit('failed', '起始日期响应解析失败', { error: String(e) });
      }
      return;
    }

    // 抓取数据响应（10 02 ...）
    if (data[1] === 0x02) {
      const r = parseFetchDataResponse(data);
      if (!r.ok) this.emit('failed', '手环拒绝推送数据');
    }
  };

  private onDataNotify = (data: Uint8Array) => {
    const ok = this.acc.push(data);
    if (!ok) {
      this.emit('failed', '数据包序号断了', { error: this.acc.error });
      this.resolveData();
      return;
    }
    this.lastPacketAt = Date.now();

    /*
     * 进度显示用「字节 + 条数」，不用「已收 / 宣告」。
     *
     * 两个真机坑：
     *  1. `expectedBytes` 含每包 1 个计数器字节，而 `receivedBytes` 只计载荷
     *     （`ActivityDataAccumulator.push` 会把首字节剥掉），
     *     于是 `已收 1440 / 1441` 永远差 1，看起来像卡住，且永远达不成条件。
     *  2. 手环实际会发**多于宣告**的数据（宣告 1441，实际 1920），
     *     一旦显示成 `已收 1920 / 1441` 又像出错。
     * 所以这里只报真实收到的量，分母交给宣告值只做进度条估算。
     */
    const payloadBytes = this.acc.receivedBytes;
    const expectedPayload = Math.max(1, this.expectedBytes - 1);
    this.emit('fetching', `已收 ${payloadBytes} 字节（${Math.floor(payloadBytes / ACTIVITY_SAMPLE_SIZE)} 条）`, {
      progress: Math.min(1, payloadBytes / expectedPayload),
    });
  };

  /**
   * 结束数据收集（幂等）。
   *
   * 正常路径靠静默巡检触发，**不靠字节数**（见 `settleMs` 注释）。
   */
  private resolveData() {
    this.stopQuietWatch();
    const r = this.dataResolve;
    this.dataResolve = undefined;
    r?.();
  }

  /** 开始静默巡检：手环连续 `settleMs` 没推数据就当它发完了 */
  private startQuietWatch() {
    this.stopQuietWatch();
    this.lastPacketAt = Date.now();
    this.quietTimer = setInterval(() => {
      // 一个包都没收到：不归这里管，交给 fetchTimeoutMs 兜底报超时
      if (this.acc.receivedBytes === 0) return;

      const idle = Date.now() - this.lastPacketAt;
      if (idle >= this.opts.settleMs) {
        this.emit(
          'fetching',
          `手环已停止推送（静默 ${idle}ms），共 ${this.acc.receivedBytes} 字节`,
        );
        this.resolveData();
      }
    }, 250);
  }

  private stopQuietWatch() {
    if (this.quietTimer) {
      clearInterval(this.quietTimer);
      this.quietTimer = null;
    }
  }

  /* ---------------- 主流程 ---------------- */

  async run(): Promise<SyncSessionResult> {
    this.emit('subscribing', '准备通道…');

    // 先订阅再写（否则第一个响应会丢）
    await this.link.subscribe(HUAMI_UUID.chunkedRead, this.onChunkedNotify);
    await this.link.subscribe(ACTIVITY_UUID.control, this.onControlNotify);
    await this.link.subscribe(ACTIVITY_UUID.data, this.onDataNotify);

    /* ---- 1. 认证 ---- */
    this.emit('authenticating', '正在认证…');
    const authPromise = new Promise<boolean>((resolve) => {
      this.authResolve = (ok) => resolve(ok);
    });

    const { state, frames } = authStart(this.mtu);
    this.authState = state;
    for (const f of frames) await this.link.write(HUAMI_UUID.chunkedWrite, f);

    const authOk = await withTimeout(authPromise, this.opts.authTimeoutMs);
    if (authOk !== true) {
      throw new Error(
        this.authState?.error ??
          (authOk === null ? '认证超时（手环没响应）' : '认证失败'),
      );
    }
    this.emit('authenticating', '认证成功');

    /* ---- 2. 请求抓取 ---- */
    this.emit('requesting', '请求活动数据…');
    const metaPromise = new Promise<Awaited<ReturnType<typeof parseStartDateResponse>>>(
      (resolve) => {
        this.metaResolve = resolve;
      },
    );

    await this.link.write(
      ACTIVITY_UUID.control,
      buildStartDateCommand(this.opts.since, true),
    );

    const meta = await withTimeout(metaPromise, 15_000);
    if (meta === undefined) throw new Error('等起始日期响应超时');
    if (meta === null) {
      this.emit('done', '没有新数据');
      return {
        expectedBytes: 0,
        sampleCount: 0,
        timed: [],
        ackSent: false,
        startTime: this.opts.since,
      };
    }

    this.expectedBytes = meta.expectedBytes;
    this.startTime = meta.startTime;
    this.emit(
      'requesting',
      `手环有 ${meta.expectedBytes} 字节（${Math.floor(meta.expectedBytes / ACTIVITY_SAMPLE_SIZE)} 条）`,
    );

    /* ---- 3. 开始推送 ---- */
    const dataPromise = new Promise<void>((resolve) => {
      this.dataResolve = resolve;
    });

    await this.link.write(ACTIVITY_UUID.control, buildFetchDataCommand());

    // 静默巡检必须在请求推送之后立刻开始（第一个包可能马上就回来）
    this.startQuietWatch();

    let done: boolean | null = null;
    try {
      done = await withTimeout(
        dataPromise.then(() => true),
        this.opts.fetchTimeoutMs,
      );
    } finally {
      this.stopQuietWatch();
    }
    if (done !== true) {
      throw new Error(
        `收数据超时（已收 ${this.acc.receivedBytes} / 宣告 ${this.expectedBytes} 字节）` +
          (this.acc.error ? `；${this.acc.error}` : ''),
      );
    }
    if (!this.acc.isValid) throw new Error(this.acc.error ?? '数据接收失败');

    /* ---- 4. 解码 ---- */
    this.emit('decoding', '解码样本…');
    const samples = parseActivitySamples(this.acc.bytes);
    const timed = expandSamplesWithTime(samples, this.startTime);

    this.emit('done', `共 ${samples.length} 条样本`);
    return {
      expectedBytes: this.expectedBytes,
      sampleCount: samples.length,
      timed,
      ackSent: false,
      startTime: this.startTime,
    };
  }

  /**
   * 发送「收妥确认」。
   *
   * **只能在数据成功上传之后调用** —— `0x03 0x01` 会让手环删除这批数据。
   * @param keepDataOnDevice true 时发 `0x03 0x09`（保留手环数据，下次可重拉）
   */
  async ack(keepDataOnDevice = false): Promise<void> {
    this.emit('acking', keepDataOnDevice ? '确认（保留手环数据）' : '确认（手环删除数据）');
    await this.link.write(ACTIVITY_UUID.control, buildAckCommand(keepDataOnDevice));
  }

  /** 让 writeHandle 前进（外部若需要自己发 chunked 帧时用） */
  nextHandle(): number {
    this.handle = (this.handle + 1) & 0xff;
    if (this.handle === 0) this.handle = 1;
    return this.handle;
  }
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/**
 * 给 Promise 加超时。
 * @returns 正常结果 / null（超时）
 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
    );
  });
}
