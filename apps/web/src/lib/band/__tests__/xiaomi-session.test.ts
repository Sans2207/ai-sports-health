/**
 * `XiaomiPhoneSession` 单测（`pnpm --filter @ash/web test` 会带上这个文件）。
 *
 * 真机 BLE 在本机验证不了（缺 Android SDK、也扫不到手环），但**协议语义**是纯逻辑：
 * 用内存 mock transport 模拟设备端（L1 帧/Ack、L2 通道、kdf 认证三步、CTR 会话加密、
 * 通道 5 推文件），就能把"认证成功 / authkey 错 / 设备不应答 / 历史文件分片 /
 * 认证前取证必须为空"这些真机最难复现的路径在 Node 里钉死。
 *
 * mock 的写法参照 `services/device-bridge/src/transports/mock.ts`（精简版），
 * 但只用共享包 `@ash/band-protocol` 的纯 JS 实现——和手机 App 跑的是同一份协议代码。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CtrCipher,
  FITNESS_ID,
  L1_CMD_CODE,
  L1_TYPE,
  L2_CHANNEL,
  L2_OPCODE,
  PACKET_TYPE,
  aes128CcmDecrypt,
  authkeyToBytes,
  buildCcmNonce,
  computeAppSign,
  encodeAuthDeviceConfirm,
  encodeAuthDeviceVerify,
  encodeBasicDataReport,
  encodeSportStatus,
  encodeWearPacket,
  hmacSha256,
  kdfMiwear,
  l1CmdDecode,
  l1CmdEncode,
  l1Encode,
  l1TryDecode,
  l2Decode,
  l2Encode,
  protoRoot,
  randomBytes16,
  type SessionKeys,
} from '@ash/band-protocol';

import { XiaomiPhoneSession } from '../xiaomi-protocol/session.ts';
import type { XiaomiBandTransport } from '../xiaomi-protocol/transport.ts';
import type { XiaomiSessionEvent, XiaomiSyncProgress } from '../xiaomi-protocol/types.ts';

/** 测试用 authkey（假值，32 位十六进制；和任何真机 token 无关） */
const GOOD_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const WRONG_KEY = 'ffeeddccbbaa99887766554433221100';

const WearPacket = protoRoot.lookupType('WearPacket');

/* ------------------------------------------------------------------ */
/* 设备端 mock：与真机走同一套协议                                       */
/* ------------------------------------------------------------------ */

interface MockDeviceOptions {
  authKey: string;
  /** 模拟 BLE 分片（0/未设 = 不分片） */
  chunkSize?: number;
  /** 设备在最后一步回 confirm_result=false */
  rejectConfirm?: boolean;
  /** 不回应第一步 auth verify（模拟"手环完全不应答"） */
  ignoreVerify?: boolean;
  /** 不回应历史数据命令（模拟 fetch 超时） */
  ignoreFitness?: boolean;
  /** 认证完成后不再回 Ack（模拟单条命令 Ack 超时） */
  dropAcksAfterAuth?: boolean;
  /** 注册基础数据上报后自动推一帧（默认 true） */
  reportAfterRegister?: boolean;
  /** 在第一帧之前插入噪声字节，测 L1 重同步 */
  noisePrefix?: Uint8Array;
  /** 不回应 L1StartReq（模拟"BLE 连上了但私有协议通道没启动"） */
  ignoreStartRsp?: boolean;
  /** L1StartRsp 里带不带 send_timeout（默认不带：测试沿用构造参数里的短 Ack 超时） */
  startRspSendTimeout?: number;
}

interface WearView {
  type: number;
  id: number;
  account?: {
    auth_app_verify?: { app_random?: Uint8Array };
    auth_app_confirm?: { app_sign?: Uint8Array; encrypt_companion_device?: Uint8Array };
  };
  fitness?: { id?: Uint8Array };
}

