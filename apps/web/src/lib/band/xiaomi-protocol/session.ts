/**
 * 手机端小米穿戴会话：L1 收流 → L2 解包 → kdf 认证三步 → ready → 基础数据/运动状态
 * → 历史数据（通道 5）→ 内存取证。
 *
 * **语义基准是 `services/device-bridge/src/protocol/session.ts`，不是自创流程**：
 * 同样的 L1 重同步规则、同样的 Ack 超时、同样的通道 1/5、同样的 `seq & 0xff`。
 * 与 PC 版的差异只有三处，且都是环境决定的：
 * 1. 用 `ReturnType<typeof setTimeout>`（浏览器没有 `NodeJS.Timeout`），
 *    并尽力 `unref()`（Node 单测里别把进程吊住）；
 * 2. 没有 SPP hello（手机端走 BLE GATT，不需要那 11 字节的 SPP 握手）；
 * 3. 取证是内存 `FrameCapture`（WebView 没有文件系统），**认证三步全过之后**才 push。
 *
 * 这个文件不 import React / Capacitor：`node --test` 可以直接跑（单测用内存 mock
 * transport 模拟设备端）。状态/日志通过 `onEvent` 回调交给 store。
 */
import {
  CtrCipher,
  FITNESS_ID,
  FrameCapture,
  L1_CMD_CODE,
  L1_TYPE,
  L2_CHANNEL,
  L2_OPCODE,
  aes128CcmEncrypt,
  authkeyToBytes,
  buildAuthConfirm,
  buildAuthVerify,
  buildCcmNonce,
  buildCompanionDevice,
  buildConfirmFitnessId,
  buildFitnessRequest,
  buildL1StartReq,
  buildRequestFitnessId,
  computeAppSign,
  decodeWearPacket,
  kdfMiwear,
  l1CmdDecode,
  l1Encode,
  l1TryDecode,
  l2Decode,
  l2Encode,
  randomBytes16,
  verifyDeviceSign,
} from '@ash/band-protocol';
import type { BasicData, CtrIvMode, L1Packet, SessionKeys } from '@ash/band-protocol';

import type { XiaomiBandTransport } from './transport.ts';
import type {
  XiaomiAuthStep,
  XiaomiAuthTimelineEntry,
  XiaomiCaptureStats,
  XiaomiSessionEvent,
  XiaomiSessionOptions,
  XiaomiSessionState,
  XiaomiSyncItem,
  XiaomiSyncProgress,
} from './types.ts';
import { XIAOMI_AUTH_STEP_LABELS } from './types.ts';

/** 单条在途帧的 Ack 超时（与 device-bridge 一致） */
export const ACK_TIMEOUT_MS = 4000;
/** L1 链路握手（L1StartReq → L1StartRsp）单次等待超时；设备不应答会重发一次 */
export const L1_START_TIMEOUT_MS = 3500;
/** 认证整体超时：超过就判失败（真机上最常见的根因是小米运动健康占着链路） */
export const AUTH_TIMEOUT_MS = 10_000;
/** 运动状态轮询间隔（与 device-bridge 一致） */
export const SPORT_POLL_MS = 60_000;
/** 取证环形缓冲上限（=诊断包 capture.jsonl 上限 400 帧） */
export const CAPTURE_CAPACITY = 400;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 帧字节的 hex（诊断用：报告里能看到线上到底发了什么） */
const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

