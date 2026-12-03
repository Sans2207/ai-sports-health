/**
 * 小米穿戴会话（路径 B 的 app 侧）：
 *   字节流 → L1 帧（重组/校验/序号/Ack）→ L2（通道/操作码/会话加解密）→ WearPacket。
 *
 * 生命周期：connect → auth（三步）→ ready；ready 后订阅实时基础数据上报。
 * 发送为「一条在途 + Ack 超时即失败」——两人自用足够；真实链路的 SAR 滑动
 * 窗口是另一层（AstroBox 里也是单独模块），接口已隔离、以后可替换。
 */
import { l1Encode, l1TryDecode, L1_TYPE, type L1Packet } from './l1.ts';
import { CtrCipher, l2Decode, l2Encode, L2_CHANNEL, L2_OPCODE, type CtrIvMode } from './l2.ts';
import { buildConfirmFitnessId, buildRequestFitnessId } from './wear.ts';
import { createCaptureFromEnv, type FrameCapture } from './capture.ts';
import {
  aes128CcmEncrypt,
  authkeyToBytes,
  buildCcmNonce,
  computeAppSign,
  kdfMiwear,
  randomBytes16,
  verifyDeviceSign,
  type SessionKeys,
} from './kdf.ts';
import {
  FITNESS_ID,
  buildAuthConfirm,
  buildAuthVerify,
  buildCompanionDevice,
  buildFitnessRequest,
  decodeWearPacket,
  type BasicData,
} from './wear.ts';
import type { BandTransport } from '../transports/types.ts';

export type SessionEvent =
  | { type: 'status'; state: SessionState; detail?: string }
  | { type: 'basic-data'; data: BasicData; ts: number }
  | { type: 'sport-status'; durationSec: number; paused: boolean; ts: number }
  | { type: 'auth-failed'; reason: string };

export type SessionState = 'idle' | 'connecting' | 'authenticating' | 'ready' | 'closed';

const ACK_TIMEOUT_MS = 4000;

/**
 * 小米 SPP 链路在收任何 L1 帧之前必须先收到的一包「神秘 hello」。
 *
 * 它不是 L1 帧（magic 是 `badc` 而非 0xa5a5）、也没有应答，纯粹是让手环的
 * SPP 解析器进入私有协议模式；不发这一包，后面所有认证包都会被静默丢弃，
 * 表现是「链路是通的，但永远停在 authenticating」。
 *
 * 事实来源：AstroBox-NG `device/xiaomi.rs` 建连后立刻单发这一包，且只对
 * ConnectType::SPP 发送（BLE 链路不需要）。本桥照此实现为常量。
 */
export const SPP_HELLO = new Uint8Array([0xba, 0xdc, 0xfe, 0x00, 0xc0, 0x03, 0x00, 0x00, 0x01, 0x00, 0xef]);

/** 发完 hello 给手环留的切换时间（ms）；AstroBox 侧靠 SAR 队列的排队延迟，这里显式给一个 */
const SPP_HELLO_SETTLE_MS = 120;

export interface SessionOptions {
  /** 会话 CTR 的 IV 取法，默认 'key'（见 l2.ts 的 CtrIvMode 说明） */
  ctrIvMode?: CtrIvMode;
}

export class XiaomiSession {
  private state: SessionState = 'idle';
  private seq = 0;
  private rxBuffer = new Uint8Array(0);
  private keys: SessionKeys | null = null;
  private encCipher: CtrCipher | null = null;
  private decCipher: CtrCipher | null = null;
  private phoneRandom: Uint8Array = new Uint8Array(16);
  private waiters = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private listeners = new Set<(e: SessionEvent) => void>();
  private authDone: { resolve: (ok: boolean) => void } | null = null;
  private basicReportRegistered = false;
  private sportTimer: NodeJS.Timeout | null = null;
  // Node strip-only 模式不支持「参数属性」，用显式字段赋值
  private readonly transport: BandTransport;
  private readonly authKey: string;
  private readonly deviceName: string;
  private readonly ctrIvMode: CtrIvMode;

  constructor(transport: BandTransport, authKey: string, deviceName = 'Ash-Health', opts: SessionOptions = {}) {
    this.transport = transport;
    this.authKey = authKey;
    this.deviceName = deviceName;
    this.ctrIvMode = opts.ctrIvMode ?? 'key';
  }

