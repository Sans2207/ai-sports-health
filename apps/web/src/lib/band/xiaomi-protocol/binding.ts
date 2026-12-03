/**
 * 手机端「本地绑定」会话：连接手环 → 走完 BindLocal v2 五步 → 拿到 authkey。
 *
 * ## 为什么单独一个会话，而不是塞进 XiaomiPhoneSession
 * 两者的**前置条件互斥**：
 *   - 认证会话（XiaomiPhoneSession）要一条**已有 authkey**的链路；
 *   - 绑定会话恰好是在**还没有 authkey**时跑，跑完才产生 authkey。
 * 硬塞进认证会话会把「已认证/未认证」两种状态混在同一个状态机里，真机上出问题时分不清。
 * 所以这里复用同一套 L1/L2 传输，但状态机完全独立；绑定成功后把 authkey 交给上层存盘，
 * 上层需要时再 new 一个 XiaomiPhoneSession 去认证。
 *
 * ## 关键协议细节（真机/逆向事实，见 packages/band-protocol/src/bind.ts）
 * - 绑定阶段的 L2 走 **opcode=write（明文）**：此时还没有会话密钥，不可能加密；
 * - L1 链路握手（L1StartReq/Rsp）**仍然必须先做**，否则设备不处理任何数据帧；
 * - 设备回的 `LocalDeviceConfirm` 之后，app 发 `BindResultV2`，设备再回 `ErrorCode(0)` 才算成功。
 *
 * 这个文件不 import React / Capacitor：`node --test` 可以直接跑（单测用内存 mock transport）。
 */
import {
  L1_CMD_CODE,
  L1_TYPE,
  L2_CHANNEL,
  L2_OPCODE,
  buildBindAppConfirm,
  buildBindAppVerify,
  buildBindResultV2,
  buildBindStartV2,
  buildL1StartReq,
  decodeWearPacket,
  encodeBindResultInfo,
  finishBinding,
  handleBindInfoV2,
  handleLocalDeviceConfirm,
  handleLocalDeviceVerify,
  l1CmdDecode,
  l1Encode,
  l1TryDecode,
  l2Decode,
  l2Encode,
  startBinding,
  type BindingDeviceInfo,
  type BindingExchange,
  type BindingStep,
} from '@ash/band-protocol';
import type { L1Packet } from '@ash/band-protocol';

import type { XiaomiBandTransport } from './transport.ts';
import type { XiaomiLogLevel } from './types.ts';

/** 绑定各步的等待超时（设备要在手环屏幕点确认，所以给得比认证宽松） */
export const BIND_STEP_TIMEOUT_MS: { info: number; deviceVerify: number; deviceConfirm: number; result: number } = {
  /** 等 BindInfoV2（设备收到 BindStartV2 后的回执） */
  info: 8_000,
  /** 等 LocalDeviceVerify（设备算完密钥协商回执） */
  deviceVerify: 8_000,
  /** 等 LocalDeviceConfirm（**要用户在表盘上点确认**，必须给足时间） */
  deviceConfirm: 30_000,
  /** 等最终 ErrorCode 回执 */
  result: 8_000,
} as const;

export interface BindingSessionOptions {
  /** 用户标识（MD5 后发给设备）：不传则用 createDefaultUserId() 生成的随机值 */
  userId: string;
  /** app 设备标识 */
  appDeviceId?: string;
  /** 发给手环的 App 名 */
  deviceName?: string;
  /** BLE 连上后、发 L1StartReq 前的静默期（规避 GATT 栈忙） */
  linkSettleMs?: number;
  /** L1 链路握手单次等待 */
  l1StartTimeoutMs?: number;
  /** 各步等待超时覆盖（默认见 BIND_STEP_TIMEOUT_MS；单测会压短） */
  stepTimeouts?: Partial<typeof BIND_STEP_TIMEOUT_MS>;
}

export type BindingSessionEvent =
  | { type: 'log'; level: XiaomiLogLevel; message: string }
  | { type: 'step'; step: BindingStep; detail: string }
  | { type: 'device-info'; info: BindingDeviceInfo }
  | { type: 'done'; authKey: string; device: BindingDeviceInfo }
  | { type: 'failed'; reason: string };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