export class XiaomiPhoneSession {
  private state: XiaomiSessionState = 'idle';
  private seq = 0;
  private rxBuffer = new Uint8Array(0);
  private keys: SessionKeys | null = null;
  private encCipher: CtrCipher | null = null;
  private decCipher: CtrCipher | null = null;
  private phoneRandom: Uint8Array = new Uint8Array(16);
  private waiters = new Map<
    number,
    { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private listeners = new Set<(e: XiaomiSessionEvent) => void>();
  private authDone: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  /** L1 命令握手（L1StartReq/Rsp）的等待者：设备回 Rsp 之前不发任何数据帧 */
  private startWaiter:
    | { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
    | null = null;
  /** 设备是否已回 L1StartRsp（= 链路已启动，数据帧才会被 ACK） */
  private cmdExchanged = false;
  /** 串行写队列：数据帧与主机 Ack 不能并发写同一个特征（否则 BLE 栈会丢帧/写失败） */
  private writeChain: Promise<void> = Promise.resolve();
  /** 设备在 L1StartRsp 里给的对端接收窗口（诊断用） */
  private peerTxWin: number | null = null;
  /** 设备在 L1StartRsp 里给的发送超时（ms）；没给就用默认 Ack 超时 */
  private peerSendTimeoutMs: number | null = null;
  private basicReportRegistered = false;
  private sportTimer: ReturnType<typeof setInterval> | null = null;
  /** 认证三步全部通过后才允许取证（密钥就绪 != 认证完成） */
  private authed = false;
  private authStep: XiaomiAuthStep = 0;
  private authTimeline: XiaomiAuthTimelineEntry[] = [];
  private capture: FrameCapture;
  private captureCounters = { tx: 0, rx: 0, ch1: 0, ch5: 0 };
  private stopped = false;
  /** 正在 stop() 收尾（stopped 此时还是 false，好让最后一帧能收 Ack） */
  private stopping = false;

  private idsWaiter: { resolve: (ids: number[]) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private fileWaiter:
    | {
        resolve: (r: { bytes: Uint8Array; chunks: number }) => void;
        chunks: Uint8Array[];
        timer: ReturnType<typeof setTimeout>;
        idleMs: number;
      }
    | null = null;

  private readonly transport: XiaomiBandTransport;
  private readonly authKey: string;
  private readonly deviceName: string;
  private readonly ctrIvMode: CtrIvMode;
  private readonly authTimeoutMs: number;
  private readonly ackTimeoutMs: number;
  private readonly l1StartTimeoutMs: number;
  private readonly linkSettleMs: number;
  private readonly sportPollMs: number;

  constructor(transport: XiaomiBandTransport, authKey: string, opts: XiaomiSessionOptions = {}) {
    this.transport = transport;
    this.authKey = authKey;
    this.deviceName = opts.deviceName ?? 'Ash-Health-Phone';
    this.ctrIvMode = opts.ctrIvMode ?? 'key';
    this.authTimeoutMs = opts.authTimeoutMs ?? AUTH_TIMEOUT_MS;
    this.ackTimeoutMs = opts.ackTimeoutMs ?? ACK_TIMEOUT_MS;
    this.l1StartTimeoutMs = opts.l1StartTimeoutMs ?? L1_START_TIMEOUT_MS;
    this.linkSettleMs = opts.linkSettleMs ?? 0;
    this.sportPollMs = opts.sportPollMs ?? SPORT_POLL_MS;
    this.capture = new FrameCapture(opts.captureCapacity ?? CAPTURE_CAPACITY);
  }

  /* ------------------------- 对外查询/订阅 ------------------------- */

  on(cb: (e: XiaomiSessionEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getState(): XiaomiSessionState {
    return this.state;
  }

  getAuthStep(): XiaomiAuthStep {
    return this.authStep;
  }

  getAuthTimeline(): XiaomiAuthTimelineEntry[] {
    return this.authTimeline.map((entry) => ({ ...entry }));
  }

  get transportLabel(): string {
    return this.transport.label;
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  /* ------------------------- 生命周期 ------------------------- */

  async start(): Promise<void> {
    if (this.state !== 'idle') {
      throw new Error('会话只能启动一次：请 new 一个新的 XiaomiPhoneSession');
    }
    this.setState('connecting');
    this.transport.onData((bytes) => this.onBytes(bytes));
    this.transport.onClose((reason) => {
      if (this.stopped || this.stopping) return;
      this.log('warn', `链路断开：${reason}`);
      this.clearTimers();
      this.setState('closed', reason);
    });

    try {
      await this.transport.connect();
    } catch (err) {
      const reason = messageOf(err);
      this.setState('closed', reason);
      throw err instanceof Error ? err : new Error(reason);
    }

    // ★ BLE 连上后必须先做 L1 命令握手（L1StartReq → 设备 L1StartRsp），
    //   否则设备不处理后面的数据帧：真机表现就是认证帧发出去连 L1 Ack 都没有
    //   （2026-10-17 多轮真机失败的根因）。
    //   先静默一小会儿再发：CCCD 写刚结束，Android GATT 栈常常还在忙，
    //   首帧写会直接失败（真机报告里那条「Writing characteristic failed.」）。
    if (this.linkSettleMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.linkSettleMs);
        unrefTimer(timer);
      });
    }
    try {
      await this.openL1Link(this.l1StartTimeoutMs);
    } catch (err) {
      const reason = messageOf(err);
      this.setState('closed', reason);
      throw err instanceof Error ? err : new Error(reason);
    }

    // 链路已通（GATT 拿到 + L1StartRsp 收到）。此时才发现没 authkey，要给出
    // 完全不同的结论：**连得上，只是没钥匙**。这两件事对排错意义完全不同，
    // 不能混成一句"连不上"（2026-10-19：用户就是因为这个误判了很久）。
    if (!this.authKey || this.authKey.trim().length === 0) {
      const reason =
        '✅ 链路是通的（BLE 连上、GATT 拿到、L1 握手成功），但**没有 authkey**，无法进认证。' +
        '去取一次 authkey：小米运动健康 → 设置 → 关于 → 日志，找 32 位十六进制 token；' +
        '或用文件管理器打开 /sdcard/Android/data/com.xiaomi.wearable/files/log/Transfer.device.log 搜 token';
      this.setState('closed', reason);
      throw new Error(reason);
    }

    this.setState('authenticating');
    this.phoneRandom = randomBytes16();
    this.setAuthStep(1, '已发送认证请求（auth verify），等待手环回应');

    try {
      await this.authenticate();
    } finally {
      this.clearAuthTimer();
    }

    this.setState('ready');
    this.setAuthStep(3, XIAOMI_AUTH_STEP_LABELS[3]);

    // ready 后与 device-bridge 等价：注册基础数据上报 → 立刻要一次 → 每 60s 问运动状态
    try {
      await this.ensureBasicReport();
    } catch (err) {
      // 订阅失败不代表会话不可用（历史同步仍可走），但要在界面上留痕
      this.log('warn', `订阅基础数据上报失败（认证已通过，历史同步仍可试）：${messageOf(err)}`);
    }
    try {
      await this.requestBasicOnce();
    } catch (err) {
      this.log('warn', `请求一次基础数据失败：${messageOf(err)}`);
    }
    this.startSportPolling();
  }

  /**
   * L1 命令握手：发 `L1StartReq`，等设备 `L1StartRsp`。
   *
   * Cmd 帧的 seq 固定 0、不占数据序号空间（真机/协议事实，见 band-protocol/l1cmd.ts）。
   * 设备不回 Rsp 时重发一次；仍不回就明确报「链路没启动」，不要让它静默卡到 20 秒。
   */
  private openL1Link(attemptTimeoutMs = 3500): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let attempts = 0;
      const fail = (err: Error) => {
        const waiter = this.startWaiter;
        this.startWaiter = null;
        if (waiter) clearTimeout(waiter.timer);
        reject(err);
      };
      const sendReq = () => {
        attempts += 1;
        const timer = setTimeout(() => {
          if (attempts < 2) {
            this.log('warn', `L1StartRsp 第 ${attempts} 次没等到，重发 L1StartReq`);
            sendReq();
            return;
          }
          fail(
            new Error(
              `L1 链路握手超时：手环 ${attempts * attemptTimeoutMs}ms 内没回 L1StartRsp。` +
                '这说明 BLE 连上了但私有协议通道没启动——先强制停止小米运动健康（它可能占着链路），' +
                '确认手环亮屏；若仍失败，把诊断包（含 GATT/日志）整段发回',
            ),
          );
        }, attemptTimeoutMs);
        unrefTimer(timer);
        this.startWaiter = { resolve, reject: fail, timer };
        const frame = l1Encode({
          type: L1_TYPE.cmd,
          frx: false,
          // 命令帧 seq 恒为 0（不消耗数据序号）
          seq: 0,
          payload: buildL1StartReq(),
        });
        // 把线上真实要发的字节记进报告：握手失败时能直接核对帧格式
        // （A5 A5 02 00 16 00 CRC16|LE cmd=01 + TLV version/mps/tx_win/send_timeout）
        this.log('info', `L1StartReq 帧 ${frame.length}B：${hexOf(frame)}`);
        this.enqueueWrite(frame).catch((err: unknown) => {
          fail(new Error(`发送 L1StartReq 失败：${messageOf(err)}`));
        });
      };
      this.log('info', '发送 L1StartReq（链路启动握手）');
      sendReq();
    });
  }

