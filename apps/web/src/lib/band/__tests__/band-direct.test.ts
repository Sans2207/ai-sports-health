/**
 * 直连同步编排测试（`band-direct.ts`）
 *
 * ## 这个文件测什么
 * 协议字节级正确性由 `packages/band-protocol/test/` 保证（那边有 190+ 用例，
 * 含真机日志抓到的原始字节）。这里测**App 侧的编排契约**：
 *   - 两条通道的 UUID 有没有用对（认证 00000016/17；抓取 00000004/05）
 *   - 上传 body 形状与服务端 `sampleSchema` 对不对得上
 *   - ACK 时机（必须上传成功之后）
 *   - 失败路径（不 ACK、断开连接、错误信息可操作）
 *
 * ## 为什么用假 transport
 * 这一层验证的是「顺序与契约」，用假实现对每一帧做断言比真蓝牙更精确，
 * 也能在没有硬件时回归。
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { aes128EcbEncrypt } from '../../../../../../packages/band-protocol/src/aes.ts';
import {
  ecdhGeneratePublic,
  ecdhGenerateShared,
} from '../../../../../../packages/band-protocol/src/huami-b163.ts';
import { ChunkedDecoder, encodeChunked } from '../../../../../../packages/band-protocol/src/huami-chunked.ts';
import { encodeFetchTime } from '../../../../../../packages/band-protocol/src/huami-activity.ts';
import {
  BAND_DIRECT_SOURCE,
  directDeviceId,
  syncBandDirect,
  uploadSamples,
  type BandTransport,
} from '../band-direct.ts';

const AUTHKEY = '39b714ce837634d1bc7e214c8aa2cbae';

/** 真机确认的 UUID（写在这里当"防回退"断言用） */
const UUID = {
  chunkedWrite: '00000016-0000-3512-2118-0009af100700',
  chunkedRead: '00000017-0000-3512-2118-0009af100700',
  control: '00000004-0000-3512-2118-0009af100700',
  data: '00000005-0000-3512-2118-0009af100700',
};

const unhex = (s: string): Uint8Array => {
  const c = s.replace(/\s/g, '');
  const o = new Uint8Array(c.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16);
  return o;
};

/* ------------------------------------------------------------------ */
/* 假手环（会做真实 ECDH）                                              */
/* ------------------------------------------------------------------ */

class FakeBand implements BandTransport {
  mtu = 23;
  writes: Array<{ uuid: string; data: Uint8Array }> = [];
  disconnected = false;

  private handlers = new Map<string, (d: Uint8Array) => void>();
  private devPriv = new Uint8Array(24).fill(0x33);
  private devPub = ecdhGeneratePublic(new Uint8Array(24).fill(0x33));
  private sessionKey?: Uint8Array;
  private authKey = unhex(AUTHKEY);
  private remoteRandom = unhex('aabbccddeeff00112233445566778899');
  private dec = new ChunkedDecoder(true);
  private chunkHandle = 0x20;

  activityBytes: Uint8Array;
  startTime = new Date(2026, 9, 21, 9, 0, 0);

  /** 宣告值按真机口径（载荷 + 1 个计数器字节） */
  expectedBytesIncludesCounter = false;
  /** 只宣告这么多条的量，但照样推全部 */
  announcedSampleCount = 0;

  /** 最近一次请求的抓取类型（0x01 活动 / 0x25 血氧 / 0x13 压力） */
  lastFetchType = 0x01;
  /** 血氧数据（null = 手环上没有这类数据） */
  spo2Bytes: Uint8Array | null = null;
  /** 压力数据（null = 手环上没有这类数据） */
  stressBytes: Uint8Array | null = null;

  /** 按抓取类型取对应数据；null 表示这类没数据 */
  private bytesForFetchType(type: number): Uint8Array | null {
    if (type === 0x25) return this.spo2Bytes;
    if (type === 0x13) return this.stressBytes;
    return this.activityBytes;
  }