/** 设备端状态机（精简自 device-bridge 的 MockDevice） */
class MockDevice {
  authed = false;
  /** 收到的 L1 data 帧序号（按到达顺序，验证 seq & 0xff 用） */
  receivedSeqs: number[] = [];
  /** 收到过几条 L1StartReq（握手重发次数也靠它看） */
  startReqs = 0;
  /** 收到的主机 L1 Ack 序号（验证"设备数据帧要回 Ack"这条真机约定） */
  receivedAcks: number[] = [];
  idsRequests = 0;
  fileRequests: number[] = [];

  private rx = new Uint8Array(0);
  private toApp: ((bytes: Uint8Array) => void) | null = null;
  /** 会话在收帧回调里同步回 Ack 会重入 feed：用队列拍平（真机走异步 BLE 写，不会重入） */
  private feeding = false;
  private pendingFeeds: Uint8Array[] = [];
  private fromAppCipher: CtrCipher | null = null;
  private toAppCipher: CtrCipher | null = null;
  private appRandom: Uint8Array = new Uint8Array(16);
  private deviceRandom: Uint8Array = new Uint8Array(16);
  private keys: SessionKeys | null = null;
  private seq = 0;
  private registered = false;
  private noiseSent = false;
  private readonly opts: MockDeviceOptions;

  constructor(opts: MockDeviceOptions) {
    this.opts = opts;
  }

  attach(sink: (bytes: Uint8Array) => void): void {
    this.toApp = sink;
  }

  detach(): void {
    this.toApp = null;
  }

  /** app 侧发来的字节流：先按 L1 解帧、回 Ack，再处理 L2 */
  feed(bytes: Uint8Array): void {
    this.pendingFeeds.push(bytes);
    if (this.feeding) return;
    this.feeding = true;
    try {
      while (this.pendingFeeds.length > 0) {
        this.feedOne(this.pendingFeeds.shift()!);
      }
    } finally {
      this.feeding = false;
    }
  }

  private feedOne(bytes: Uint8Array): void {
    const merged = new Uint8Array(this.rx.length + bytes.length);
    merged.set(this.rx);
    merged.set(bytes, this.rx.length);
    this.rx = merged;

    for (;;) {
      const result = l1TryDecode(this.rx);
      if ('wantMore' in result) return;
      if ('badMagic' in result || 'badCrc' in result) {
        this.rx = this.rx.slice(1);
        continue;
      }
      this.rx = this.rx.slice(result.consumed);
      if (result.packet.type === L1_TYPE.cmd) {
        this.onCmd(result.packet.payload);
        continue;
      }
      if (result.packet.type === L1_TYPE.ack) {
        this.receivedAcks.push(result.packet.seq);
        continue;
      }
      if (result.packet.type !== L1_TYPE.data) continue;
      this.receivedSeqs.push(result.packet.seq);
      // 先回 Ack（沿用对方 seq），再处理 L2
      if (!(this.authed && this.opts.dropAcksAfterAuth)) {
        this.deliver(
          l1Encode({ type: L1_TYPE.ack, frx: false, seq: result.packet.seq, payload: new Uint8Array(0) }),
        );
      }
      this.handleData(result.packet.payload);
    }
  }

  /** L1 命令帧：真机只有 L1StartReq 之后才会处理数据帧，mock 也照此顺序回 Rsp */
  private onCmd(payload: Uint8Array): void {
    const cmd = l1CmdDecode(payload);
    if (!cmd || cmd.cmd !== L1_CMD_CODE.startReq) return;
    this.startReqs += 1;
    if (this.opts.ignoreStartRsp) return;
    this.deliver(
      l1Encode({
        type: L1_TYPE.cmd,
        frx: false,
        seq: 0,
        payload: l1CmdEncode({
          cmd: L1_CMD_CODE.startRsp,
          txWin: 32,
          ...(this.opts.startRspSendTimeout != null ? { sendTimeout: this.opts.startRspSendTimeout } : {}),
        }),
      }),
    );
  }

