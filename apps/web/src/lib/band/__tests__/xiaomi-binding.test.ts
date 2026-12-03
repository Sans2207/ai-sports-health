/**
 * 手机端绑定会话单测：用内存 mock 手环跑完整 BindLocal v2 五步。
 *
 * 为什么值得测：真机上绑定失败只会显示一句话，分不清是「链路没启动 / 设备不认帧 /
 * 签名方向反了 / 手环没点确认 / 已绑定过」。这里用 mock 设备把每条分支都跑一遍，
 * 把「哪一步该报什么错」钉死，真机对不上时能立刻缩小范围。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  L1_CMD_CODE,
  L1_TYPE,
  L2_CHANNEL,
  L2_OPCODE,
  generateBindingKeyPair,
  hmacSha256,
  hkdfSha256Expand,
  hkdfSha256Extract,
  l1CmdEncode,
  l1Encode,
  l1TryDecode,
  l2Decode,
  l2Encode,
  protoRoot,
  splitBoundKeys,
} from '@ash/band-protocol';

import { XiaomiBindingSession, accountErrorText } from '../xiaomi-protocol/binding.ts';
import type { XiaomiBandTransport } from '../xiaomi-protocol/transport.ts';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const WearPacket = protoRoot.lookupType('WearPacket');
const Account = protoRoot.lookupType('Account');

/** 把 Account payload 包成 WearPacket(account) 的线上字节 */
function encodeAccount(payload: Record<string, unknown>, id = 17): Uint8Array {
  const accountBytes = new Uint8Array(Account.encode(Account.create(payload)).finish());
  return new Uint8Array(WearPacket.encode(WearPacket.create({ type: 1, id, account: Account.decode(accountBytes) })).finish());
}

interface L1Pkt {
  type: number;
  seq: number;
  payload: Uint8Array;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  // 显式标注 ArrayBuffer 载体：TS 5.7 起 Uint8Array 带泛型参数，
  // 默认推断出的 ArrayBufferLike 不能赋给要求 ArrayBuffer 的位置。
  const out = new Uint8Array(new ArrayBuffer(a.length + b.length));
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** 内存 mock 手环：按 BindLocal v2 协议回应 */
class MockBand implements XiaomiBandTransport {
  readonly kind = 'capacitor-ble' as const;
  readonly label = 'mock-band';
  private dataCb: ((b: Uint8Array) => void) | null = null;
  private closeCb: ((r: string) => void) | null = null;
  private rx = new Uint8Array(0);
  private seq = 0;
  private deviceKeyPair: Awaited<ReturnType<typeof generateBindingKeyPair>> | null = null;
  private appPublicKey: Uint8Array | null = null;
  private appRandom: Uint8Array | null = null;
  private readonly deviceRandom: Uint8Array = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
  readonly seen: string[] = [];
  boundAuthKey: string | null = null;
  failAt: 'none' | 'no-info' | 'reject-confirm' | 'error-code-have-bound' | 'bad-sign' = 'none';

  async connect(): Promise<void> {}
  onData(cb: (b: Uint8Array) => void): void {
    this.dataCb = cb;
  }
  onClose(cb: (r: string) => void): void {
    this.closeCb = cb;
  }
  async close(): Promise<void> {
    void this.closeCb;
  }

  async write(bytes: Uint8Array): Promise<void> {
    this.rx = concat(this.rx, bytes);
    for (;;) {
      const r = l1TryDecode(this.rx);
      if ('wantMore' in r) return;
      if ('badMagic' in r || 'badCrc' in r) {
        this.rx = this.rx.slice(1);
        continue;
      }
      this.rx = this.rx.slice(r.consumed);
      await this.handle(r.packet as L1Pkt);
    }
  }