  constructor(sampleCount = 2) {
    const bytes: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      bytes.push(0x50, 0, i + 3, 75 + i, 0, 0, 0, 0); // worn + steps + hr
    }
    this.activityBytes = new Uint8Array(bytes);
  }

  async connect(): Promise<{ deviceId: string; mac: string; mtu: number }> {
    return { deviceId: 'fake', mac: 'EE:F7:4B:77:F2:93', mtu: this.mtu };
  }

  async subscribe(uuid: string, onNotify: (d: Uint8Array) => void): Promise<void> {
    this.handlers.set(uuid, onNotify);
  }

  async write(uuid: string, data: Uint8Array): Promise<void> {
    this.writes.push({ uuid, data });
    const n = uuid.toLowerCase();

    if (n.includes('00000016')) {
      const msg = this.dec.decode(data, this.sessionKey);
      if (!msg) return;
      // 端点命令（步数/心率/电量）与认证共用 chunked 通道，靠 type（端点号）区分
      if (this.handleEndpointWrite(msg.type, msg.payload)) return;
      this.handleAuth(msg.payload);
      return;
    }
    if (n.includes('00000004')) {
      this.handleControl(data);
    }
  }

  /* ---- 端点响应（实时步数 / 心率 / 电量）---- */

  /** 假手环当前累计步数 */
  fakeSteps = 4321;
  /** 假手环当前心率（null = 不推） */
  fakeHeartRate: number | null = 76;
  /** 假手环电量 */
  fakeBattery = 85;

  /** 记录收到的端点命令，供断言 */
  readonly endpointCommands: Array<{ type: number; payload: number[] }> = [];

  /** 标准 GATT 180d/2a37 的通知回调（真机上心率值从这里出来） */
  private hrNotify: ((value: DataView) => void) | null = null;

  /**
   * 订阅标准心率特征。
   *
   * 这个方法的存在本身就是协议事实的一部分：心率**不在端点 0x001d 里**，
   * 而是走标准 GATT。FakeBand 必须实现它，否则测不出真实的取数路径。
   */
  async subscribeHeartRate(onNotify: (value: DataView) => void): Promise<() => void> {
    this.hrNotify = onNotify;
    return () => {
      this.hrNotify = null;
    };
  }

  /**
   * 处理端点命令。返回 true = 已消费。
   *
   * 端点号必须与真实值一致（0x0016 步数 / 0x001d 心率 / 0x0029 电量），
   * 否则测试通过但线上全错 —— 这类 fake 必须复刻真机的协议常量。
   */
  private handleEndpointWrite(type: number, payload: Uint8Array): boolean {
    if (type === 0x0016) {
      this.endpointCommands.push({ type, payload: Array.from(payload) });
      const cmd = payload[0];
      if (cmd === 0x05) {
        // 开启/关闭实时步数 → 回 ACK [0x06, status, enabled]
        this.emitEndpoint(
          type,
          new Uint8Array([0x06, 0x01, payload[1] === 0x01 ? 0x01 : 0x00]),
        );
      } else if (cmd === 0x03) {
        // 查询 → 回 [0x04, status, 13B 数据]
        const d = new Uint8Array(13);
        d[1] = this.fakeSteps & 0xff;
        d[2] = (this.fakeSteps >> 8) & 0xff;
        this.emitEndpoint(type, new Uint8Array([0x04, 0x01, ...d]));
      }
      return true;
    }

    if (type === 0x001d) {
      this.endpointCommands.push({ type, payload: Array.from(payload) });
      const cmd = payload[0];
      if (cmd === 0x04) {
        // 端点只回命令确认，**不推心率数值**（与真机一致）
        this.emitEndpoint(type, new Uint8Array([0x05, 0x01]));

        /*
         * 心率数值走标准 GATT 180d/2a37，这里模拟手环往那条通道推。
         *
         * ⚠ 之前在端点上直接推 [0x00, bpm]，掩盖了"端点不承载心率"
         * 这个真机事实 —— fake 必须复刻真机的通道分工，否则测试只是自我安慰。
         */
        if (this.fakeHeartRate !== null && payload[1] === 0x01 && this.hrNotify) {
          const buf = new Uint8Array([0x00, this.fakeHeartRate]);
          this.hrNotify(new DataView(buf.buffer));
        }
      }
      return true;
    }

    if (type === 0x0029) {
      this.endpointCommands.push({ type, payload: Array.from(payload) });
      if (payload[0] === 0x03) {
        // 电量回复：04 | level | ... | charging
        const resp = new Uint8Array(21);
        resp[0] = 0x04;
        resp[1] = this.fakeBattery;
        resp[20] = 0x00;
        this.emitEndpoint(type, resp);
      }
      return true;
    }

    return false;
  }

  /** 以 chunked 帧形式向读特征发一条端点响应 */
  private emitEndpoint(type: number, payload: Uint8Array) {
    this.chunkHandle = (this.chunkHandle + 1) & 0xff;
    this.emitFrames(
      UUID.chunkedRead,
      encodeChunked(payload, type, this.chunkHandle, { encrypt: false, mtu: 23 }),
    );
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
  }

  private handleAuth(payload: Uint8Array) {
    if (payload[0] === 0x04) {
      const hostPub = payload.subarray(4, 52);
      const shared = ecdhGenerateShared(this.devPriv, hostPub);
      assert.ok(shared, '假手环 ECDH 失败');

      this.sessionKey = new Uint8Array(16);
      for (let i = 0; i < 16; i++) this.sessionKey[i] = shared[i + 8]! ^ this.authKey[i]!;

      const resp = new Uint8Array(67);
      resp[0] = 0x10;
      resp[1] = 0x04;
      resp[2] = 0x01;
      resp.set(this.remoteRandom, 3);
      resp.set(this.devPub, 19);

      this.chunkHandle = (this.chunkHandle + 1) & 0xff;
      this.emitFrames(
        UUID.chunkedRead,
        encodeChunked(resp, 0x0082, this.chunkHandle, { encrypt: false, mtu: 23 }),
      );
      return;
    }

    if (payload[0] === 0x05) {
      const ok1 = bytesEq(payload.subarray(1, 17), aes128EcbEncrypt(this.authKey, this.remoteRandom));
      const ok2 = bytesEq(
        payload.subarray(17, 33),
        aes128EcbEncrypt(this.sessionKey!, this.remoteRandom),
      );

      const resp = new Uint8Array([0x10, 0x05, ok1 && ok2 ? 0x01 : 0x25]);
      this.chunkHandle = (this.chunkHandle + 1) & 0xff;
      this.emitFrames(
        UUID.chunkedRead,
        encodeChunked(resp, 0x0082, this.chunkHandle, { encrypt: false, mtu: 23 }),
      );
    }
  }

  private handleControl(data: Uint8Array) {
    if (data.length === 0) return;

    if (data[0] === 0x01) {
      // 第 2 字节是抓取类型：0x01 活动 / 0x25 血氧 / 0x13 压力
      const fetchType = data[1];
      this.lastFetchType = fetchType ?? 0x01;

      const payload = this.bytesForFetchType(this.lastFetchType);
      if (payload === null) {
        // 手环上这类没数据：长度 0 的响应
        const empty = new Uint8Array(16);
        empty[0] = 0x10;
        empty[1] = 0x01;
        empty[2] = 0x01;
        this.emit(UUID.control, empty);
        return;
      }

      let len = payload.length;
      /*
       * 真机口径开关：手环 7 宣告的字节数**含每包 1 个计数器字节**，
       * 而累加器会把它剥掉。打开这个开关能让测试暴露
       * 「载荷永远比宣告少 1、按字节判结束会一直等」的 bug。
       */
      if (this.expectedBytesIncludesCounter) len += 1;
      // 只宣告一部分，但照样推全部（真机实测：宣告 1441、实际推 1920）
      if (this.announcedSampleCount > 0 && this.lastFetchType === 0x01) {
        len = this.announcedSampleCount * 8;
      }
      const resp = new Uint8Array(16);
      resp[0] = 0x10;
      resp[1] = 0x01;
      resp[2] = 0x01;
      resp[3] = len & 0xff;
      resp[4] = (len >> 8) & 0xff;
      resp.set(encodeFetchTime(this.startTime, true), 7);
      this.emit(UUID.control, resp);
      return;
    }

    if (data[0] === 0x02) {
      const payload = this.bytesForFetchType(this.lastFetchType);

      if (payload !== null) {
        let counter = 0;
        const per = 17;
        for (let off = 0; off < payload.length; off += per) {
          const slice = payload.subarray(off, Math.min(off + per, payload.length));
          const pkt = new Uint8Array(slice.length + 1);
          pkt[0] = counter++ & 0xff;
          pkt.set(slice, 1);
          this.emit(UUID.data, pkt);
        }
      }

      /*
       * 🔴 `10 02` 必须**在数据推完之后**才发 —— 真机就是这个顺序。
       *
       * 它表示「本次抓取的数据已经传完」，是比"静默 1.5 秒"更可靠的结束信号
       * （GB 的 `AbstractFetchOperation.handleFetchDataResponse` 就靠它）。
       *
       * 之前这个 fake 把它发在数据**之前**，于是"收到 10 02 就结束"的实现
       * 会拿到空缓冲 —— fake 的顺序错了，测试反而替错误实现背书。
       */
      this.emit(UUID.control, new Uint8Array([0x10, 0x02, 0x01]));
      return;
    }

    if (data[0] === 0x03) {
      this.emit(UUID.control, new Uint8Array([0x10, 0x03]));
    }
  }

  private emitFrames(uuid: string, frames: Uint8Array[]) {
    for (const f of frames) this.emit(uuid, f);
  }

  private emit(uuid: string, data: Uint8Array) {
    const h = this.handlers.get(uuid);
    if (h) queueMicrotask(() => h(data));
  }

  writesTo(uuid: string): Uint8Array[] {
    return this.writes.filter((w) => w.uuid === uuid).map((w) => w.data);
  }
  acks(): Uint8Array[] {
    return this.writesTo(UUID.control).filter((d) => d[0] === 0x03);
  }
}

function bytesEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* 假 fetch                                                            */
/* ------------------------------------------------------------------ */

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

const originalFetch = globalThis.fetch;
let captured: CapturedRequest[] = [];

function installFakeFetch(status = 200): void {
  captured = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    const headers: Record<string, string> = {};
    const h = init?.headers as Record<string, string> | undefined;
    if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    captured.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ received: 1, written: 1 }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/* ------------------------------------------------------------------ */
/* deviceId / source                                                   */
/* ------------------------------------------------------------------ */

test('directDeviceId：规范化 MAC，且不与 Gadgetbridge 的 ID 撞车', () => {
  assert.equal(directDeviceId('EE:F7:4B:77:F2:93'), 'band7-ee-f7-4b-77-f2-93');
  assert.equal(directDeviceId('ee:f7:4b:77:f2:93'), 'band7-ee-f7-4b-77-f2-93');
  assert.equal(directDeviceId('eef74b77f293'), 'band7-ee-f7-4b-77-f2-93');
  assert.notEqual(directDeviceId('EE:F7:4B:77:F2:93'), 'ee-f7-4b-77-f2-93');
});

test('BAND_DIRECT_SOURCE 与其它来源区分开', () => {
  assert.equal(BAND_DIRECT_SOURCE, 'band_direct');
  for (const other of ['band_live', 'phone_relay', 'gb_huami', 'mifitness']) {
    assert.notEqual(BAND_DIRECT_SOURCE, other);
  }
});