  /** 收到 L1 Cmd 帧：目前只处理 L1StartRsp（应用对端给的窗口/超时参数） */
  private onL1Cmd(packet: L1Packet): void {
    const fields = l1CmdDecode(packet.payload);
    if (!fields) return;
    if (fields.cmd !== L1_CMD_CODE.startRsp) return;
    this.cmdExchanged = true;
    if (fields.txWin != null) this.peerTxWin = fields.txWin;
    if (fields.sendTimeout != null) this.peerSendTimeoutMs = fields.sendTimeout;
    this.log(
      'info',
      `L1StartRsp 已收到：对端 tx_win=${fields.txWin ?? '未给'}，` +
        `send_timeout=${fields.sendTimeout ?? '未给'}ms（从此设备才会 ACK 数据帧）`,
    );
    const waiter = this.startWaiter;
    this.startWaiter = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  /** 设备发来的数据帧要回 L1 Ack（frx 快速帧不回） */
  private ackReceived(seq: number): void {
    const frame = l1Encode({ type: L1_TYPE.ack, frx: false, seq, payload: new Uint8Array(0) });
    void this.enqueueWrite(frame).catch(() => {
      /* Ack 丢一帧不致命：设备会重传 */
    });
  }

  /** 所有写都串行化（数据帧 / 命令帧 / 主机 Ack 共用一条链路） */
  private enqueueWrite(frame: Uint8Array): Promise<void> {
    const next = this.writeChain.then(() => this.transport.write(frame));
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** 数据帧 Ack 超时：优先用设备在 L1StartRsp 里给的 send_timeout */
  private effectiveAckTimeoutMs(): number {
    const peer = this.peerSendTimeoutMs;
    if (peer == null) return this.ackTimeoutMs;
    return Math.min(10_000, Math.max(2_000, peer));
  }

  private async authenticate(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.authDone = { resolve, reject };
      const timer = setTimeout(() => {
        this.authTimer = null;
        this.failAuth(this.authTimeoutMessage(Math.round(this.authTimeoutMs / 1000)));
      }, this.authTimeoutMs);
      this.authTimer = timer;
      unrefTimer(timer);

      this.sendL1(buildAuthVerify(this.phoneRandom)).catch((err: unknown) => {
        this.failAuth(`发送认证请求失败：${messageOf(err)}`);
      });
    });
  }

