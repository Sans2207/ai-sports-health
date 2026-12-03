/**
 * MockBand —— 小米穿戴「设备端」模拟器：与真实设备走同一套协议
 * （L1 帧 + Ack、L2 通道、kdf_miwear 认证三步、CTR 会话加密、BasicData 上报），
 * 让路径 B 在没有硬件时也能端到端跑通并测试（authkey 校验真实生效，写错就认证失败）。
 *
 * 它本身实现 BandTransport 接口：上层 XiaomiSession 分不清对面是模拟器还是真手环。
 */
import { createHmac, randomBytes } from 'node:crypto';
import { l1Encode, l1TryDecode, L1_TYPE } from '../protocol/l1.ts';
import { l2Decode, l2Encode, L2_CHANNEL, L2_OPCODE, CtrCipher, type CtrIvMode } from '../protocol/l2.ts';
import {
  aes128CcmDecrypt,
  authkeyToBytes,
  buildCcmNonce,
  computeAppSign,
  kdfMiwear,
  type SessionKeys,
} from '../protocol/kdf.ts';
import {
  FITNESS_ID,
  PACKET_TYPE,
  encodeAuthDeviceConfirm,
  encodeAuthDeviceVerify,
  encodeBasicDataReport,
  encodeSportStatus,
  encodeWearPacket,
  protoRoot,
} from '../protocol/wear.ts';
import type { BandTransport } from './types.ts';

const WearPacket = protoRoot.lookupType('WearPacket');

export interface MockBandOptions {
  authKey: string;
  /** BasicData 上报间隔（毫秒） */
  reportIntervalMs?: number;
  /** 模拟 BLE 分片（0/未设 = 不分片） */
  chunkSize?: number;
  /**
   * 会话 CTR 的 IV 取法。**必须与会话侧传进来的同一个值**，
   * 否则 mock 自问自答时两边算不出同一串密钥流。
   * 注意：这正是真机联调会暴露、mock 却永远测不出来的那类问题。
   */
  ctrIvMode?: CtrIvMode;
  /** 故意不响应历史数据命令：用来测"设备无应答"的超时路径 */
  ignoreFitness?: boolean;
}

interface DeviceView {
  type: number;
  id: number;
  account?: {
    auth_app_verify?: { app_random?: Uint8Array };
    auth_app_confirm?: { app_sign?: Uint8Array; encrypt_companion_device?: Uint8Array };
  };
  fitness?: { id?: Uint8Array };
}

export function createMockBandTransport(opts: MockBandOptions): BandTransport {
  const device = new MockDevice(opts);
  let dataCb: ((b: Uint8Array) => void) | null = null;
  let closeCb: ((r: string) => void) | null = null;
  let open = false;

  return {
    label: 'mock-band',
    kind: 'mock',
    async connect() {
      open = true;
      device.attach((bytes) => dataCb?.(bytes));
    },
    write(bytes) {
      if (!open) throw new Error('mock 传输未连接');
      device.feed(bytes);
    },
    onData(cb) {
      dataCb = cb;
    },
    onClose(cb) {
      closeCb = cb;
    },
    async close() {
      open = false;
      device.detach();
      closeCb?.('mock 关闭');
    },
  };
}

class MockDevice {
  private rx = new Uint8Array(0);
  private toApp: ((b: Uint8Array) => void) | null = null;
  private fromAppCipher: CtrCipher | null = null; // app→设备：用 enc 侧密钥解
  private toAppCipher: CtrCipher | null = null; // 设备→app：用 dec 侧密钥发
  private appRandom: Uint8Array = new Uint8Array(16);
  private deviceRandom: Uint8Array = new Uint8Array(16);
  private keys: SessionKeys | null = null;
  private authed = false;
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private state = { steps: 4200, calories: 186, heartRate: 72 };
  private readonly opts: MockBandOptions;

  constructor(opts: MockBandOptions) {
    this.opts = opts;
  }

  attach(sink: (b: Uint8Array) => void): void {
    this.toApp = sink;
  }

  detach(): void {
    this.stopReports();
    this.toApp = null;
  }