  private handleData(l1Payload: Uint8Array): void {
    const l2 = l2Decode(l1Payload);
    if (!l2 || l2.channel !== L2_CHANNEL.pb) return;

    let pb = l2.payload;
    if (l2.opcode === L2_OPCODE.writeEnc) {
      if (!this.fromAppCipher) return;
      pb = this.fromAppCipher.update(l2.payload);
    }

    let view: WearView;
    try {
      view = WearPacket.decode(pb) as unknown as WearView;
    } catch {
      return;
    }

    const account = view.account;
    if (account?.auth_app_verify) {
      if (this.opts.ignoreVerify) return;
      this.onAuthStep1(new Uint8Array(account.auth_app_verify.app_random ?? new Uint8Array(16)));
      return;
    }
    if (account?.auth_app_confirm) {
      const ok = this.onAuthStep2(account.auth_app_confirm);
      this.authed = ok;
      this.deliverPlaintext(encodeAuthDeviceConfirm(ok));
      return;
    }

    if (view.type !== PACKET_TYPE.fitness) return;
    switch (view.id) {
      case FITNESS_ID.registerBasicDataReport:
        this.registered = true;
        if (this.opts.reportAfterRegister !== false) this.sendBasic(72);
        break;
      case FITNESS_ID.unregisterBasicDataReport:
        this.registered = false;
        break;
      case FITNESS_ID.getBasicData:
        this.sendBasic(72);
        break;
      case FITNESS_ID.getSportStatus:
        this.deliverPb(encodeSportStatus(1, 600, false));
        break;
      case FITNESS_ID.getTodayFitnessIds:
        this.idsRequests += 1;
        if (!this.opts.ignoreFitness) this.sendFitnessIds();
        break;
      case FITNESS_ID.requestFitnessId: {
        const id = view.fitness?.id?.[0] ?? FITNESS_ID.syncSleepResult;
        this.fileRequests.push(id);
        if (!this.opts.ignoreFitness) this.sendFitnessFile(id);
        break;
      }
      default:
        break;
    }
  }

  private onAuthStep1(appRandom: Uint8Array): void {
    this.appRandom = appRandom;
    this.deviceRandom = randomBytes16();
    const secret = authkeyToBytes(this.opts.authKey);
    const keys = kdfMiwear(secret, this.appRandom, this.deviceRandom);
    this.keys = keys;
    this.fromAppCipher = new CtrCipher(keys.encKey, keys.encNonce, 'key');
    this.toAppCipher = new CtrCipher(keys.decKey, keys.decNonce, 'key');
    // 设备签名 = HMAC(dec_key, device_random ‖ app_random)（方向不能反）
    const sign = hmacSha256(keys.decKey, this.deviceRandom, this.appRandom);
    this.deliverPlaintext(encodeAuthDeviceVerify(this.deviceRandom, sign));
  }

  private onAuthStep2(confirm: { app_sign?: Uint8Array; encrypt_companion_device?: Uint8Array }): boolean {
    if (this.opts.rejectConfirm) return false;
    if (!this.keys || !confirm.app_sign || !confirm.encrypt_companion_device) return false;
    const expect = computeAppSign(this.keys, this.appRandom, this.deviceRandom);
    if (Buffer.compare(Buffer.from(expect), Buffer.from(confirm.app_sign)) !== 0) return false;
    try {
      // 能解开 companion device（CCM 4B tag 校验通过）即认证通过
      aes128CcmDecrypt(
        this.keys.encKey,
        buildCcmNonce(this.keys.encNonce),
        new Uint8Array(confirm.encrypt_companion_device),
      );
    } catch {
      return false;
    }
    return true;
  }

  private sendBasic(heartRate: number): void {
    this.deliverPb(
      encodeBasicDataReport(FITNESS_ID.reportBasicData, {
        steps: 4200,
        calories: 186,
        distance: 2940,
        heartRate,
        intensity: 42,
        validStand: 6,
      }),
    );
  }

