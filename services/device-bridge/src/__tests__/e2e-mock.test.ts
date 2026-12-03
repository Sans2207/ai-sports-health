/**
 * 端到端（mock 设备）：完整认证三步 + 加密实时上报流。
 * 这一步等价于「手环拿到手后跑通路径 B」——对面换成真硬件只差传输层。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { XiaomiSession } from '../protocol/session.ts';
import { createMockBandTransport } from '../transports/mock.ts';
import type { BasicData } from '../protocol/wear.ts';

const GOOD_KEY = '00112233445566778899aabbccddeeff';

test('mock 全链路：认证通过 → ready → 收到加密 BasicData', async () => {
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 120, chunkSize: 17 });
  const session = new XiaomiSession(transport, GOOD_KEY);
  const basics: BasicData[] = [];
  const events: string[] = [];
  session.on((e) => {
    events.push(e.type);
    if (e.type === 'basic-data') basics.push(e.data);
  });

  await session.start();
  assert.equal(session.getState(), 'ready');

  // 等两拍上报（分片 17B 也验证了帧重组）
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(basics.length >= 2, `期望至少 2 条上报，实际 ${basics.length}`);
  assert.ok(basics[0]!.steps > 0);
  assert.ok(basics[0]!.heartRate! >= 55 && basics[0]!.heartRate! <= 160);
  // 上报必须来自「加密通道」：mock 在 authed 后才用 WriteEnc 发
  await session.stop();
  assert.equal(session.getState(), 'closed');
});

test('authkey 写错：认证失败（设备验签不过），不会进入 ready', async () => {
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 120 });
  const session = new XiaomiSession(transport, 'deadbeefdeadbeefdeadbeefdeadbeef'); // app 拿的是错的
  const reasons: string[] = [];
  session.on((e) => {
    if (e.type === 'auth-failed') reasons.push(e.reason);
  });

  await assert.rejects(() => session.start(), /认证失败/);
  assert.equal(session.getState(), 'closed');
  assert.ok(reasons.length >= 1);
  assert.match(reasons[0]!, /authkey|签名/);
});

test('明文信道阶段的包不会被误当加密流', async () => {
  // 认证完成前设备回包是明文；完成后转 WriteEnc。mock 覆盖两种 opcode，
  // 此测试主要钉住 session 在混合阶段的解码不崩。
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 80 });
  const session = new XiaomiSession(transport, GOOD_KEY);
  let got = 0;
  session.on((e) => {
    if (e.type === 'basic-data') got++;
  });
  await session.start();
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(got >= 1);
  await session.stop();
});