  /** app 侧发来的字节流 */
  feed(bytes: Uint8Array): void {
    const merged = new Uint8Array(this.rx.length + bytes.length);
    merged.set(this.rx);
    merged.set(bytes, this.rx.length);
    this.rx = merged;

    for (;;) {
      const r = l1TryDecode(this.rx);
      if ('wantMore' in r) return;
      if ('badMagic' in r || 'badCrc' in r) {
        this.rx = this.rx.slice(1);
        continue;
      }
      this.rx = this.rx.slice(r.consumed);
      if (r.packet.type === L1_TYPE.data) {
        // 先回 Ack（沿用对方 seq），再处理 L2
        this.deliver(l1Encode({ type: L1_TYPE.ack, frx: false, seq: r.packet.seq, payload: new Uint8Array(0) }));
        this.handleData(r.packet.payload);
      }
    }
  }

  private handleData(l1Payload: Uint8Array): void {
    const l2 = l2Decode(l1Payload);
    if (!l2 || l2.channel !== L2_CHANNEL.pb) return;

    let pb = l2.payload;
    if (l2.opcode === L2_OPCODE.writeEnc) {
      if (!this.fromAppCipher) return;
      pb = this.fromAppCipher.update(l2.payload);
    }

    let view: DeviceView;
    try {
      view = WearPacket.decode(Buffer.from(pb)) as unknown as DeviceView;
    } catch {
      return;
    }

    const account = view.account;
    if (account?.auth_app_verify) {
      this.onAuthStep1(new Uint8Array(account.auth_app_verify.app_random ?? new Uint8Array(16)));
      return;
    }
    if (account?.auth_app_confirm) {
      const ok = this.onAuthStep2(account.auth_app_confirm);
      this.authed = ok;
      this.deliverPlaintext(encodeAuthDeviceConfirm(ok));
      return;
    }

    if (view.type === 8) {
      if (view.id === FITNESS_ID.registerBasicDataReport) this.startReports();
      else if (view.id === FITNESS_ID.unregisterBasicDataReport) this.stopReports();
      else if (view.id === FITNESS_ID.getBasicData) this.sendBasicOnce();
      else if (view.id === FITNESS_ID.getSportStatus) this.sendSportStatus();
      else if (view.id === FITNESS_ID.getTodayFitnessIds) {
        if (!this.opts.ignoreFitness) this.sendFitnessIds();
      } else if (view.id === FITNESS_ID.requestFitnessId) {
        if (!this.opts.ignoreFitness) this.sendFitnessFile(view.fitness?.id?.[0] ?? FITNESS_ID.syncSleepResult);
      }
      // CONFIRM_FITNESS_ID 不回执
    }
  }

  /** 模拟「正在户外跑步」：从首次询问起累计一段已进行的运动 */
  private sportStartedAt: number | null = null;