  private sendFitnessIds(): void {
    const ids = Uint8Array.from([FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]);
    this.deliverPb(encodeWearPacket({ type: PACKET_TYPE.fitness, id: FITNESS_ID.requestFitnessIds, fitness: { ids } }));
  }

  /** 通道 5 上推确定性假文件：48 字节 / 3 片 / 每片首字节是分片序号（格式本身未知） */
  private sendFitnessFile(fitnessId: number): void {
    const total = 48;
    const chunkSize = 16;
    for (let offset = 0; offset < total; offset += chunkSize) {
      const chunk = new Uint8Array(Math.min(chunkSize, total - offset));
      chunk.fill(fitnessId & 0xff);
      chunk[0] = (offset / chunkSize) & 0xff;
      this.deliverFileChunk(chunk);
    }
  }

  /** 设备 → app：认证后走加密通道（dec 侧密钥） */
  private deliverPb(pb: Uint8Array): void {
    const encrypted = this.authed && this.toAppCipher != null;
    const opcode = encrypted ? L2_OPCODE.writeEnc : L2_OPCODE.write;
    const payload = encrypted ? this.toAppCipher!.update(pb) : pb;
    this.deliver(
      l1Encode({
        type: L1_TYPE.data,
        frx: false,
        seq: this.nextSeq(),
        payload: l2Encode({ channel: L2_CHANNEL.pb, opcode, payload }),
      }),
    );
  }

  private deliverFileChunk(chunk: Uint8Array): void {
    const encrypted = this.authed && this.toAppCipher != null;
    const opcode = encrypted ? L2_OPCODE.writeEnc : L2_OPCODE.write;
    const payload = encrypted ? this.toAppCipher!.update(chunk) : chunk;
    this.deliver(
      l1Encode({
        type: L1_TYPE.data,
        frx: false,
        seq: this.nextSeq(),
        payload: l2Encode({ channel: L2_CHANNEL.fileFitness, opcode, payload }),
      }),
    );
  }

  private deliverPlaintext(pb: Uint8Array): void {
    this.deliver(
      l1Encode({
        type: L1_TYPE.data,
        frx: false,
        seq: this.nextSeq(),
        payload: l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: pb }),
      }),
    );
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xff;
    return this.seq;
  }

  private deliver(frame: Uint8Array): void {
    if (!this.toApp) return;
    // 第一帧之前掺噪声：验证会话的「badMagic 跳 1 字节重同步」
    if (this.opts.noisePrefix && !this.noiseSent) {
      this.noiseSent = true;
      this.toApp(this.opts.noisePrefix);
    }
    const chunk = this.opts.chunkSize && this.opts.chunkSize > 0 ? this.opts.chunkSize : frame.length;
    for (let offset = 0; offset < frame.length; offset += chunk) {
      this.toApp(frame.slice(offset, offset + chunk));
    }
  }
}

interface MockTransport {
  transport: XiaomiBandTransport;
  device: MockDevice;
}