  async stop(): Promise<void> {
    // stopping：正在收尾——此时 stopped 仍为 false，好让"注销基础数据上报"那帧能收到 Ack
    if (this.stopped || this.stopping) return;
    this.stopping = true;
    this.clearTimers();
    const pendingStart = this.startWaiter;
    this.startWaiter = null;
    if (pendingStart) {
      clearTimeout(pendingStart.timer);
      pendingStart.reject(new Error('会话已停止'));
    }
    const pendingAuth = this.authDone;
    this.authDone = null;
    pendingAuth?.reject(new Error('会话已停止'));
    if (this.authed && this.basicReportRegistered) {
      try {
        await this.sendL2(buildFitnessRequest(FITNESS_ID.unregisterBasicDataReport));
      } catch {
        /* 断链时忽略 */
      }
      this.basicReportRegistered = false;
    }
    this.stopped = true;
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('会话已停止'));
    }
    this.waiters.clear();
    this.clearIdleTimers();
    await this.transport.close().catch(() => undefined);
    this.setState('closed', '主动断开');
  }

  /* ------------------------- ready 后的基础数据 ------------------------- */

  /** 请求一次今日基础数据（步数/热量/心率快照） */
  async requestBasicOnce(): Promise<void> {
    await this.sendL2(buildFitnessRequest(FITNESS_ID.getBasicData));
  }

  async requestSportStatus(): Promise<void> {
    await this.sendL2(buildFitnessRequest(FITNESS_ID.getSportStatus));
  }

  private startSportPolling(): void {
    if (this.sportTimer) return;
    const tick = () => {
      this.requestSportStatus().catch(() => {
        /* 单次失败不打断会话；下一轮再试 */
      });
    };
    tick();
    const timer = setInterval(tick, this.sportPollMs);
    unrefTimer(timer);
    this.sportTimer = timer;
  }

  private async ensureBasicReport(): Promise<void> {
    if (this.basicReportRegistered) return;
    await this.sendL2(buildFitnessRequest(FITNESS_ID.registerBasicDataReport));
    this.basicReportRegistered = true;
  }

  /* ------------------------- 历史数据同步 ------------------------- */

  /** 问设备"今天有哪些历史数据可同步"；返回 FitnessID 数值列表 */
  async getTodayFitnessIds(timeoutMs = 5000): Promise<number[]> {
    if (this.idsWaiter) throw new Error('上一次 id 查询还没结束');
    return await new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.idsWaiter = null;
        reject(new Error(`手环 ${timeoutMs}ms 内没回今天的数据列表：先强制停止小米运动健康再试`));
      }, timeoutMs);
      unrefTimer(timer);
      this.idsWaiter = { resolve, timer };
      this.sendL2(buildFitnessRequest(FITNESS_ID.getTodayFitnessIds)).catch((err: unknown) => {
        clearTimeout(timer);
        this.idsWaiter = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  /**
   * 请求一条历史数据并收集设备从通道 5 推来的字节。
   *
   * ⚠️ 结束条件仍是"静默超时"（与 PC 版一致）：真机用什么标记一包结束未知，
   * 第一次联调务必开取证，看清帧结构后再替换。
   */
  async fetchFitnessFile(
    fitnessId: number,
    idleMs = 1200,
    firstTimeoutMs = 5000,
  ): Promise<{ bytes: Uint8Array; chunks: number }> {
    if (this.fileWaiter) throw new Error('上一次文件接收还没结束');
    return await new Promise<{ bytes: Uint8Array; chunks: number }>((resolve, reject) => {
      const finish = () => {
        const waiter = this.fileWaiter;
        if (!waiter) return;
        clearTimeout(waiter.timer);
        this.fileWaiter = null;
        if (waiter.chunks.length === 0) {
          reject(new Error(`数据 ${fitnessId}：设备没有推送任何文件分片`));
          return;
        }
        const total = waiter.chunks.reduce((n, c) => n + c.length, 0);
        const bytes = new Uint8Array(total);
        let off = 0;
        for (const chunk of waiter.chunks) {
          bytes.set(chunk, off);
          off += chunk.length;
        }
        resolve({ bytes, chunks: waiter.chunks.length });
      };
      const timer = setTimeout(finish, firstTimeoutMs);
      unrefTimer(timer);
      this.fileWaiter = { resolve, chunks: [], timer, idleMs };
      this.sendL2(buildRequestFitnessId(fitnessId)).catch((err: unknown) => {
        if (this.fileWaiter) clearTimeout(this.fileWaiter.timer);
        this.fileWaiter = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async confirmFitnessId(fitnessId: number): Promise<void> {
    await this.sendL2(buildConfirmFitnessId(fitnessId));
  }

  /**
   * 串起"问 id → 逐条取文件 → 确认"。
   *
   * 与 PC 版的差异（task-6 明确要求）：**单条失败不中断**——记进 results，
   * 继续下一条（手机场景里一条坏数据不该让用户重来）。
   */
  async syncFitness(
    ids?: number[],
    onProgress?: (progress: XiaomiSyncProgress) => void,
    idleMs = 1200,
  ): Promise<XiaomiSyncItem[]> {
    const target = ids && ids.length > 0 ? ids : await this.getTodayFitnessIds();
    const out: XiaomiSyncItem[] = [];
    for (let index = 0; index < target.length; index++) {
      const id = target[index]!;
      onProgress?.({ index: index + 1, total: target.length, currentId: id, result: null });
      let item: XiaomiSyncItem;
      try {
        const file = await this.fetchFitnessFile(id, idleMs);
        await this.confirmFitnessId(id);
        item = { ok: true, id, bytes: file.bytes.length, chunks: file.chunks, error: null };
      } catch (err) {
        item = { ok: false, id, bytes: 0, chunks: 0, error: messageOf(err) };
        this.log('warn', `历史数据 ${id} 拉取失败：${item.error}（继续下一条）`);
      }
      out.push(item);
      onProgress?.({ index: index + 1, total: target.length, currentId: id, result: item });
    }
    return out;
  }

  private onFitnessFileChunk(data: Uint8Array): void {
    const waiter = this.fileWaiter;
    if (!waiter) return;
    waiter.chunks.push(data);
    clearTimeout(waiter.timer);
    // 每收到一包就把"静默超时"重置；最后一包之后再静默 idleMs 才算结束
    const timer = setTimeout(() => {
      const current = this.fileWaiter;
      if (!current) return;
      clearTimeout(current.timer);
      this.fileWaiter = null;
      if (current.chunks.length === 0) return;
      const total = current.chunks.reduce((n, c) => n + c.length, 0);
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const chunk of current.chunks) {
        bytes.set(chunk, off);
        off += chunk.length;
      }
      current.resolve({ bytes, chunks: current.chunks.length });
    }, waiter.idleMs);
    unrefTimer(timer);
    waiter.timer = timer;
  }

  /* ------------------------- 发送 ------------------------- */

  private async sendL2(pbBytes: Uint8Array): Promise<void> {
    const encrypted = this.encCipher != null;
    const opcode = encrypted ? L2_OPCODE.writeEnc : L2_OPCODE.write;
    // 取证只写认证后的明文；认证前（含认证三步本身）一律不落
    if (this.authed) this.pushCapture('tx', L2_CHANNEL.pb, opcode, pbBytes);
    const payload = encrypted ? this.encCipher!.update(pbBytes) : pbBytes;
    const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode, payload });
    await this.sendL1Raw(l2);
  }

  /** 明文 L2 承载（认证步的 verify/confirm 走未加密通道） */
  private async sendL1(pbBytes: Uint8Array): Promise<void> {
    const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: pbBytes });
    await this.sendL1Raw(l2);
  }

  private sendL1Raw(l2Bytes: Uint8Array): Promise<void> {
    const seq = this.nextSeq();
    const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq, payload: l2Bytes });
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(seq);
        reject(new Error(this.ackTimeoutMessage(seq)));
      }, this.effectiveAckTimeoutMs());
      unrefTimer(timer);
      this.waiters.set(seq, { resolve, reject, timer });
      this.enqueueWrite(frame).catch((err: unknown) => {
        clearTimeout(timer);
        this.waiters.delete(seq);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  /** 数据帧序号从 0 开始（命令帧固定 seq=0 不占序号空间） */
  private nextSeq(): number {
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0xff;
    return seq;
  }

  /* ------------------------- 接收 ------------------------- */

  private onBytes(chunk: Uint8Array): void {
    if (this.stopped) return;
    const merged = new Uint8Array(this.rxBuffer.length + chunk.length);
    merged.set(this.rxBuffer);
    merged.set(chunk, this.rxBuffer.length);
    this.rxBuffer = merged;

    for (;;) {
      const result = l1TryDecode(this.rxBuffer);
      if ('wantMore' in result) return;
      if ('badMagic' in result) {
        // 跳 1 字节重新同步（丢弃噪声字节）
        this.rxBuffer = this.rxBuffer.slice(1);
        continue;
      }
      if ('badCrc' in result) {
        // CRC 错基本等于"这 8 字节是噪声/错位"：只跳 1 字节重新找 magic。
        // 不能按声明的 length 整段跳过（错位时 length 也是噪声，会把真正的下一帧吞掉）。
        this.rxBuffer = this.rxBuffer.slice(1);
        continue;
      }
      this.rxBuffer = this.rxBuffer.slice(result.consumed);
      this.handleL1(result.packet);
    }
  }

  private handleL1(packet: L1Packet): void {
    if (packet.type === L1_TYPE.cmd) {
      this.onL1Cmd(packet);
      return;
    }
    if (packet.type === L1_TYPE.ack) {
      const waiter = this.waiters.get(packet.seq);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.waiters.delete(packet.seq);
        waiter.resolve();
      }
      return;
    }
    if (packet.type !== L1_TYPE.data) return;

    // 链路启动后，设备发的数据帧要由主机回 Ack（frx 快速帧不回、也不推进序号）
    if (this.cmdExchanged && !packet.frx) this.ackReceived(packet.seq);

    const l2 = l2Decode(packet.payload);
    if (!l2) return;

    // 历史数据文件流走独立通道；和 pb 一样是会话加密的
    if (l2.channel === L2_CHANNEL.fileFitness) {
      if (l2.opcode === L2_OPCODE.writeEnc) {
        if (!this.decCipher) return;
        const plain = this.decCipher.update(l2.payload);
        this.pushCapture('rx', l2.channel, l2.opcode, plain);
        this.onFitnessFileChunk(plain);
      } else {
        this.pushCapture('rx', l2.channel, l2.opcode, l2.payload);
        this.onFitnessFileChunk(l2.payload);
      }
      return;
    }
    if (l2.channel !== L2_CHANNEL.pb) return;

    let pbBytes = l2.payload;
    if (l2.opcode === L2_OPCODE.writeEnc) {
      // 认证完成前不可能有加密包；真出现就当噪声丢弃
      if (!this.decCipher) return;
      pbBytes = this.decCipher.update(l2.payload);
    }
    this.pushCapture('rx', l2.channel, l2.opcode, pbBytes);

    let decoded;
    try {
      decoded = decodeWearPacket(pbBytes);
    } catch {
      return;
    }

    switch (decoded.kind) {
      case 'auth-device-verify':
        this.onDeviceVerify(decoded.deviceRandom, decoded.deviceSign).catch((err: unknown) => {
          this.failAuth(messageOf(err));
        });
        break;
      case 'auth-device-confirm':
        if (!this.authDone) break;
        if (decoded.confirmResult) {
          this.authed = true;
          this.clearAuthTimer();
          const done = this.authDone;
          this.authDone = null;
          done.resolve();
        } else {
          this.failAuth('设备拒绝了认证确认（confirm_result=false）：authkey 可能不对，或设备上已解绑该 authkey');
        }
        break;
      case 'account-error':
        if (this.authDone) {
          this.failAuth(`账号错误码 ${decoded.code}（通常是 authkey 不对）`);
        }
        break;
      case 'basic-data':
        this.emit({ type: 'basic-data', data: decoded.data, ts: Date.now() });
        break;
      case 'sport-status':
        this.emit({
          type: 'sport-status',
          durationSec: decoded.durationSec,
          paused: decoded.paused,
          ts: Date.now(),
        });
        break;
      case 'fitness-ids': {
        const waiter = this.idsWaiter;
        if (waiter) {
          clearTimeout(waiter.timer);
          this.idsWaiter = null;
          waiter.resolve(decoded.ids);
        }
        break;
      }
      case 'fitness-id':
        // 请求/确认的回执：目前没有需要校验的语义，静默吞掉
        break;
      case 'other':
        break;
    }
  }

  private async onDeviceVerify(deviceRandom: Uint8Array, deviceSign: Uint8Array): Promise<void> {
    let secret: Uint8Array;
    try {
      secret = authkeyToBytes(this.authKey);
    } catch {
      throw new Error('authkey 格式不对：应为 32 位十六进制（来自小米运动健康日志的 token）');
    }
    const keys = kdfMiwear(secret, this.phoneRandom, deviceRandom);
    if (!verifyDeviceSign(keys, deviceRandom, this.phoneRandom, deviceSign)) {
      throw new Error(
        '设备签名校验不通过：authkey 不对（或在小米运动健康里重置/解绑过，需要重新取一次 authkey）',
      );
    }

    this.keys = keys;
    this.encCipher = new CtrCipher(keys.encKey, keys.encNonce, this.ctrIvMode);
    this.decCipher = new CtrCipher(keys.decKey, keys.decNonce, this.ctrIvMode);

    const appSign = computeAppSign(keys, this.phoneRandom, deviceRandom);
    const encCompanion = aes128CcmEncrypt(
      keys.encKey,
      buildCcmNonce(keys.encNonce),
      buildCompanionDevice(this.deviceName),
    );
    await this.sendL1(buildAuthConfirm(appSign, encCompanion));
    this.setAuthStep(2, '签名校验通过，已回认证确认，等待手环确认');
  }

  /* ------------------------- 取证 ------------------------- */

  private pushCapture(direction: 'tx' | 'rx', channel: number, opcode: number, plain: Uint8Array): void {
    if (!this.authed) return;
    this.capture.push(direction, channel, opcode, plain);
    if (direction === 'tx') this.captureCounters.tx += 1;
    else this.captureCounters.rx += 1;
    if (channel === L2_CHANNEL.pb) this.captureCounters.ch1 += 1;
    if (channel === L2_CHANNEL.fileFitness) this.captureCounters.ch5 += 1;
  }

  /** capture.jsonl 原文：每行 `{"t","dir","ch","op","hex"}`，上限 400 帧 */
  exportCaptureJsonl(): string {
    return this.capture.toJSONL();
  }

  captureStats(): XiaomiCaptureStats {
    return {
      frames: this.capture.frames,
      size: this.capture.size,
      capacity: this.capture.capacity,
      tx: this.captureCounters.tx,
      rx: this.captureCounters.rx,
      ch1: this.captureCounters.ch1,
      ch5: this.captureCounters.ch5,
    };
  }

  /* ------------------------- 内部状态/事件 ------------------------- */

  onEvent(cb: (e: XiaomiSessionEvent) => void): () => void {
    return this.on(cb);
  }

  private emit(e: XiaomiSessionEvent): void {
    for (const cb of this.listeners) cb(e);
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.emit({ type: 'log', level, message });
  }

  private setState(state: XiaomiSessionState, detail?: string): void {
    this.state = state;
    this.emit({ type: 'status', state, detail });
  }

  private setAuthStep(step: XiaomiAuthStep, detail: string): void {
    if (this.authStep === step) return;
    this.authStep = step;
    this.authTimeline.push({ step, at: Date.now(), detail });
    this.emit({ type: 'auth-step', step, detail });
  }

  private failAuth(reason: string): void {
    this.clearAuthTimer();
    // 认证失败日志必须带"选中的 GATT 现场"：真机诊断包只看错误原文分不清
    // 是选错家族/特征还是写类型不对（2026-10-17 用户报告的核心教训）。
    const gatt = this.describeGattContext();
    const detail = gatt ? `${reason}（GATT 现场：${gatt}）` : reason;
    const done = this.authDone;
    this.authDone = null;
    this.emit({ type: 'auth-failed', reason: detail });
    this.log('error', detail);
    this.setState('closed', detail);
    done?.reject(new Error(detail));
  }

  /** 从 transport 取当前 GATT 摘要（mock/无该能力时返回空串） */
  private describeGattContext(): string {
    try {
      return this.transport.describeGatt?.() ?? '';
    } catch {
      return '';
    }
  }

  private clearAuthTimer(): void {
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearAuthTimer();
    if (this.sportTimer) {
      clearInterval(this.sportTimer);
      this.sportTimer = null;
    }
    this.clearIdleTimers();
  }

  private clearIdleTimers(): void {
    if (this.idsWaiter) {
      clearTimeout(this.idsWaiter.timer);
      this.idsWaiter = null;
    }
    if (this.fileWaiter) {
      clearTimeout(this.fileWaiter.timer);
      this.fileWaiter = null;
    }
  }

  private ackTimeoutMessage(seq: number): string {
    return (
      `手环 ${this.ackTimeoutMs}ms 内没有应答（seq=${seq}）：确认手环就在旁边且亮屏、蓝牙没断；` +
      '若小米运动健康在后台占着链路，先在 手机设置→应用→小米运动健康→强制停止，再试；' +
      '若手环屏幕显示二维码/「正在配对」= 未绑定状态，先在小米运动健康里重新绑定（绑定后 authkey 会变）'
    );
  }

  private authTimeoutMessage(seconds: number): string {
    return (
      `手环 ${seconds} 秒内没有完成认证：请先在 手机设置→应用→小米运动健康→强制停止` +
      '（它会在后台占用/抢连手环），确认手环亮屏在身边，再点连接；' +
      '若手环屏幕显示二维码/正在配对，先在小米运动健康里重新绑定并重取 authkey；' +
      '若仍失败，核对 authkey（32 位十六进制，来自小米运动健康日志）'
    );
  }
  /** 会话密钥（诊断/排错只读；认证前为 null） */
  get sessionKeys(): SessionKeys | null {
    return this.keys;
  }

  /** 当前基础数据的上报是否已注册（诊断包用） */
  get basicDataReportRegistered(): boolean {
    return this.basicReportRegistered;
  }

  /** 给测试/诊断用：当前累积的 L2 明文（不含认证前握手帧） */
  get captureFrameCount(): number {
    return this.capture.size;
  }
}