export class XiaomiBindingSession {
  private readonly transport: XiaomiBandTransport;
  private readonly opts: BindingSessionOptions;
  private state: 'idle' | 'connecting' | 'binding' | 'done' | 'closed' = 'idle';
  private seq = 0;
  private rxBuffer = new Uint8Array(0);
  private exchange: BindingExchange | null = null;
  private waiters = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private listeners = new Set<(e: BindingSessionEvent) => void>();
  private stepWaiters = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private writeChain: Promise<void> = Promise.resolve();
  private cmdExchanged = false;
  private startWaiter: { resolve: () => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private peerSendTimeoutMs: number | null = null;
  private stopped = false;

  private readonly timeouts: typeof BIND_STEP_TIMEOUT_MS;

  constructor(transport: XiaomiBandTransport, opts: BindingSessionOptions) {
    this.transport = transport;
    this.opts = opts;
    this.timeouts = { ...BIND_STEP_TIMEOUT_MS, ...(opts.stepTimeouts ?? {}) };
  }

  /* ------------------------- 对外 ------------------------- */

  on(cb: (e: BindingSessionEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getStep(): BindingStep {
    return this.exchange?.step ?? 0;
  }

  /**
   * 跑完整轮绑定：连接 → L1 握手 → 五步绑定 → 返回 authkey。
   *
   * 任何一步失败都抛人话 Error（都已带"该怎么做"的指引），**不会**留下半绑定状态。
   */
  async run(): Promise<{ authKey: string; device: BindingDeviceInfo }> {
    if (this.state !== 'idle') throw new Error('绑定会话只能跑一次：请 new 一个新的 XiaomiBindingSession');
    this.state = 'connecting';
    this.transport.onData((bytes) => this.onBytes(bytes));
    this.transport.onClose((reason) => {
      if (this.stopped) return;
      this.log('warn', '链路断开：' + reason);
      this.failAll(new Error('绑定过程中链路断开：' + reason));
    });

    try {
      await this.transport.connect();
    } catch (err) {
      this.state = 'closed';
      throw new Error(
        '连接失败：' + messageOf(err) + '。确认手环在身边、亮屏、**处于未绑定状态（屏幕正常表盘或二维码）**，' +
          '且小米运动健康已强制停止（它会抢链路）',
      );
    }

    if ((this.opts.linkSettleMs ?? 0) > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.opts.linkSettleMs);
        unrefTimer(timer);
      });
    }

    try {
      await this.openL1Link(this.opts.l1StartTimeoutMs ?? 3500);
    } catch (err) {
      this.state = 'closed';
      throw err instanceof Error ? err : new Error(messageOf(err));
    }

    this.state = 'binding';
    return await this.runBindingFlow();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimers();
    try {
      await this.transport.close();
    } catch {
      /* 收尾失败不影响结论 */
    }
  }

  /* ------------------------- 绑定五步 ------------------------- */

  private async runBindingFlow(): Promise<{ authKey: string; device: BindingDeviceInfo }> {
    const started = await startBinding({
      userId: this.opts.userId,
      appDeviceId: this.opts.appDeviceId ?? 'ash-health-phone',
      ...(this.opts.deviceName ? { deviceName: this.opts.deviceName } : {}),
    });
    this.exchange = started.exchange;

    // ⚠️ 等待器必须在**发包之前**注册。
    // 真机上设备回包是异步的、比这里安全；但 BLE 栈完全可能在 write() 的 Promise
    // 还没 resolve 时就把回包推上来（Android 上甚至会在同一个 GATT 回调批次里）。
    // 先注册等待器 = 不会丢回包；后注册则会直接等到超时（单测用同步 mock 逮住了这个竞态）。
    //
    // 步 1：发 BindStartV2（先挂等 BindInfoV2 的等待器）
    const infoPromise = this.waitFor('bind-info', this.timeouts.info, () =>
      '手环没有回设备信息（BindInfoV2）：确认手环屏幕正常、没有被小米运动健康抢走；' +
      '若手环已绑定过，请先在小米运动健康里解绑（解绑后才允许第三方绑定）',
    );
    this.emitStep(1, '已发绑定请求（BindStartV2），等手环回设备信息');
    await this.sendPlain(
      buildBindStartV2({
        hashUserId: started.bindStart.hashUserId,
        deviceName: started.bindStart.deviceName,
        checkDynamicCode: false,
      }),
    );

    // 步 2：等 BindInfoV2 → 回 AppVerify
    const info = (await infoPromise) as BindingDeviceInfo;
    const appVerify = handleBindInfoV2(this.exchange!, info);
    this.emit({ type: 'device-info', info });
    this.emitStep(2, '收到设备信息（' + info.model + ' · ' + info.mac + '），已回 AppVerify');
    const deviceVerifyPromise = this.waitFor('bind-device-verify', this.timeouts.deviceVerify, () =>
      '手环没有回密钥协商结果（LocalDeviceVerify）',
    );
    await this.sendPlain(buildBindAppVerify(appVerify.appDeviceId, appVerify.appPublicKey));

    // 步 3：等 LocalDeviceVerify → 校验签名 + 派生密钥 → 回 AppConfirm
    const deviceVerify = (await deviceVerifyPromise) as {
      devicePublicKey: Uint8Array;
      deviceRandom: Uint8Array;
      deviceSign: Uint8Array;
    };
    const appConfirm = await handleLocalDeviceVerify(this.exchange!, deviceVerify);
    this.emitStep(3, '设备签名校验通过，已派生密钥并回 AppConfirm');
    const deviceConfirmPromise = this.waitFor('bind-device-confirm', this.timeouts.deviceConfirm, () =>
      '手环没有确认绑定（LocalDeviceConfirm）：若屏幕上有确认提示，需要点"确认/✓"；' +
      '没弹提示的话，多半是手环仍处于已绑定状态，先去小米运动健康解绑',
    );
    await this.sendPlain(buildBindAppConfirm(appConfirm.appRandom, appConfirm.appSign));

    // 步 4：等 LocalDeviceConfirm（可能要用户在表盘点确认）
    this.emitStep(4, '等手环确认（**若手环屏幕弹出确认框，请点勾**）');
    const deviceConfirm = (await deviceConfirmPromise) as { confirmResult: boolean };
    const resultV2 = handleLocalDeviceConfirm(this.exchange!, deviceConfirm, (info) =>
      encodeBindResultInfo(info.userId, info.deviceName),
    );
    // 步 5：等 ErrorCode(0)（同样先挂等待器再发包）
    const resultPromise = this.waitFor('bind-result', this.timeouts.result, () =>
      '手环没有回绑定结果（ErrorCode）：绑定可能未完成，重试一次',
    );
    await this.sendPlain(buildBindResultV2(resultV2.encryptResultInfo));
    await resultPromise;

    const bound = finishBinding(this.exchange!);
    this.state = 'done';
    this.emitStep(5, '绑定完成，已拿到 authkey');
    this.emit({ type: 'done', authKey: bound.authKey, device: bound.device });
    return { authKey: bound.authKey, device: bound.device };
  }