function createMockTransport(opts: MockDeviceOptions): MockTransport {
  const device = new MockDevice(opts);
  let dataCb: ((bytes: Uint8Array) => void) | null = null;
  let closeCb: ((reason: string) => void) | null = null;
  let open = false;

  const transport: XiaomiBandTransport = {
    kind: 'capacitor-ble',
    label: 'mock-band',
    async connect() {
      open = true;
      device.attach((bytes) => dataCb?.(bytes));
    },
    async write(bytes: Uint8Array) {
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
  return { transport, device };
}

/** 测试统一用快超时：真机默认值（Ack 4s / 认证 10s）照常保留在实现里 */
function newSession(
  transport: XiaomiBandTransport,
  authKey = GOOD_KEY,
  overrides: Partial<{ authTimeoutMs: number; ackTimeoutMs: number; l1StartTimeoutMs: number }> = {},
): XiaomiPhoneSession {
  return new XiaomiPhoneSession(transport, authKey, {
    authTimeoutMs: overrides.authTimeoutMs ?? 800,
    ackTimeoutMs: overrides.ackTimeoutMs ?? 300,
    l1StartTimeoutMs: overrides.l1StartTimeoutMs ?? 200,
    // 轮询间隔拉大：测试只关心 ready 后那一次，不想让 60s 定时器干扰
    sportPollMs: 3_600_000,
    captureCapacity: 400,
  });
}

function collectEvents(session: XiaomiPhoneSession): XiaomiSessionEvent[] {
  const events: XiaomiSessionEvent[] = [];
  session.on((event) => events.push(event));
  return events;
}

/* ------------------------------------------------------------------ */
/* 认证                                                                */
/* ------------------------------------------------------------------ */

test('认证三步全过 → ready；自动注册基础数据上报并收到心率', async () => {
  const { transport, device } = createMockTransport({ authKey: GOOD_KEY });
  const session = newSession(transport);
  const events = collectEvents(session);
  try {
    await session.start();

    assert.equal(device.startReqs, 1, '连上后必须先发一次 L1StartReq 握手');
    assert.ok(device.receivedAcks.length > 0, '设备发来的数据帧要由主机回 L1 Ack');

    assert.equal(session.getState(), 'ready');
    assert.equal(session.isReady(), true);
    assert.equal(session.getAuthStep(), 3);
    assert.ok(session.sessionKeys, '认证成功后应持有会话密钥');
    assert.deepEqual(
      session.getAuthTimeline().map((entry) => entry.step),
      [1, 2, 3],
    );

    const basic = events.find((event) => event.type === 'basic-data');
    assert.ok(basic, '注册基础数据上报后设备推的那帧应被解出来');
    if (basic?.type === 'basic-data') {
      assert.equal(basic.data.heartRate, 72);
      assert.equal(basic.data.steps, 4200);
    }
    assert.ok(session.basicDataReportRegistered, 'ready 后应已注册基础数据上报');

    // 认证三步全过之后才有取证帧
    const stats = session.captureStats();
    assert.ok(stats.frames > 0, `认证后应有取证帧，实际 ${stats.frames}`);
    assert.ok(stats.ch1 > 0, '设备→app 的 pb 帧应计入 ch1');
    assert.ok(stats.tx > 0 && stats.rx > 0);
  } finally {
    await session.stop();
  }
});

test('L1 链路握手：设备不回 L1StartRsp → 明确报错并重发一次（不静默等到认证超时）', async () => {
  const { transport, device } = createMockTransport({ authKey: GOOD_KEY, ignoreStartRsp: true });
  const session = newSession(transport);
  try {
    await assert.rejects(
      () => session.start(),
      /L1 链路握手超时/,
      '没握手就发认证帧是之前真机失败的原因，必须给出这条明确错误',
    );
    assert.equal(device.startReqs, 2, '第一次没等到 Rsp 应重发一次 L1StartReq');
    assert.equal(session.getState(), 'closed');
    assert.equal(session.isReady(), false);
  } finally {
    await session.stop().catch(() => undefined);
  }
});

test('authkey 不对 → 验签失败，错误可读且取证为空', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY });
  const session = newSession(transport, WRONG_KEY);
  const events = collectEvents(session);
  try {
    await assert.rejects(session.start(), /authkey/);
    assert.equal(session.getState(), 'closed');

    const failure = events.find((event) => event.type === 'auth-failed');
    assert.ok(failure, '必须有 auth-failed 事件');
    if (failure?.type === 'auth-failed') assert.match(failure.reason, /签名校验不通过/);

    const errorLines = events.filter((event) => event.type === 'log' && event.level === 'error');
    assert.ok(errorLines.length > 0, '失败必须留下 error 级日志');
    assert.match(
      errorLines.map((event) => (event.type === 'log' ? event.message : '')).join('\n'),
      /authkey/,
    );

    // 认证没通过 → 一帧都不许取证
    assert.equal(session.captureStats().frames, 0);
    assert.equal(session.exportCaptureJsonl(), '');
  } finally {
    await session.stop();
  }
});