  private sendSportStatus(): void {
    if (this.sportStartedAt == null) this.sportStartedAt = Date.now() - 22 * 60_000; // 已经跑了 22 分钟
    const durationSec = Math.floor((Date.now() - this.sportStartedAt) / 1000);
    const status = encodeSportStatus(1 /* 跑步 */, durationSec, false);
    if (this.authed && this.toAppCipher) {
      this.deliver(
        l1Encode({
          type: L1_TYPE.data,
          frx: false,
          seq: this.nextSeq(),
          payload: l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.writeEnc, payload: this.toAppCipher.update(status) }),
        }),
      );
    } else {
      this.deliverPlaintext(status);
    }
  }

  private onAuthStep1(appRandom: Uint8Array): void {
    this.appRandom = appRandom;
    this.deviceRandom = new Uint8Array(randomBytes(16));
    const secret = authkeyToBytes(this.opts.authKey);
    const keys = kdfMiwear(secret, this.appRandom, this.deviceRandom);
    this.keys = keys;
    this.fromAppCipher = new CtrCipher(keys.encKey, keys.encNonce, this.opts.ctrIvMode ?? 'key');
    this.toAppCipher = new CtrCipher(keys.decKey, keys.decNonce, this.opts.ctrIvMode ?? 'key');

    // 设备签名 = HMAC(dec_key, device_random ‖ app_random)
    const sign = new Uint8Array(
      createHmac('sha256', Buffer.from(keys.decKey))
        .update(Buffer.from(this.deviceRandom))
        .update(Buffer.from(this.appRandom))
        .digest(),
    );
    this.deliverPlaintext(encodeAuthDeviceVerify(this.deviceRandom, sign));
  }

  private onAuthStep2(confirm: { app_sign?: Uint8Array; encrypt_companion_device?: Uint8Array }): boolean {
    if (!this.keys || !confirm.app_sign || !confirm.encrypt_companion_device) return false;
    const expect = computeAppSign(this.keys, this.appRandom, this.deviceRandom);
    if (Buffer.compare(Buffer.from(expect), Buffer.from(confirm.app_sign)) !== 0) return false;
    try {
      // 能解开 companion device（CCM 标签校验通过）即认证通过
      aes128CcmDecrypt(this.keys.encKey, buildCcmNonce(this.keys.encNonce), new Uint8Array(confirm.encrypt_companion_device));
    } catch {
      return false;
    }
    return true;
  }

  private startReports(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.state.steps += Math.floor(Math.random() * 25);
      this.state.calories += Math.random() * 1.2 + 0.2;
      this.state.heartRate = Math.max(55, Math.min(160, this.state.heartRate + (Math.random() * 6 - 3)));
      this.sendBasicOnce();
    }, this.opts.reportIntervalMs ?? 1500);
    this.timer.unref?.();
  }

  private stopReports(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private sendBasicOnce(): void {
    const report = encodeBasicDataReport(FITNESS_ID.reportBasicData, {
      steps: this.state.steps,
      calories: Math.round(this.state.calories),
      distance: Math.round(this.state.steps * 0.7),
      heartRate: Math.round(this.state.heartRate),
      intensity: Math.round(this.state.steps / 100),
      validStand: Math.round(this.state.calories / 30),
    });
    if (this.authed && this.toAppCipher) {
      this.deliver(
        l1Encode({
          type: L1_TYPE.data,
          frx: false,
          seq: this.nextSeq(),
          payload: l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.writeEnc, payload: this.toAppCipher.update(report) }),
        }),
      );
    } else {
      this.deliverPlaintext(report);
    }
  }

  /** 设备回报"今天可同步的历史数据 id"（顺序与真机无关，只保证内容） */
  private sendFitnessIds(): void {
    const ids = Uint8Array.from([FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]);
    this.deliverChannel(
      L2_CHANNEL.pb,
      encodeWearPacket({ type: PACKET_TYPE.fitness, id: FITNESS_ID.requestFitnessIds, fitness: { ids } }),
    );
  }

  /**
   * 在通道 5 上推一段确定性假文件：48 字节 / 3 片 / 每片首字节是分片序号。
   * 内容本身无意义（真机格式未知），只为验证重组、顺序与"静默超时收尾"。
   */
  private sendFitnessFile(fitnessId: number): void {
    const total = 48;
    const chunkSize = 16;
    for (let off = 0; off < total; off += chunkSize) {
      const chunk = new Uint8Array(Math.min(chunkSize, total - off));
      chunk.fill(fitnessId & 0xff);
      chunk[0] = (off / chunkSize) & 0xff;
      this.deliverChannel(L2_CHANNEL.fileFitness, chunk);
    }
  }

  private deliverChannel(channel: number, payload: Uint8Array): void {
    if (this.authed && this.toAppCipher) {
      this.deliver(
        l1Encode({
          type: L1_TYPE.data,
          frx: false,
          seq: this.nextSeq(),
          payload: l2Encode({ channel, opcode: L2_OPCODE.writeEnc, payload: this.toAppCipher.update(payload) }),
        }),
      );
    } else {
      this.deliver(
        l1Encode({
          type: L1_TYPE.data,
          frx: false,
          seq: this.nextSeq(),
          payload: l2Encode({ channel, opcode: L2_OPCODE.write, payload }),
        }),
      );
    }
  }

  private deliverPlaintext(pbBytes: Uint8Array): void {
    this.deliver(
      l1Encode({
        type: L1_TYPE.data,
        frx: false,
        seq: this.nextSeq(),
        payload: l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: pbBytes }),
      }),
    );
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xff;
    return this.seq;
  }

  private deliver(frame: Uint8Array): void {
    if (!this.toApp) return;
    const chunk = this.opts.chunkSize && this.opts.chunkSize > 0 ? this.opts.chunkSize : frame.length;
    for (let i = 0; i < frame.length; i += chunk) {
      this.toApp(frame.slice(i, i + chunk));
    }
  }
}
