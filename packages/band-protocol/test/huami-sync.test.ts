/**
 * 完整同步会话测试 —— 用一个**假手环**跑通认证 + 抓取全流程
 *
 * ## 为什么要有这个文件
 * 真机验证已经确认了各层的字节（见 huami-activity / huami-chunked / huami-auth 测试），
 * 但那些都是「局部」。这个文件把两层拼起来，验证**编排**正确：
 *   认证走 chunked（00000016/17）→ 抓取走明文裸包（00000004/05）
 * 而且要用一个会真实计算 ECDH 的假手环，否则认证环节等于没测。
 *
 * ## 假手环的职责
 * 它扮演真实手环：收到公钥 → 生成自己的 ECDH → 回随机数+公钥 →
 * 校验双重加密随机数 → 回成功 → 响应抓取请求 → 推数据包。
 * 这样任何一步的字节不对，测试都会失败。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { aes128EcbEncrypt } from '../src/aes.ts';
import { ecdhGeneratePublic, ecdhGenerateShared } from '../src/huami-b163.ts';
import {
  ACTIVITY_UUID,
  buildAckCommand,
  buildFetchDataCommand,
  encodeFetchTime,
} from '../src/huami-activity.ts';
import { buildChunkedAck, ChunkedDecoder, encodeChunked } from '../src/huami-chunked.ts';
import { HUAMI_UUID, parseAuthKey } from '../src/huami-auth.ts';
import { BandSyncSession, type BandLink, type SessionProgress } from '../src/huami-sync.ts';

const AUTHKEY = '39b714ce837634d1bc7e214c8aa2cbae';

const unhex = (s: string): Uint8Array => {
  const c = s.replace(/\s/g, '');
  const o = new Uint8Array(c.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16);
  return o;
};

/* ------------------------------------------------------------------ */
/* 假手环                                                              */
/* ------------------------------------------------------------------ */

/**
 * 一个会做真实 ECDH 的假手环。
 *
 * 它不模拟蓝牙细节，只模拟**协议行为**：收到什么字节该回什么字节。
 */
class FakeBand implements BandLink {
  mtu = 23;

  /** 各特征的订阅回调 */
  private handlers = new Map<string, (d: Uint8Array) => void>();
  /** 写出去的记录（供断言） */
  writes: Array<{ uuid: string; data: Uint8Array }> = [];

  /** 手环侧 ECDH 密钥 */
  private devPriv = new Uint8Array(24).fill(0x5a);
  private devPub = ecdhGeneratePublic(new Uint8Array(24).fill(0x5a));
  private sessionKey?: Uint8Array;
  private authKey = parseAuthKey(AUTHKEY);
  /** 手环发给主机的随机数 */
  private remoteRandom = unhex('00112233445566778899aabbccddeeff');
  /** 手环侧 chunked 解码器（解主机发来的 chunked 帧） */
  private dec = new ChunkedDecoder(true);
  /** 手环侧 chunked 写句柄 */
  private chunkHandle = 0x10;

  /** 抓取数据（8 字节/条） */
  activityBytes: Uint8Array;
  startTime: Date;

  /**
   * 宣告字节数是否按真机口径（载荷 + 1 个计数器字节）。
   *
   * 默认 false 保持老测试的旧口径；新回归测试打开它来对齐真机行为。
   */
  expectedBytesIncludesCounter = false;

  /**
   * 只宣告这么多条样本的量，但**照样推全部**（模拟真机「发得比宣告多」）。
   * 0 / undefined = 按实际字节数宣告。
   */
  announcedSampleCount = 0;