test('authkey 格式不对 → 明确指出是格式问题', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY });
  const session = newSession(transport, 'not-a-hex-key');
  try {
    await assert.rejects(session.start(), /authkey 格式不对/);
    assert.equal(session.getState(), 'closed');
  } finally {
    await session.stop();
  }
});

test('设备完全不应答 → 认证整体超时，文案要求先强制停止小米运动健康', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY, ignoreVerify: true });
  const session = newSession(transport, GOOD_KEY, { authTimeoutMs: 150 });
  try {
    await assert.rejects(session.start(), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /没有完成认证/);
      assert.match(err.message, /小米运动健康/);
      assert.match(err.message, /强制停止/);
      return true;
    });
    assert.equal(session.getState(), 'closed');
    assert.equal(session.captureStats().frames, 0);
  } finally {
    await session.stop();
  }
});

test('设备拒绝认证确认 → confirm_result=false 的人话错误', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY, rejectConfirm: true });
  const session = newSession(transport);
  const events = collectEvents(session);
  try {
    await assert.rejects(session.start(), /拒绝/);
    const failure = events.find((event) => event.type === 'auth-failed');
    if (failure?.type === 'auth-failed') assert.match(failure.reason, /confirm_result=false/);
    // 三步走到第 2 步（确认已发）但没认证完成 → 取证仍为空
    assert.equal(session.captureStats().frames, 0);
  } finally {
    await session.stop();
  }
});

test('L1 收流重同步：认证帧前面掺噪声字节也能连上', async () => {
  const noisePrefix = Uint8Array.from([0x00, 0xde, 0xad, 0xa5]);
  const { transport } = createMockTransport({ authKey: GOOD_KEY, noisePrefix });
  const session = newSession(transport);
  try {
    await session.start();
    assert.equal(session.getState(), 'ready');
  } finally {
    await session.stop();
  }
});

test('Ack 超时 → 可读错误且提示小米运动健康（4s 是默认值，测试用短值）', async () => {
  const { transport } = createMockTransport({
    authKey: GOOD_KEY,
    dropAcksAfterAuth: true,
    reportAfterRegister: false,
  });
  const session = newSession(transport, GOOD_KEY, { ackTimeoutMs: 120 });
  try {
    // start 里 register/basic/运动状态三次都会超时，但都被降级成 warn，start 仍成功
    await session.start();
    assert.equal(session.getState(), 'ready');
    await assert.rejects(session.requestBasicOnce(), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /没有应答/);
      assert.match(err.message, /小米运动健康/);
      return true;
    });
  } finally {
    await session.stop();
  }
});

/* ------------------------------------------------------------------ */
/* 历史数据                                                            */
/* ------------------------------------------------------------------ */

test('今日 id → 逐条拉取通道 5 分片 → 确认；单条结果与进度正确', async () => {
  const { transport, device } = createMockTransport({ authKey: GOOD_KEY, reportAfterRegister: false });
  const session = newSession(transport);
  try {
    await session.start();

    const ids = await session.getTodayFitnessIds(1000);
    assert.deepEqual(ids, [FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]);
    assert.equal(device.idsRequests, 1);

    const progress: XiaomiSyncProgress[] = [];
    const results = await session.syncFitness(ids, (entry) => progress.push(entry), 20);

    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.ok, true);
      assert.equal(result.error, null);
      assert.equal(result.bytes, 48);
      assert.equal(result.chunks, 3);
    }
    // 每条先来 result=null（开始拉），再来带结果的一条
    assert.equal(progress.length, 4);
    assert.equal(progress[0]?.result, null);
    assert.equal(progress[1]?.result?.ok, true);
    assert.equal(progress[3]?.index, 2);

    // 再单条取一次，验证分片是按到达顺序拼接的（每片首字节是序号）
    const single = await session.fetchFitnessFile(ids[0]!, 20);
    assert.equal(single.bytes.length, 48);
    assert.equal(single.bytes[0], 0);
    assert.equal(single.bytes[16], 1);
    assert.equal(single.bytes[32], 2);

    const stats = session.captureStats();
    assert.ok(stats.ch5 >= 9, `3 次 fetch × 3 片应计入 ch5，实际 ${stats.ch5}`);
    assert.ok(stats.tx > 0 && stats.rx > 0);
    assert.equal(session.exportCaptureJsonl().trim().split('\n').length, stats.size);
    assert.ok(stats.size <= 400, '取证上限 400 帧');
  } finally {
    await session.stop();
  }
});