  on(cb: (e: SessionEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(e: SessionEvent): void {
    for (const cb of this.listeners) cb(e);
  }

  private setState(s: SessionState, detail?: string): void {
    this.state = s;
    this.emit({ type: 'status', state: s, detail });
  }

  getState(): SessionState {
    return this.state;
  }

  async start(): Promise<void> {
    this.setState('connecting');
    this.transport.onData((bytes) => this.onBytes(bytes));
    this.transport.onClose((reason) => this.setState('closed', reason));
    await this.transport.connect();

    // SPP 链路必须先敲 hello，否则手环不解析后续任何包（BLE 不需要）
    if (this.transport.kind === 'spp') {
      await this.transport.write(SPP_HELLO);
      await new Promise((r) => setTimeout(r, SPP_HELLO_SETTLE_MS));
    }

    this.setState('authenticating');
    this.phoneRandom = randomBytes16();
    const ok = await new Promise<boolean>((resolve) => {
      this.authDone = { resolve };
      this.sendL1(buildAuthVerify(this.phoneRandom)).catch((err: unknown) => {
        this.authDone?.resolve(false);
        this.authDone = null;
        this.emit({ type: 'auth-failed', reason: err instanceof Error ? err.message : String(err) });
      });
    });
    if (!ok) {
      this.setState('closed', '认证失败');
      throw new Error('认证失败');
    }

    this.setState('ready');
    await this.ensureBasicReport();
    this.startSportPolling();
  }

  /** 运动状态每 60 秒问一次：手环"正在锻炼"时 duration 会持续增长，静止时是 0/无活动 */
  private startSportPolling(): void {
    if (this.sportTimer) return;
    const tick = () => {
      this.requestSportStatus().catch(() => {
        /* 单次失败不打断会话；下一轮再试 */
      });
    };
    tick();
    this.sportTimer = setInterval(tick, 60_000);
    this.sportTimer.unref?.();
  }

  async requestSportStatus(): Promise<void> {
    await this.sendL2(buildFitnessRequest(FITNESS_ID.getSportStatus));
  }

  async stop(): Promise<void> {
    if (this.sportTimer) {
      clearInterval(this.sportTimer);
      this.sportTimer = null;
    }
    if (this.basicReportRegistered) {
      try {
        await this.sendL2(buildFitnessRequest(FITNESS_ID.unregisterBasicDataReport));
      } catch {
        /* 断链时忽略 */
      }
      this.basicReportRegistered = false;
    }
    for (const w of this.waiters.values()) clearTimeout(w.timer);
    this.waiters.clear();
    await this.transport.close();
    this.setState('closed', '主动断开');
  }

  /** 请求一次今日基础数据（步数/热量/心率快照） */
  async requestBasicOnce(): Promise<void> {
    await this.sendL2(buildFitnessRequest(FITNESS_ID.getBasicData));
  }

  private async ensureBasicReport(): Promise<void> {
    if (this.basicReportRegistered) return;
    await this.sendL2(buildFitnessRequest(FITNESS_ID.registerBasicDataReport));
    this.basicReportRegistered = true;
  }

  /* ------------------- 历史数据同步（FITNESS） ------------------- */

  private capture: FrameCapture | null = createCaptureFromEnv();
  /** 认证三步全部通过后才允许取证（密钥就绪 != 认证完成） */
  private authed = false;

  private idsWaiter: { resolve: (ids: number[]) => void; timer: NodeJS.Timeout } | null = null;
  private fileWaiter:
    | { resolve: (r: { bytes: Uint8Array; chunks: number }) => void; chunks: Uint8Array[]; timer: NodeJS.Timeout; idleMs: number }
    | null = null;

  /** 问设备"今天有哪些历史数据可同步"；返回的是 FitnessID 数值列表 */
  async getTodayFitnessIds(timeoutMs = 5000): Promise<number[]> {
    if (this.idsWaiter) throw new Error('上一次 id 查询还没结束');
    return await new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.idsWaiter = null;
        reject(new Error(`手环 ${timeoutMs}ms 内没回 id 列表`));
      }, timeoutMs);
      timer.unref?.();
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
   * ⚠️ **结束条件目前是"静默超时"**：真机用什么标记一包结束（包尾序号/长度头）未知，
   * proto 里没有、AstroBox 也没消费方。第一次联调务必开抓包，看清帧结构后再替换。
   */
  async fetchFitnessFile(fitnessId: number, idleMs = 1200, firstTimeoutMs = 5000): Promise<{ bytes: Uint8Array; chunks: number }> {
    if (this.fileWaiter) throw new Error('上一次文件接收还没结束');
    const result = await new Promise<{ bytes: Uint8Array; chunks: number }>((resolve, reject) => {
      const finish = () => {
        if (!this.fileWaiter) return;
        clearTimeout(this.fileWaiter.timer);
        const chunks = this.fileWaiter.chunks;
        this.fileWaiter = null;
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          bytes.set(c, off);
          off += c.length;
        }
        if (chunks.length === 0) reject(new Error(`数据 ${fitnessId}：设备没有推送任何文件分片`));
        else resolve({ bytes, chunks: chunks.length });
      };
      const timer = setTimeout(finish, firstTimeoutMs);
      timer.unref?.();
      this.fileWaiter = { resolve, chunks: [], timer, idleMs };
      this.sendL2(buildRequestFitnessId(fitnessId)).catch((err: unknown) => {
        if (this.fileWaiter) clearTimeout(this.fileWaiter.timer);
        this.fileWaiter = null;
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
    return result;
  }

  async confirmFitnessId(fitnessId: number): Promise<void> {
    await this.sendL2(buildConfirmFitnessId(fitnessId));
  }

  /** 串起"问 id → 逐条取文件 → 确认"；任何一条失败就停在该条 */
  async syncFitness(ids?: number[], idleMs = 1200): Promise<Array<{ id: number; bytes: number; chunks: number }>> {
    const target = ids && ids.length > 0 ? ids : await this.getTodayFitnessIds();
    const out: Array<{ id: number; bytes: number; chunks: number }> = [];
    for (const id of target) {
      const file = await this.fetchFitnessFile(id, idleMs);
      await this.confirmFitnessId(id);
      out.push({ id, bytes: file.bytes.length, chunks: file.chunks });
    }
    return out;
  }

  private onFitnessFileChunk(data: Uint8Array): void {
    const waiter = this.fileWaiter;
    if (!waiter) return;
    waiter.chunks.push(data);
    clearTimeout(waiter.timer);
    // 每收到一包就把"静默超时"重置；最后一包之后再静默 idleMs 才算结束
    waiter.timer = setTimeout(() => {
      const w = this.fileWaiter;
      if (!w) return;
      clearTimeout(w.timer);
      const chunks = w.chunks;
      this.fileWaiter = null;
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const bytes = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        bytes.set(c, off);
        off += c.length;
      }
      w.resolve({ bytes, chunks: chunks.length });
    }, waiter.idleMs);
    waiter.timer.unref?.();
  }

  /* ------------------------- 发送 ------------------------- */

  private async sendL2(pbBytes: Uint8Array): Promise<void> {
    const encrypted = this.encCipher != null;
    // 取证只写认证后的明文；认证前（keys 为空）一律不落盘
    if (this.authed) this.capture?.push('tx', L2_CHANNEL.pb, L2_OPCODE.writeEnc, pbBytes);
    const payload = encrypted ? this.encCipher!.update(pbBytes) : pbBytes;
    const l2 = l2Encode({
      channel: L2_CHANNEL.pb,
      opcode: encrypted ? L2_OPCODE.writeEnc : L2_OPCODE.write,
      payload,
    });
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
        reject(new Error(`设备 ${this.transport.label} 对 seq=${seq} 无应答（${ACK_TIMEOUT_MS}ms 超时）`));
      }, ACK_TIMEOUT_MS);
      this.waiters.set(seq, { resolve, reject, timer });
      Promise.resolve(this.transport.write(frame)).catch((err: unknown) => {
        clearTimeout(timer);
        this.waiters.delete(seq);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xff;
    return this.seq;
  }

  /* ------------------------- 接收 ------------------------- */

  private onBytes(chunk: Uint8Array): void {
    const merged = new Uint8Array(this.rxBuffer.length + chunk.length);
    merged.set(this.rxBuffer);
    merged.set(chunk, this.rxBuffer.length);
    this.rxBuffer = merged;

    for (;;) {
      const r = l1TryDecode(this.rxBuffer);
      if ('wantMore' in r) return;
      if ('badMagic' in r) {
        // 跳 1 字节重新同步（丢弃噪声字节）
        this.rxBuffer = this.rxBuffer.slice(1);
        continue;
      }
      if ('badCrc' in r) {
        const len = this.rxBuffer.length >= 6 ? new DataView(this.rxBuffer.buffer, this.rxBuffer.byteOffset, 6).getUint16(4, true) : 0;
        this.rxBuffer = this.rxBuffer.slice(Math.min(8 + len, this.rxBuffer.length));
        continue;
      }
      this.rxBuffer = this.rxBuffer.slice(r.consumed);
      this.handleL1(r.packet);
    }
  }

  private handleL1(pkt: L1Packet): void {
    if (pkt.type === L1_TYPE.ack) {
      const w = this.waiters.get(pkt.seq);
      if (w) {
        clearTimeout(w.timer);
        this.waiters.delete(pkt.seq);
        w.resolve();
      }
      return;
    }
    if (pkt.type !== L1_TYPE.data) return;

    const l2 = l2Decode(pkt.payload);
    if (!l2) return;

    // 历史数据文件流走独立通道；和 pb 一样是会话加密的
    if (l2.channel === L2_CHANNEL.fileFitness) {
      if (l2.opcode === L2_OPCODE.writeEnc) {
        if (!this.decCipher) return;
        const plain = this.decCipher.update(l2.payload);
        if (this.authed) this.capture?.push('rx', l2.channel, l2.opcode, plain);
        this.onFitnessFileChunk(plain);
      } else {
        if (this.authed) this.capture?.push('rx', l2.channel, l2.opcode, l2.payload);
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
    if (this.authed) this.capture?.push('rx', l2.channel, l2.opcode, pbBytes);

    let decoded;
    try {
      decoded = decodeWearPacket(pbBytes);
    } catch {
      return;
    }

    switch (decoded.kind) {
      case 'auth-device-verify':
        this.onDeviceVerify(decoded.deviceRandom, decoded.deviceSign).catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          this.emit({ type: 'auth-failed', reason });
          this.authDone?.resolve(false);
          this.authDone = null;
        });
        break;
      case 'auth-device-confirm':
        if (this.authDone) {
          if (decoded.confirmResult) {
            this.authed = true;
            this.authDone.resolve(true);
          } else {
            this.emit({ type: 'auth-failed', reason: '设备拒绝了认证确认（confirm_result=false）' });
            this.authDone.resolve(false);
          }
          this.authDone = null;
        }
        break;
      case 'account-error':
        if (this.authDone) {
          this.emit({ type: 'auth-failed', reason: `账号错误码 ${decoded.code}（通常是 authkey 不对）` });
          this.authDone.resolve(false);
          this.authDone = null;
        }
        break;
      case 'basic-data':
        this.emit({ type: 'basic-data', data: decoded.data, ts: Date.now() });
        break;
      case 'sport-status':
        this.emit({ type: 'sport-status', durationSec: decoded.durationSec, paused: decoded.paused, ts: Date.now() });
        break;
      case 'fitness-ids': {
        const w = this.idsWaiter;
        if (w) {
          clearTimeout(w.timer);
          this.idsWaiter = null;
          w.resolve(decoded.ids);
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
    const secret = authkeyToBytes(this.authKey);
    const keys = kdfMiwear(secret, this.phoneRandom, deviceRandom);
    if (!verifyDeviceSign(keys, deviceRandom, this.phoneRandom, deviceSign)) {
      throw new Error('设备签名校验不通过，请核对 authkey（32 位十六进制 token）');
    }

    this.keys = keys;
    this.encCipher = new CtrCipher(keys.encKey, keys.encNonce, this.ctrIvMode);
    this.decCipher = new CtrCipher(keys.decKey, keys.decNonce, this.ctrIvMode);

    const appSign = computeAppSign(keys, this.phoneRandom, deviceRandom);
    const encCompanion = aes128CcmEncrypt(keys.encKey, buildCcmNonce(keys.encNonce), buildCompanionDevice(this.deviceName));
    await this.sendL1(buildAuthConfirm(appSign, encCompanion));
  }

  get sessionKeys(): SessionKeys | null {
    return this.keys;
  }
}