/* ------------------------------------------------------------------ */
/* 完整同步                                                            */
/* ------------------------------------------------------------------ */

test('完整同步：两条通道 UUID 用对，上传 body 形状正确', async () => {
  installFakeFetch(200);
  const band = new FakeBand(3);

  const result = await syncBandDirect(band, {
    extraTypes: [],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
  });

  // ★ 认证写 00000016，绝不能写 00000009（真机上不存在）
  assert.ok(band.writesTo(UUID.chunkedWrite).length > 0, '认证应写 chunkedWrite');
  const controlWrites = band.writesTo(UUID.control);
  assert.ok(controlWrites.length >= 2, '应有起始请求 + 开始推送');
  assert.equal(controlWrites[0]![0], 0x01, '第一条是起始日期请求');
  assert.equal(controlWrites[0]![1], 0x01, '抓取类型 = 活动');
  assert.equal(controlWrites[0]!.length, 10, '起始请求是 10 字节明文');

  assert.equal(result.rawCount, 3);
  assert.ok(result.samples.length > 0, '应有样本');
  assert.equal(result.uploaded, 1, '假 fetch 返回 written=1');
  assert.equal(result.acked, true, '上传成功后应 ACK');

  assert.equal(captured.length, 1);
  const req = captured[0]!;
  assert.ok(req.url.endsWith('/api/health/stream'));
  assert.equal(req.headers['x-bridge-token'], 'tok-123');
  assert.equal(req.headers['content-type'], 'application/json');

  const body = req.body as {
    deviceId: string;
    source: string;
    samples: Array<{ metric: string; ts: string; value: unknown }>;
  };
  assert.equal(body.deviceId, 'band7-ee-f7-4b-77-f2-93');
  assert.equal(body.source, BAND_DIRECT_SOURCE);

  // ★ value 必须是具名对象（bpm/count/stage），不是裸数字
  const hr = body.samples.find((s) => s.metric === 'heart_rate');
  assert.ok(hr, '应有心率样本');
  assert.deepEqual(hr!.value, { bpm: 75 }, '心率 value 应是 { bpm }');

  const steps = body.samples.find((s) => s.metric === 'steps');
  assert.ok(steps, '应有步数样本');
  assert.deepEqual(steps!.value, { count: 3 }, '步数 value 应是 { count }');

  /*
   * 电量：值形状是 { v }，且 **ts 必须对齐到整点**。
   *
   * 为什么专门断言整点：分钟级自动同步每轮都会带一条电量，
   * 如果 ts 用 `new Date()`，upsert 键永不命中 → 1440 行/天的垃圾数据
   * （真机实测 10 分钟涨了 6 行）。对齐到整点后同一小时只有 1 行。
   */
  const battery = body.samples.find((s) => s.metric === 'battery');
  assert.ok(battery, '应有电量样本（端点 0x0029 已读过）');
  assert.deepEqual(battery!.value, { v: 85 }, '电量 value 应是 { v }');
  assert.match(
    battery!.ts,
    /T\d{2}:00:00\.000Z$/,
    `电量 ts 必须对齐到整点，实际是 ${String(battery!.ts)}`,
  );

  assert.match(hr!.ts, /^\d{4}-\d{2}-\d{2}T/, 'ts 应是 ISO 字符串');
});