test('设备不推文件分片 → fetch 明确超时（首包 5s 默认，测试用短值）', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY, ignoreFitness: true });
  const session = newSession(transport);
  try {
    await session.start();
    await assert.rejects(session.fetchFitnessFile(FITNESS_ID.syncSleepResult, 50, 80), /没回|没有推送/);
  } finally {
    await session.stop();
  }
});

test('设备不回 id 列表 → getTodayFitnessIds 明确超时', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY, ignoreFitness: true });
  const session = newSession(transport);
  try {
    await session.start();
    await assert.rejects(session.getTodayFitnessIds(80), /没回今天的数据列表/);
  } finally {
    await session.stop();
  }
});

test('syncFitness 单条失败不中断：失败记进 results，后续条目继续', async () => {
  // 认证完成后不再回 Ack → 两条 fetch 都在 Ack 超时上快速失败（不等 5s 首包超时），
  // 正好验证"失败归失败、循环继续下一条"。
  const { transport } = createMockTransport({
    authKey: GOOD_KEY,
    dropAcksAfterAuth: true,
    reportAfterRegister: false,
  });
  const session = newSession(transport, GOOD_KEY, { ackTimeoutMs: 120 });
  try {
    await session.start();
    const progress: XiaomiSyncProgress[] = [];
    const results = await session.syncFitness([41, 50], (entry) => progress.push(entry), 20);
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.ok, false);
      assert.equal(result.bytes, 0);
      assert.match(result.error ?? '', /没有应答/);
    }
    // 每条都跑到了"带结果"的那次进度回调（说明第二条没有被第一条的失败带停）
    assert.equal(progress.filter((entry) => entry.result != null).length, 2);
    assert.deepEqual(
      progress.filter((entry) => entry.result != null).map((entry) => entry.result?.id),
      [41, 50],
    );
  } finally {
    await session.stop();
  }
});

/* ------------------------------------------------------------------ */
/* 取证                                                                */
/* ------------------------------------------------------------------ */

test('取证只在认证通过后开始：capture.jsonl 字段与 device-bridge 一致、上限 400', async () => {
  const { transport } = createMockTransport({ authKey: GOOD_KEY });
  const session = newSession(transport);
  try {
    // 认证前：空
    assert.equal(session.captureStats().frames, 0);
    assert.equal(session.exportCaptureJsonl(), '');

    await session.start();
    const stats = session.captureStats();
    assert.ok(stats.size > 0);
    assert.equal(stats.capacity, 400);

    const lines = session.exportCaptureJsonl().trim().split('\n');
    assert.equal(lines.length, stats.size);
    for (const line of lines) {
      const frame = JSON.parse(line) as { t: number; dir: string; ch: number; op: number; hex: string };
      assert.ok(typeof frame.t === 'number' && frame.t > 0);
      assert.ok(frame.dir === 'tx' || frame.dir === 'rx');
      assert.ok(typeof frame.ch === 'number');
      assert.ok(typeof frame.op === 'number');
      assert.match(frame.hex, /^[0-9a-f]*$/);
    }

    // 认证前那批握手帧（含 app_random）绝不能出现在取证里
    assert.ok(!lines.some((line) => line.includes('auth')), '取证里不应有认证前握手帧的标记');
  } finally {
    await session.stop();
  }
});