  private emitPb(pbBytes: Uint8Array): void {
    const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: pbBytes });
    this.dataCb?.(l1Encode({ type: L1_TYPE.data, frx: false, seq: this.seq++ & 0xff, payload: l2 }));
  }

  private emitAck(seq: number): void {
    this.dataCb?.(l1Encode({ type: L1_TYPE.ack, frx: false, seq: seq & 0xff, payload: new Uint8Array(0) }));
  }

  private async handle(packet: L1Pkt): Promise<void> {
    if (packet.type === L1_TYPE.cmd) {
      this.dataCb?.(
        l1Encode({ type: L1_TYPE.cmd, frx: false, seq: 0, payload: l1CmdEncode({ cmd: L1_CMD_CODE.startRsp, sendTimeout: 6000 }) }),
      );
      return;
    }
    if (packet.type === L1_TYPE.ack) return;
    if (packet.type !== L1_TYPE.data) return;

    this.emitAck(packet.seq);

    const l2 = l2Decode(packet.payload);
    if (!l2 || l2.channel !== L2_CHANNEL.pb) return;

    const pkt = WearPacket.decode(l2.payload) as unknown as { account?: Record<string, unknown> };
    const account = pkt.account ?? {};

    if (account.bind_start_v2) {
      this.seen.push('bind-start');
      if (this.failAt === 'no-info') return;
      this.emitPb(
        encodeAccount(
          {
            bind_info_v2: {
              verify_mode: 2,
              oob_mode: 0,
              serial_number: '81244/DYAM JQ6V902133',
              mac: '74:FB:17:98:EA:42',
              model: 'M2616B1',
              did: '81244/DYAMJQ6V902133',
              device_random: this.deviceRandom,
            },
          },
          17,
        ),
      );
      return;
    }

    if (account.local_app_verify) {
      this.seen.push('app-verify');
      this.appPublicKey = (account.local_app_verify as { app_public_key: Uint8Array }).app_public_key;
      this.deviceKeyPair = await generateBindingKeyPair();
      const shared = await this.sharedWithApp();
      let sign = hmacSha256(shared, this.deviceRandom);
      if (this.failAt === 'bad-sign') {
        sign = new Uint8Array(sign);
        sign[0] = sign[0]! ^ 1;
      }
      this.emitPb(
        encodeAccount(
          {
            local_device_verify: {
              device_public_key: this.deviceKeyPair.publicKeyRaw,
              device_random: this.deviceRandom,
              device_sign: sign,
            },
          },
          18,
        ),
      );
      return;
    }

    if (account.local_app_confirm) {
      this.seen.push('app-confirm');
      this.appRandom = (account.local_app_confirm as { app_random: Uint8Array }).app_random;
      this.emitPb(encodeAccount({ local_device_confirm: { confirm_result: this.failAt !== 'reject-confirm' } }, 19));
      return;
    }

    if (account.bind_result_v2) {
      this.seen.push('bind-result');
      if (this.failAt === 'error-code-have-bound') {
        this.emitPb(encodeAccount({ error_code: 1 }, 25));
        return;
      }
      const shared = await this.sharedWithApp();
      const salt = concat(this.appRandom!, this.deviceRandom);
      const okm = hkdfSha256Expand(hkdfSha256Extract(salt, shared), utf8('miwear-bind'), 64);
      this.boundAuthKey = splitBoundKeys(okm).authKey;
      this.emitPb(encodeAccount({ error_code: 0 }, 25));
      return;
    }
  }

  private async sharedWithApp(): Promise<Uint8Array> {
    const subtle = globalThis.crypto.subtle;
    const raw = new Uint8Array(this.appPublicKey!.length);
    raw.set(this.appPublicKey!);
    const appKey = await subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await subtle.deriveBits({ name: 'ECDH', public: appKey }, this.deviceKeyPair!.privateKey, 256);
    return new Uint8Array(bits);
  }
}
/* ------------------------------------------------------------------ */
/* 用例                                                                */
/* ------------------------------------------------------------------ */

test('完整绑定：五步走完，返回 32 位 hex authkey，且与设备侧派生的一致', async () => {
  const band = new MockBand();
  const session = new XiaomiBindingSession(band, { userId: 'ash-demo-user', linkSettleMs: 0 });
  const steps: number[] = [];
  session.on((e) => {
    if (e.type === 'step') steps.push(e.step);
  });

  const result = await session.run();

  assert.equal(result.authKey.length, 32);
  assert.match(result.authKey, /^[0-9a-f]{32}$/);
  assert.equal(result.device.mac, '74:FB:17:98:EA:42');
  assert.equal(result.device.model, 'M2616B1');

  // 设备侧独立派生的 authkey 必须与我们拿到的一致（证明 ECDH/HKDF/切片全对）
  assert.equal(band.boundAuthKey, result.authKey);

  // 四个包都必须真的发出去过
  assert.deepEqual(band.seen, ['bind-start', 'app-verify', 'app-confirm', 'bind-result']);
  // 步骤要按 1,2,3,4,5 推进
  assert.deepEqual(steps, [1, 2, 3, 4, 5]);

  await session.stop();
});

test('设备不回 BindInfoV2 → 明确报「没回设备信息」并提示去解绑', async () => {
  const band = new MockBand();
  band.failAt = 'no-info';
  const session = new XiaomiBindingSession(band, { userId: 'u1', linkSettleMs: 0, stepTimeouts: FAST });
  await assert.rejects(
    () => session.run(),
    (err: unknown) => /设备信息|解绑/.test((err as Error).message),
  );
  await session.stop();
});

test('设备拒绝确认（confirm_result=false）→ 明确报「手环没确认」', async () => {
  const band = new MockBand();
  band.failAt = 'reject-confirm';
  const session = new XiaomiBindingSession(band, { userId: 'u1', linkSettleMs: 0, stepTimeouts: FAST });
  await assert.rejects(
    () => session.run(),
    (err: unknown) => /确认|取消/.test((err as Error).message),
  );
  await session.stop();
});

test('设备签名不对 → 中断绑定，错误信息里说清是签名校验失败', async () => {
  const band = new MockBand();
  band.failAt = 'bad-sign';
  const session = new XiaomiBindingSession(band, { userId: 'u1', linkSettleMs: 0, stepTimeouts: FAST });
  await assert.rejects(
    () => session.run(),
    (err: unknown) => /签名校验失败/.test((err as Error).message),
  );
  await session.stop();
});

test('手环回 HAVE_BOUND(1) → 明确提示去小米运动健康解绑', async () => {
  const band = new MockBand();
  band.failAt = 'error-code-have-bound';
  const session = new XiaomiBindingSession(band, { userId: 'u1', linkSettleMs: 0, stepTimeouts: FAST });
  await assert.rejects(
    () => session.run(),
    (err: unknown) => /HAVE_BOUND|已经绑定过|解绑/.test((err as Error).message),
  );
  await session.stop();
});

test('accountErrorText：常见错误码都给人话解释，未收录的不编造', () => {
  assert.match(accountErrorText(1), /已经绑定过/);
  assert.match(accountErrorText(6), /取消/);
  assert.match(accountErrorText(7), /签名/);
  assert.match(accountErrorText(9), /别的账号/);
  assert.match(accountErrorText(99), /99/);
});

/** 各步超时压到很短，让失败用例毫秒级返回（不改生产默认值） */
const FAST = { info: 120, deviceVerify: 120, deviceConfirm: 120, result: 120 } as const;