/* ------------------------------------------------------------------ */
/* 真机才暴露的抓取结束条件 bug（回归）                                  */
/* ------------------------------------------------------------------ */

/**
 * 手环宣告的字节数**含每包 1 个计数器字节**，累加器只计载荷。
 *
 * 真机证据（手环 7）：宣告 1441 字节，载荷只有 1440（180 样本 × 8）。
 * 旧实现 `acc.receivedBytes >= expectedBytes` ⇒ 1440 >= 1441 恒假，
 * 永远等不到结束，最后 60s 超时报错。
 */
test('回归：宣告值含计数器字节时，不能差 1 字节卡死', async () => {
  installFakeFetch(200);
  const band = new FakeBand(3);
  band.expectedBytesIncludesCounter = true; // 真机口径

  const result = await syncBandDirect(band, {
    extraTypes: [],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
  });

  assert.equal(result.rawCount, 3, '3 条样本必须全部解出（不能超时）');
});

/**
 * 手环会发得比宣告**更多**，不能一收够宣告就停。
 *
 * 真机证据：宣告 1441 字节，手环连发 8 个 241 字节包 = 1920 载荷字节（240 样本）。
 * 旧实现只解出 210 条，**白丢 30 条**。
 */
test('回归：手环发得比宣告多时，要收完不能早停', async () => {
  installFakeFetch(200);
  const band = new FakeBand(6);
  band.announcedSampleCount = 3; // 只宣告 3 条，实际推 6 条

  const result = await syncBandDirect(band, {
    extraTypes: [],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
  });

  assert.equal(result.rawCount, 6, '必须收全部 6 条，不能按宣告的 3 条早停');
});

test('删除型 ACK（03 01）必须在上传成功之后；保留型（03 09）用于抓取收尾', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);

  const order: string[] = [];  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    order.push('upload');
    return origFetch(...args);
  }) as typeof fetch;

  const origWrite = band.write.bind(band);
  band.write = async (uuid, data) => {
    if (uuid === UUID.control && data[0] === 0x03) {
      /*
       * 两种 ACK 语义完全不同，必须分开断言：
       *   03 09 = 保留手环数据，只关会话（抓取一结束就发，安全）
       *   03 01 = 删掉手环数据（必须等上传成功才能发，否则丢数据）
       */
      order.push(data[1] === 0x01 ? 'ack-delete' : 'ack-keep');
    }
    return origWrite(uuid, data);
  };

  await syncBandDirect(band, {
    extraTypes: [],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 't',
  });

  // 删除型 ACK 只能在 upload 之后
  assert.deepEqual(
    order.filter((x) => x !== 'ack-keep'),
    ['upload', 'ack-delete'],
    '必须先上传、后发删除型 ACK',
  );

  // 抓取一结束就要有保留型 ACK 收尾会话（否则下一个类型会被拒 0x05）
  assert.ok(order.includes('ack-keep'), '抓取结束必须发保留型 ACK 收尾会话');
});

test('上传失败时不发 ACK（手环保留数据可重拉）', async () => {
  installFakeFetch(500);
  const band = new FakeBand(2);

  await assert.rejects(
    () =>
      syncBandDirect(band, {
        extraTypes: [],
        authKey: AUTHKEY,
        since: new Date(2026, 9, 21, 0, 0, 0),
        serverBaseUrl: 'http://localhost:3100',
        bridgeToken: 't',
      }),
    /上传失败 HTTP 500/,
  );

  /*
   * 上传失败时**绝不能**发删除型 ACK（`03 01`）—— 那会让手环把数据删掉，
   * 而我们的库里一条都没有，等于永久丢数据。
   *
   * 但保留型 ACK（`03 09`）仍然会发：它只关闭抓取会话、不动数据，
   * 是"每类抓完必须收尾"的必要动作（不发会导致后续类型被拒 0x05）。
   */
  assert.equal(
    band.acks().filter((a) => a[1] === 0x01).length,
    0,
    '上传失败绝不能发删除型 ACK',
  );
  assert.equal(band.disconnected, true, '失败也要断开连接');
});