  constructor(sampleCount = 3) {
    this.startTime = new Date(2026, 9, 21, 8, 0, 0);
    // 造 sampleCount 个 8 字节样本：worn(0x50) + 步数 + 心率
    const bytes: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      bytes.push(
        0x50, // rawKind = 活动
        i * 2, // rawIntensity
        i + 1, // steps
        70 + i, // heartRate
        0,
        0,
        0,
        0,
      );
    }
    this.activityBytes = new Uint8Array(bytes);
  }

  async subscribe(uuid: string, onData: (d: Uint8Array) => void): Promise<void> {
    this.handlers.set(uuid, onData);
  }

  async write(uuid: string, data: Uint8Array): Promise<void> {
    this.writes.push({ uuid, data });
    const n = uuid.toLowerCase();

    // chunked 写入（认证）
    if (n.includes('00000016')) {
      const msg = this.dec.decode(data, this.sessionKey);
      if (!msg) return;
      this.handleChunked(msg.payload);
      return;
    }

    // 活动控制（明文裸包）
    if (n.includes('00000004')) {
      this.handleControl(data);
    }
  }

  /** 手环收到 chunked 帧（认证端点） */
  private handleChunked(payload: Uint8Array) {
    if (payload[0] === 0x04) {
      // 认证第一步：对端公钥
      const hostPub = payload.subarray(4, 52);
      const shared = ecdhGenerateShared(this.devPriv, hostPub);
      assert.ok(shared, '假手环 ECDH 失败');

      // 会话密钥 = shared[8..24] XOR authkey
      this.sessionKey = new Uint8Array(16);
      for (let i = 0; i < 16; i++) this.sessionKey[i] = shared[i + 8]! ^ this.authKey[i]!;

      // 回 10 04 01 + 随机数 + 公钥（明文 chunked）
      const resp = new Uint8Array(3 + 16 + 48);
      resp[0] = 0x10;
      resp[1] = 0x04;
      resp[2] = 0x01;
      resp.set(this.remoteRandom, 3);
      resp.set(this.devPub, 19);

      this.chunkHandle = (this.chunkHandle + 1) & 0xff;
      const frames = encodeChunked(resp, 0x0082, this.chunkHandle, {
        encrypt: false,
        mtu: 23,
      });
      this.emitChunked(frames);
      return;
    }

    if (payload[0] === 0x05) {
      // 认证第二步：双重加密随机数
      const enc1 = payload.subarray(1, 17);
      const enc2 = payload.subarray(17, 33);

      // 用 authkey 解第一段应是 remoteRandom
      const dec1 = aes128EcbEncrypt(this.authKey, this.remoteRandom);
      const ok1 = bytesEqual(enc1, dec1);
      const ok2 = bytesEqual(enc2, aes128EcbEncrypt(this.sessionKey!, this.remoteRandom));

      const resp = new Uint8Array([0x10, 0x05, ok1 && ok2 ? 0x01 : 0x25]);
      this.chunkHandle = (this.chunkHandle + 1) & 0xff;
      const frames = encodeChunked(resp, 0x0082, this.chunkHandle, {
        encrypt: false,
        mtu: 23,
      });
      this.emitChunked(frames);
    }
  }

  /** 手环收到活动控制命令（明文） */
  private handleControl(data: Uint8Array) {
    if (data.length === 0) return;

    // 请求起始日期：01 01 + 8B 时间
    if (data[0] === 0x01) {
      let len = this.activityBytes.length;
      // 真机口径：宣告值含每包 1 个计数器字节
      if (this.expectedBytesIncludesCounter) len += 1;
      // 只宣告一部分（真机实测过「宣告 1441、实际推 1920」）
      if (this.announcedSampleCount > 0) len = this.announcedSampleCount * 8;
      const resp = new Uint8Array(16);
      resp[0] = 0x10;
      resp[1] = 0x01;
      resp[2] = 0x01;
      resp[3] = len & 0xff;
      resp[4] = (len >> 8) & 0xff;
      resp[5] = (len >> 16) & 0xff;
      resp[6] = (len >> 24) & 0xff;
      resp.set(encodeFetchTime(this.startTime, true), 7);
      // 末字节 0x00（MB7 特征）
      resp[15] = 0x00;
      this.emit(ACTIVITY_UUID.control, resp);
      return;
    }

    // 开始推送：0x02
    if (data[0] === 0x02) {
      // 先回元数据 10 02 01
      this.emit(ACTIVITY_UUID.control, new Uint8Array([0x10, 0x02, 0x01]));
      // 再把数据切成包推送（每包首字节是计数器）
      this.pushDataPackets();
      return;
    }

    // ACK：0x03
    if (data[0] === 0x03) {
      this.emit(ACTIVITY_UUID.control, new Uint8Array([0x10, 0x03]));
    }
  }

  /** 把手环数据切成包推送，每包首字节是计数器 */
  private pushDataPackets(packetSize = 17) {
    let counter = 0;
    for (let off = 0; off < this.activityBytes.length; off += packetSize) {
      const slice = this.activityBytes.subarray(
        off,
        Math.min(off + packetSize, this.activityBytes.length),
      );
      const packet = new Uint8Array(slice.length + 1);
      packet[0] = counter & 0xff;
      packet.set(slice, 1);
      this.emit(ACTIVITY_UUID.data, packet);
      counter++;
    }
  }

  private emitChunked(frames: Uint8Array[]) {
    for (const f of frames) this.emit(HUAMI_UUID.chunkedRead, f);
  }

  private emit(uuid: string, data: Uint8Array) {
    const h = this.handlers.get(uuid);
    if (h) {
      // 异步触发，模拟真实通知
      queueMicrotask(() => h(data));
    }
  }

  /* ---- 断言辅助 ---- */
  get controlWrites(): Uint8Array[] {
    return this.writes.filter((w) => w.uuid.toLowerCase().includes('00000004')).map((w) => w.data);
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* 测试                                                                */
/* ------------------------------------------------------------------ */

test('完整同步：认证 + 抓取 + 解出样本', async () => {
  const band = new FakeBand(3);
  const progress: SessionProgress[] = [];

  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    onProgress: (p) => progress.push(p),
  });

  const result = await session.run();

  // 3 个样本 × 8 字节 = 24 字节
  assert.equal(result.expectedBytes, 24);
  assert.equal(result.sampleCount, 3);
  assert.equal(result.timed.length, 3);

  // 样本值正确
  assert.equal(result.timed[0]!.sample.rawKind, 0x50);
  assert.equal(result.timed[0]!.sample.steps, 1);
  assert.equal(result.timed[0]!.sample.heartRate, 70);
  assert.equal(result.timed[1]!.sample.steps, 2);
  assert.equal(result.timed[1]!.sample.heartRate, 71);
  assert.equal(result.timed[2]!.sample.steps, 3);
  assert.equal(result.timed[2]!.sample.heartRate, 72);

  // 时间每样本 +1 分钟
  assert.equal(result.timed[0]!.ts.getTime(), band.startTime.getTime());
  assert.equal(result.timed[1]!.ts.getTime(), band.startTime.getTime() + 60_000);
  assert.equal(result.timed[2]!.ts.getTime(), band.startTime.getTime() + 120_000);

  // 没上传前不该 ACK
  assert.equal(result.ackSent, false);
});