  /* ------------------------- 等待器 ------------------------- */

  private waitFor(key: string, timeoutMs: number, timeoutMessage: () => string): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stepWaiters.delete(key);
        reject(new Error(timeoutMessage()));
      }, timeoutMs);
      unrefTimer(timer);
      this.stepWaiters.set(key, { resolve, reject, timer });
    });
  }

  private resolveStep(key: string, value: unknown): void {
    const waiter = this.stepWaiters.get(key);
    if (!waiter) return;
    this.stepWaiters.delete(key);
    clearTimeout(waiter.timer);
    waiter.resolve(value);
  }

  private failAll(err: Error): void {
    for (const [, w] of this.stepWaiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.stepWaiters.clear();
    for (const [, w] of this.waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.waiters.clear();
    this.emit({ type: 'failed', reason: err.message });
  }

  private clearTimers(): void {
    for (const [, w] of this.stepWaiters) clearTimeout(w.timer);
    this.stepWaiters.clear();
    for (const [, w] of this.waiters) clearTimeout(w.timer);
    this.waiters.clear();
    if (this.startWaiter) {
      clearTimeout(this.startWaiter.timer);
      this.startWaiter = null;
    }
  }

  /* ------------------------- L1 / L2 ------------------------- */

  private openL1Link(attemptTimeoutMs: number): Promise<void> {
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
            this.log('warn', 'L1StartRsp 第 ' + attempts + ' 次没等到，重发 L1StartReq');
            sendReq();
            return;
          }
          fail(
            new Error(
              'L1 链路握手超时：手环 ' + attempts * attemptTimeoutMs + 'ms 内没回 L1StartRsp。' +
                '先强制停止小米运动健康（它可能占着链路），确认手环亮屏',
            ),
          );
        }, attemptTimeoutMs);
        unrefTimer(timer);
        this.startWaiter = { resolve, reject: fail, timer };
        const frame = l1Encode({ type: L1_TYPE.cmd, frx: false, seq: 0, payload: buildL1StartReq() });
        this.log('info', 'L1StartReq 帧 ' + frame.length + 'B：' + hexOf(frame));
        this.enqueueWrite(frame).catch((err: unknown) => fail(new Error('发送 L1StartReq 失败：' + messageOf(err))));
      };
      this.log('info', '发送 L1StartReq（链路启动握手）');
      sendReq();
    });
  }

  /** 绑定阶段一律明文 L2（还没有会话密钥） */
  private sendPlain(pbBytes: Uint8Array): Promise<void> {
    const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: pbBytes });
    const seq = this.nextSeq();
    const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq, payload: l2 });
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(seq);
        reject(new Error('等待手环 Ack 超时（seq=' + seq + '）：链路可能被占用或手环忙'));
      }, this.peerSendTimeoutMs ?? 4000);
      unrefTimer(timer);
      this.waiters.set(seq, { resolve, reject, timer });
      this.enqueueWrite(frame).catch((err: unknown) => {
        clearTimeout(timer);
        this.waiters.delete(seq);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private nextSeq(): number {
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0xff;
    return seq;
  }

  private enqueueWrite(frame: Uint8Array): Promise<void> {
    const next = this.writeChain.then(() => this.transport.write(frame));
    this.writeChain = next.catch(() => undefined);
    return next;
  }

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
        this.rxBuffer = this.rxBuffer.slice(1);
        continue;
      }
      if ('badCrc' in result) {
        this.rxBuffer = this.rxBuffer.slice(1);
        continue;
      }
      this.rxBuffer = this.rxBuffer.slice(result.consumed);
      this.handleL1(result.packet);
    }
  }

  private handleL1(packet: L1Packet): void {
    if (packet.type === L1_TYPE.cmd) {
      const fields = l1CmdDecode(packet.payload);
      if (fields?.cmd === L1_CMD_CODE.startRsp) {
        this.cmdExchanged = true;
        if (fields.sendTimeout != null) this.peerSendTimeoutMs = Math.min(10_000, Math.max(2_000, fields.sendTimeout));
        const waiter = this.startWaiter;
        this.startWaiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve();
        }
        this.log('info', 'L1StartRsp 已收到，链路已启动');
      }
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

    if (this.cmdExchanged && !packet.frx) this.ackReceived(packet.seq);

    const l2 = l2Decode(packet.payload);
    if (!l2 || l2.channel !== L2_CHANNEL.pb) return;

    let decoded;
    try {
      decoded = decodeWearPacket(l2.payload);
    } catch {
      return;
    }

    switch (decoded.kind) {
      case 'bind-info-v2': {
        const info: BindingDeviceInfo = {
          serialNumber: decoded.serialNumber,
          mac: decoded.mac,
          model: decoded.model,
          did: decoded.did,
          deviceRandom: decoded.deviceRandom,
          verifyMode: decoded.verifyMode,
          oobMode: decoded.oobMode,
        };
        this.resolveStep('bind-info', info);
        break;
      }
      case 'bind-local-device-verify':
        this.resolveStep('bind-device-verify', {
          devicePublicKey: decoded.devicePublicKey,
          deviceRandom: decoded.deviceRandom,
          deviceSign: decoded.deviceSign,
        });
        break;
      case 'bind-local-device-confirm':
        this.resolveStep('bind-device-confirm', { confirmResult: decoded.confirmResult });
        break;
      case 'account-error':
        if (decoded.code === 0) {
          this.resolveStep('bind-result', { ok: true });
        } else {
          const reason = accountErrorText(decoded.code);
          this.log('error', '手环返回绑定错误码 ' + decoded.code + '：' + reason);
          this.failAll(new Error(reason));
        }
        break;
      default:
        break;
    }
  }

  private ackReceived(seq: number): void {
    const frame = l1Encode({ type: L1_TYPE.ack, frx: false, seq: seq & 0xff, payload: new Uint8Array(0) });
    this.enqueueWrite(frame).catch(() => undefined);
  }

  /* ------------------------- 事件 ------------------------- */

  private emit(e: BindingSessionEvent): void {
    for (const l of this.listeners) l(e);
  }

  private emitStep(step: BindingStep, detail: string): void {
    this.emit({ type: 'step', step, detail });
    this.log('info', detail);
  }

  private log(level: XiaomiLogLevel, message: string): void {
    this.emit({ type: 'log', level, message });
  }
}

/** 绑定流程里设备可能回的业务错误码（Account.ErrorCode） */
export function accountErrorText(code: number): string {
  switch (code) {
    case 1:
      return '手环提示 HAVE_BOUND（已经绑定过）：先在小米运动健康里解绑，再回来绑定';
    case 2:
      return '手环提示 INFO_MISSING：设备信息不完整，重试一次';
    case 3:
      return '手环提示 INVALID_PARAM：参数不合法（app_device_id / user_id 长度或格式）';
    case 6:
      return '手环提示 CANCEL：绑定被取消（可能在手环上点了取消）';
    case 7:
      return '手环提示 VERIFY_ERROR：签名校验失败（协议实现有偏差）';
    case 8:
      return '手环提示 STATE_NOT_MATCH：状态机不匹配，先断开重连再试';
    case 9:
      return '手环提示 USER_CHANGED：设备已绑到别的账号，先在小米运动健康里解绑';
    case 10:
      return '手环提示 CONNECTION_REACH_LIMIT：连接数达到上限，断开其它设备再试';
    default:
      return '手环返回绑定错误码 ' + code + '（未收录，把诊断包发回）';
  }
}
