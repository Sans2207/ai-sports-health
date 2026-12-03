/**
 * 端到端（mock 设备）：历史数据同步序列。
 *
 * 覆盖的是**真实会出错的环节**：id 列表应答、通道 5 的分片收集、分片顺序、
 * 以及"静默超时收尾"这个目前唯一可用的结束判定。
 * mock 发的 48 字节 / 3 片是确定性数据：每片首字节 = 分片序号，其余 = fitnessId。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { XiaomiSession } from '../protocol/session.ts';
import { createMockBandTransport } from '../transports/mock.ts';
import { FITNESS_ID } from '../protocol/wear.ts';

const GOOD_KEY = '00112233445566778899aabbccddeeff';

test('syncFitness：问 id → 逐条收文件 → 确认，分片按序重组', async () => {
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 10_000 });
  const session = new XiaomiSession(transport, GOOD_KEY);
  await session.start();

  const ids = await session.getTodayFitnessIds(1000);
  assert.deepEqual(ids, [FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]);

  const results = await session.syncFitness(ids, 120);
  assert.equal(results.length, 2, '两条 id 都要有结果');
  assert.deepEqual(results.map((r) => r.id), [41, 50]);
  for (const r of results) {
    assert.equal(r.chunks, 3, `id=${r.id} 应收到 3 片，实际 ${r.chunks}`);
    assert.equal(r.bytes, 48, `id=${r.id} 总字节应为 48，实际 ${r.bytes}`);
  }

  // 顺序与内容：每片首字节是序号（0/1/2），其余填 fitnessId
  const file = await session.fetchFitnessFile(FITNESS_ID.wearSportDataV2A, 120);
  assert.equal(file.bytes[0], 0);
  assert.equal(file.bytes[1], 50);
  assert.equal(file.bytes[16], 1);
  assert.equal(file.bytes[32], 2);
  assert.equal(file.bytes[33], 50);

  await session.stop();
});

test('并发收两个文件会被拒绝（避免两个等待者互相覆盖）', async () => {
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 10_000 });
  const session = new XiaomiSession(transport, GOOD_KEY);
  await session.start();

  // 第一份文件要等静默超时（120ms）才结束，这期间第二次请求必须被拒
  const first = session.fetchFitnessFile(FITNESS_ID.syncSleepResult, 120);
  await assert.rejects(() => session.fetchFitnessFile(FITNESS_ID.wearSportDataV2A, 120), /还没结束/);
  await first;

  await session.stop();
});

test('设备不响应历史数据命令时，超时报错而不是永远挂住', async () => {
  const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 10_000, ignoreFitness: true });
  const session = new XiaomiSession(transport, GOOD_KEY);
  await session.start();

  await assert.rejects(
    () => session.fetchFitnessFile(FITNESS_ID.syncSleepResult, 120, 120),
    /没有推送任何文件分片/,
  );
  await assert.rejects(() => session.getTodayFitnessIds(120), /没回 id 列表/);

  await session.stop();
});

test('取证：只在认证后落盘，且能抓到通道 5 的明文', async () => {
  const { mkdtempSync, readFileSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { decodeWearPacket } = await import('../protocol/wear.ts');

  const dir = mkdtempSync(join(tmpdir(), 'ash-capture-'));
  process.env.BRIDGE_CAPTURE_DIR = dir;
  try {
    const transport = createMockBandTransport({ authKey: GOOD_KEY, reportIntervalMs: 10_000 });
    const session = new XiaomiSession(transport, GOOD_KEY);
    await session.start();
    await session.syncFitness([FITNESS_ID.syncSleepResult], 120);
    await session.stop();

    const file = join(dir, readdirSync(dir)[0]!);
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { dir: string; ch: number; hex: string });
    assert.ok(lines.length > 0, '取证文件不应为空');
    assert.ok(lines.some((l) => l.ch === 5 && l.dir === 'rx'), '必须抓到通道 5 的接收帧');
    // 认证帧（id 26/27）绝不能被写进取证
    for (const l of lines) {
      if (l.ch !== 1) continue;
      const kind = decodeWearPacket(Buffer.from(l.hex, 'hex')).kind;
      assert.ok(!String(kind).startsWith('auth-'), `取证里出现了认证帧：${kind}`);
    }
  } finally {
    delete process.env.BRIDGE_CAPTURE_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});