test('完整同步：进度回调按阶段推进', async () => {
  const band = new FakeBand(2);
  const phases: string[] = [];

  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    onProgress: (p) => {
      if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
    },
  });

  await session.run();

  assert.ok(phases.includes('authenticating'), '应有认证阶段');
  assert.ok(phases.includes('requesting'), '应有请求阶段');
  assert.ok(phases.includes('fetching'), '应有抓取阶段');
  assert.ok(phases.includes('decoding'), '应有解码阶段');
  assert.equal(phases[phases.length - 1], 'done', '最后应是 done');
});

test('完整同步：手环没有新数据时正常返回空结果', async () => {
  const band = new FakeBand(0); // 0 样本 → 长度 0
  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
  });

  const result = await session.run();
  assert.equal(result.expectedBytes, 0);
  assert.equal(result.sampleCount, 0);
  assert.equal(result.ackSent, false, '没数据时不该 ACK');
});

test('ACK 时机：只有主动调 ack() 才发，且默认发 03 01', async () => {
  const band = new FakeBand(2);
  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
  });

  await session.run();

  // 跑完流程时还没有 ACK
  const beforeAck = band.controlWrites.filter((d) => d[0] === 0x03);
  assert.equal(beforeAck.length, 0, '未经确认不该发 ACK');

  await session.ack();

  const afterAck = band.controlWrites.filter((d) => d[0] === 0x03);
  assert.equal(afterAck.length, 1);
  assert.deepEqual(Array.from(afterAck[0]!), [0x03, 0x01], '默认让手环删除数据');
});

test('ACK 保留模式：ack(true) 发 03 09', async () => {
  const band = new FakeBand(1);
  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
  });

  await session.run();
  await session.ack(true);

  const acks = band.controlWrites.filter((d) => d[0] === 0x03);
  assert.equal(acks.length, 1);
  assert.deepEqual(Array.from(acks[0]!), [0x03, 0x09], '保留手环数据');
});

test('认证失败（authkey 错）要抛错并说明原因', async () => {
  const band = new FakeBand(1);
  // 假手环用正确 authkey 算会话密钥，但我们让主会话用错 key
  const session = new BandSyncSession(band, {
    authKey: '00000000000000000000000000000000',
    since: new Date(2026, 9, 21, 0, 0, 0),
    authTimeoutMs: 2000,
  });

  await assert.rejects(
    () => session.run(),
    (e: Error) => {
      // 可能报 authkey 相关，也可能报超时（因为手环回了 0x25）
      assert.ok(
        /authkey|认证/.test(e.message),
        `错误信息应提到 authkey 或认证，实际：${e.message}`,
      );
      return true;
    },
  );
});