test('多类型串行：每类结束必须先发保留型 ACK 收尾，再请求下一个类型', async () => {
  /*
   * 这是本项目最难定位的一个 bug 的回归测试。
   *
   * 真机现象：活动每次都成功，血氧/压力每次都「手环拒绝抓取，状态 0x5」。
   * 真因：手环一次只允许一个抓取会话，会话靠 ACK 关闭。
   * 我们抓完活动**没 ACK** 就去请求血氧 → 手环认为会话没结束 → 回 0x05。
   *
   * 诊断扫描给出了铁证（同一认证会话内）：
   *   0x01 / 1天 → 成功 1441 条
   *   0x25 / 1天 → 成功但 0 条   ← 会话干净时血氧类型是认的！
   *   之后所有类型 → 一律 0x05
   *
   * 所以这个测试断言的是**顺序**：activity start → ... → ack-keep → spo2 start。
   */
  installFakeFetch(200);
  const band = new FakeBand(2);

  await syncBandDirect(band, {
    extraTypes: ['spo2', 'stress'],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 't',
  });

  const seq = band.writesTo(UUID.control).map((d) => {
    if (d[0] === 0x03) return d[1] === 0x01 ? 'ack-delete' : 'ack-keep';
    if (d[0] === 0x01) return `start-0x${(d[1] ?? 0).toString(16)}`;
    if (d[0] === 0x02) return 'fetch';
    return `?0x${(d[0] ?? 0).toString(16)}`;
  });

  const iActivity = seq.indexOf('start-0x1');
  const iSpo2 = seq.findIndex((s, i) => i > iActivity && s === 'start-0x25');

  assert.ok(iActivity >= 0, '必须先请求活动数据');
  assert.ok(iSpo2 > iActivity, '血氧请求应排在活动之后');

  assert.ok(
    seq.slice(iActivity, iSpo2).includes('ack-keep'),
    '请求血氧之前必须先发保留型 ACK 收尾活动会话（否则手环回 0x05 拒绝）',
  );

  // 同样：请求压力之前，血氧那次会话也要收尾
  const iStress = seq.findIndex((s, i) => i > iSpo2 && /^start-0x1[23]$/.test(s));
  if (iStress > iSpo2) {
    assert.ok(
      seq.slice(iSpo2, iStress).includes('ack-keep'),
      '请求压力之前必须先收尾血氧会话',
    );
  }

  // 删除型 ACK 只能在最后，且只发一次
  assert.equal(seq.filter((s) => s === 'ack-delete').length, 1, '删除型 ACK 只应发一次');
  assert.equal(seq[seq.length - 1], 'ack-delete', '删除型 ACK 必须是最后一个动作');
});

test('手环没有新数据：正常返回，不上传', async () => {
  installFakeFetch(200);
  const band = new FakeBand(0);

  const result = await syncBandDirect(band, {
    extraTypes: [],
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 't',
  });

  assert.equal(result.rawCount, 0);
  assert.equal(result.samples.length, 0);
  assert.equal(result.acked, false);
  assert.equal(captured.length, 0, '没数据不该上传');
  assert.equal(band.disconnected, true);
});

test('authkey 格式错要立刻报错', async () => {
  installFakeFetch(200);
  const band = new FakeBand(1);

  await assert.rejects(
    () =>
      syncBandDirect(band, {
        extraTypes: [],
        authKey: 'abcd',
        since: new Date(),
        serverBaseUrl: 'http://localhost:3100',
        bridgeToken: 't',
      }),
    /authkey/,
  );
});

test('认证失败：报错并断开，不进入抓取', async () => {
  installFakeFetch(200);
  const band = new FakeBand(1);

  await assert.rejects(
    () =>
      syncBandDirect(band, {
        extraTypes: [],
        authKey: '00000000000000000000000000000000',
        since: new Date(2026, 9, 21, 0, 0, 0),
        serverBaseUrl: 'http://localhost:3100',
        bridgeToken: 't',
      }),
    (e: Error) => {
      assert.match(e.message, /authkey|认证/);
      return true;
    },
  );

  assert.equal(band.disconnected, true, '认证失败要断开');
  const controlCmds = band.writesTo(UUID.control).filter((d) => d[0] === 0x01);
  assert.equal(controlCmds.length, 0, '认证没过就不该请求活动数据');
});

/* ------------------------------------------------------------------ */
/* uploadSamples 单测                                                  */
/* ------------------------------------------------------------------ */

test('uploadSamples：分批上传（1700 条 → 3 批）', async () => {
  installFakeFetch(200);

  const samples = Array.from({ length: 1700 }, (_, i) => ({
    metric: 'heart_rate' as const,
    ts: new Date(2026, 9, 21, 0, 0, i),
    value: { bpm: 60 + (i % 40) },
  }));

  await uploadSamples(samples, {
    serverBaseUrl: 'http://localhost:3100/',
    bridgeToken: 't',
    deviceId: 'band7-aa-bb-cc-dd-ee-ff',
  });

  assert.equal(captured.length, 3, '1700 条按 800 上限应分 3 批');
  const sizes = captured.map((c) => (c.body as { samples: unknown[] }).samples.length);
  assert.deepEqual(sizes, [800, 800, 100]);
});

test('uploadSamples：baseUrl 末尾斜杠被规范化', async () => {
  installFakeFetch(200);

  await uploadSamples([{ metric: 'steps', ts: new Date(), value: { count: 10 } }], {
    serverBaseUrl: 'http://localhost:3100///',
    bridgeToken: 't',
    deviceId: 'd',
  });

  assert.equal(captured[0]!.url, 'http://localhost:3100/api/health/stream');
});

test('uploadSamples：空数组直接返回 0，不发请求', async () => {
  installFakeFetch(200);
  const n = await uploadSamples([], {
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 't',
    deviceId: 'd',
  });
  assert.equal(n, 0);
  assert.equal(captured.length, 0);
});


/* ------------------------------------------------------------------ */
/* 多类型抓取：活动 + 血氧 + 压力（走同一条明文通道）                    */
/* ------------------------------------------------------------------ */

/** 造一条血氧样本（65 字节） */
function spo2Record(epochSecs: number, rawValue: number): Uint8Array {
  const b = new Uint8Array(65);
  b[0] = epochSecs & 0xff;
  b[1] = (epochSecs >> 8) & 0xff;
  b[2] = (epochSecs >> 16) & 0xff;
  b[3] = (epochSecs >> 24) & 0xff;
  b[4] = rawValue;
  return b;
}

test('多类型：一次同步把活动 + 血氧 + 压力都拉回来', async () => {
  installFakeFetch(200);
  const band = new FakeBand(3);

  // 血氧：1 条手动 + 1 条自动
  const e1 = 1792570000;
  const e2 = 1792573600;
  const spo2 = new Uint8Array(1 + 65 * 2);
  spo2[0] = 2; // version
  spo2.set(spo2Record(e1, 96), 1);
  spo2.set(spo2Record(e2, 98 + 128), 1 + 65);
  band.spo2Bytes = spo2;

  // 压力：3 个有效分钟 + 1 个缺失
  band.stressBytes = new Uint8Array([35, 0xff, 58, 72]);

  const result = await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: ['spo2', 'stress'],
  });

  const byMetric = new Map<string, number>();
  for (const s of result.samples) byMetric.set(s.metric, (byMetric.get(s.metric) ?? 0) + 1);

  assert.ok(byMetric.get('heart_rate')! > 0, '应有心率样本');
  assert.ok(byMetric.get('steps')! > 0, '应有步数样本');
  assert.equal(byMetric.get('spo2'), 2, '应有 2 条血氧');
  assert.equal(byMetric.get('stress'), 3, '应有 3 条压力（0xFF 那条跳过）');

  // 血氧 value 形状必须是 { spo2 }
  const spo2Sample = result.samples.find((s) => s.metric === 'spo2')!;
  assert.deepEqual(spo2Sample.value, { spo2: 96 });
  // 血氧时间戳来自样本自带的 epoch 秒
  assert.equal(spo2Sample.ts.getTime(), e1 * 1000);

  // 压力 value 形状必须是 { stress }
  const stressSample = result.samples.find((s) => s.metric === 'stress')!;
  assert.deepEqual(stressSample.value, { stress: 35 });
});

test('多类型：抓取顺序是活动 → 血氧 → 压力，每种都发独立的起始请求', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);
  band.spo2Bytes = new Uint8Array([2, ...Array.from(spo2Record(1792570000, 96))]);
  band.stressBytes = new Uint8Array([40, 50]);

  await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: ['spo2', 'stress'],
  });

  // control 上发出的起始请求（首字节 0x01）应包含三种类型
  const startReqs = band
    .writesTo(UUID.control)
    .filter((d) => d[0] === 0x01)
    .map((d) => d[1]);
  assert.deepEqual(startReqs, [0x01, 0x25, 0x13], '活动 0x01 → 血氧 0x25 → 压力 0x13');
});

test('多类型：某一类没数据时跳过，其余照常', async () => {
  installFakeFetch(200);
  const band = new FakeBand(3);
  band.spo2Bytes = null; // 手环上没有血氧
  band.stressBytes = new Uint8Array([55]);

  const result = await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: ['spo2', 'stress'],
  });

  const metrics = new Set(result.samples.map((s) => s.metric));
  assert.ok(metrics.has('heart_rate'), '活动数据不受影响');
  assert.ok(metrics.has('stress'), '压力数据仍在');
  assert.ok(!metrics.has('spo2'), '没有血氧就不产出');
});