test('数据包序号断了要报错，不能拼出错误样本', async () => {
  // 造一个会故意跳号的假手环
  class GappyBand extends FakeBand {
    private pushDataPacketsHooked = false;

    override async subscribe(uuid: string, onData: (d: Uint8Array) => void): Promise<void> {
      await super.subscribe(uuid, onData);
    }

    // 覆写推送逻辑：跳过包 1
    protected override pushDataPackets(): void {
      if (this.pushDataPacketsHooked) return;
      this.pushDataPacketsHooked = true;
      const emit = (this as unknown as { emit: (u: string, d: Uint8Array) => void }).emit.bind(this);
      emit(ACTIVITY_UUID.data, new Uint8Array([0x00, 0x50, 0, 1, 70, 0, 0, 0, 0]));
      // 跳过 0x01，直接 0x02
      emit(ACTIVITY_UUID.data, new Uint8Array([0x02, 0x50, 0, 2, 71, 0, 0, 0, 0]));
    }
  }

  const band = new GappyBand(2);
  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    fetchTimeoutMs: 3000,
  });

  await assert.rejects(
    () => session.run(),
    (e: Error) => {
      assert.match(e.message, /包序号|数据接收失败/);
      return true;
    },
  );
});

test('认证超时要抛错（手环完全没响应）', async () => {
  // 一个只收不回的假手环
  const silent: BandLink = {
    mtu: 23,
    async subscribe() {},
    async write() {},
  };

  const session = new BandSyncSession(silent, {
    authKey: AUTHKEY,
    since: new Date(),
    authTimeoutMs: 300,
  });

  await assert.rejects(() => session.run(), /认证超时/);
});

test('订阅顺序：必须先订阅再写（否则首响应会丢）', async () => {
  const band = new FakeBand(1);
  const order: string[] = [];

  const origSub = band.subscribe.bind(band);
  const origWrite = band.write.bind(band);
  band.subscribe = async (u, h) => {
    order.push('sub');
    return origSub(u, h);
  };
  band.write = async (u, d) => {
    order.push('write');
    return origWrite(u, d);
  };

  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
  });
  await session.run();

  // 前 3 个动作必须都是 sub
  assert.deepEqual(order.slice(0, 3), ['sub', 'sub', 'sub'], '应先订阅三条特征');
  assert.equal(order[3], 'write', '然后才写认证请求');
});

test('多条样本跨多个数据包（模拟真机分片）', async () => {
  // 20 个样本 = 160 字节，按 17 字节/包会切成多个包
  const band = new FakeBand(20);
  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    fetchTimeoutMs: 10_000,
  });

  const result = await session.run();
  assert.equal(result.sampleCount, 20);
  assert.equal(result.timed[19]!.sample.steps, 20);
  assert.equal(result.timed[19]!.sample.heartRate, 89);
});

/* ------------------------------------------------------------------ */
/* 真机才暴露的两个抓取结束条件 bug 的回归测试                            */
/* ------------------------------------------------------------------ */

/**
 * 手环宣告的字节数**含每包 1 个计数器字节**，累加器只计载荷。
 *
 * 真机证据：手环 7 宣告 1441 字节，实际载荷 1440 字节（180 样本 × 8），
 * 因为 `ActivityDataAccumulator.push` 会把首字节计数器剥掉。
 *
 * 老实现用 `receivedBytes >= expectedBytes` 判结束 → 1440 >= 1441 永远为假，
 * 只能等下一批数据"撞"过去；若手环只有这一批，就会一路等到 fetchTimeoutMs 报超时。
 *
 * 这里把 fake 的宣告值改成真机口径（len + 1），老实现会超时失败。
 */
test('回归：宣告字节数含计数器字节时，不能差 1 字节卡住/超时', async () => {
  const band = new FakeBand(20);
  // 真机口径：宣告 = 载荷 + 1（那个 1 是每包计数器字节）
  band.expectedBytesIncludesCounter = true;

  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    // 卡住的话会在 1.5s 内直接失败，让测试快速暴露问题
    fetchTimeoutMs: 1_500,
    settleMs: 300,
  });

  const result = await session.run();
  assert.equal(result.sampleCount, 20, '20 个样本必须全部解出');
});

/**
 * 手环实际发送的数据可能**多于宣告值**，不能一收够宣告就停。
 *
 * 真机证据：宣告 1441 字节，手环连发 8 个 241 字节包 = 1920 载荷字节（240 样本）。
 * 老实现在 1440 处就 resolve，解出 210 条，**白丢 30~60 条样本**。
 */
test('回归：手环发得比宣告多时，要继续收完，不能早停', async () => {
  const band = new FakeBand(20);
  // 只宣告 10 个样本的量，但实际推 20 个样本
  band.announcedSampleCount = 10;

  const session = new BandSyncSession(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    fetchTimeoutMs: 5_000,
    settleMs: 300,
  });

  const result = await session.run();
  assert.equal(result.sampleCount, 20, '必须收全部 20 条，不能按宣告的 10 条早停');
});