test('多类型：extraTypes 为空时只抓活动（不多发请求）', async () => {
  installFakeFetch(200);
  const band = new FakeBand(3);

  await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
  });

  const startReqs = band
    .writesTo(UUID.control)
    .filter((d) => d[0] === 0x01)
    .map((d) => d[1]);
  assert.deepEqual(startReqs, [0x01], '只应有活动的一次起始请求');
});


/* ------------------------------------------------------------------ */
/* 端点命令：电量 / 实时步数 / 实时心率                                 */
/* ------------------------------------------------------------------ */

test('端点：同步时顺手读电量（端点 0x0029）', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);
  band.fakeBattery = 73;

  const result = await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
    readBattery: true,
  });

  assert.ok(result.battery, '应该读到电量');
  assert.equal(result.battery!.level, 73);
  assert.equal(result.battery!.charging, false);

  // 确实向 0x0029 发了 [0x03] 请求
  const batCmd = band.endpointCommands.find((c) => c.type === 0x0029);
  assert.ok(batCmd, '必须向端点 0x0029 发请求');
  assert.deepEqual(batCmd!.payload, [0x03]);
});

test('端点：实时采集拿到步数和心率', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);
  band.fakeSteps = 8888;
  band.fakeHeartRate = 82;

  const result = await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
    readBattery: false,
    // 短窗口，测试不要等 12 秒
    realtimeWindowMs: 400,
  });

  assert.equal(result.realtimeSteps, 8888, '应拿到实时步数');
  assert.ok(result.realtimeHeartRate, '应拿到实时心率');
  assert.equal(result.realtimeHeartRate!.length, 1);
  assert.equal(result.realtimeHeartRate![0]!.bpm, 82);

  // 必须开过实时步数（[0x05, 0x01]）和实时心率（[0x04, 0x01]）
  const stepsCmds = band.endpointCommands.filter((c) => c.type === 0x0016).map((c) => c.payload);
  const hrCmds = band.endpointCommands.filter((c) => c.type === 0x001d).map((c) => c.payload);
  assert.ok(
    stepsCmds.some((p) => p[0] === 0x05 && p[1] === 0x01),
    '必须发过「开启实时步数」',
  );
  assert.ok(
    hrCmds.some((p) => p[0] === 0x04 && p[1] === 0x01),
    '必须发过「开启实时心率」',
  );
});

test('端点：实时采集结束后必须关闭两个推送（开关会跨连接保持）', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);
  band.fakeHeartRate = null; // 不推心率，简化

  await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
    readBattery: false,
    realtimeWindowMs: 300,
  });

  const stepsCmds = band.endpointCommands.filter((c) => c.type === 0x0016).map((c) => c.payload);
  const hrCmds = band.endpointCommands.filter((c) => c.type === 0x001d).map((c) => c.payload);

  assert.ok(
    stepsCmds.some((p) => p[0] === 0x05 && p[1] === 0x00),
    '必须发过「关闭实时步数」——手环开关跨连接保持，不关会一直推',
  );
  assert.ok(
    hrCmds.some((p) => p[0] === 0x04 && p[1] === 0x00),
    '必须发过「停止实时心率」',
  );
});

test('端点：realtimeWindowMs=0 时不发任何实时命令（自动同步不该耗电）', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);

  await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
    readBattery: false,
  });

  const realtime = band.endpointCommands.filter(
    (c) => c.type === 0x0016 || c.type === 0x001d,
  );
  assert.equal(realtime.length, 0, '没开实时窗口就不该发实时命令');
});

test('端点：心率采集期间要周期性发 CONTINUE 续期', async () => {
  installFakeFetch(200);
  const band = new FakeBand(2);

  // 窗口 2.2 秒 → 至少应该发 2 次 CONTINUE（1000ms 一次）
  await syncBandDirect(band, {
    authKey: AUTHKEY,
    since: new Date(2026, 9, 21, 0, 0, 0),
    serverBaseUrl: 'http://localhost:3100',
    bridgeToken: 'tok-123',
    extraTypes: [],
    readBattery: false,
    realtimeWindowMs: 2_200,
  });

  const continues = band.endpointCommands.filter(
    (c) => c.type === 0x001d && c.payload[0] === 0x04 && c.payload[1] === 0x02,
  );
  assert.ok(
    continues.length >= 2,
    `必须周期性发 CONTINUE（实际 ${continues.length} 次）—— 不发手环几秒后就停推`,
  );
});
