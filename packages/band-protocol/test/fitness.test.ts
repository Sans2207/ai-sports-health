/**
 * 历史数据分片累加器（纯逻辑）测试。
 * 对应真机链路：通道 5 分片到达 → 静默超时收尾 → 拼成整条文件字节。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { FitnessFileAccumulator, concatChunks } from '../src/fitness.ts';

test('concatChunks：空数组 / 单块 / 多块顺序拼接', () => {
  assert.equal(concatChunks([]).length, 0);
  assert.deepEqual([...concatChunks([Uint8Array.of(1, 2, 3)])], [1, 2, 3]);
  assert.deepEqual([...concatChunks([Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3)])], [1, 2, 3]);
});

test('FitnessFileAccumulator：计数、字节数、按到达顺序拼接', () => {
  const acc = new FitnessFileAccumulator();
  assert.equal(acc.isEmpty, true);
  assert.equal(acc.chunkCount, 0);
  assert.equal(acc.byteLength, 0);
  assert.equal(acc.toBytes().length, 0);

  acc.push(Uint8Array.of(0x01, 0x02));
  acc.push(Uint8Array.of(0x03));
  acc.push(new Uint8Array(0));
  acc.push(Uint8Array.of(0x04, 0x05, 0x06));

  assert.equal(acc.isEmpty, false);
  assert.equal(acc.chunkCount, 4);
  assert.equal(acc.byteLength, 6);
  assert.deepEqual([...acc.toBytes()], [1, 2, 3, 4, 5, 6]);
});

test('FitnessFileAccumulator：toBytes 不消费状态，reset 后可复用', () => {
  const acc = new FitnessFileAccumulator();
  acc.push(Uint8Array.of(9, 9));
  assert.deepEqual([...acc.toBytes()], [9, 9]);
  assert.deepEqual([...acc.toBytes()], [9, 9], '重复调用结果不变');

  acc.reset();
  assert.equal(acc.isEmpty, true);
  assert.equal(acc.chunkCount, 0);
  assert.equal(acc.byteLength, 0);

  acc.push(Uint8Array.of(7));
  assert.deepEqual([...acc.toBytes()], [7]);
});

test('FitnessFileAccumulator：大文件多分片（模拟 1KB / 64B 分片）', () => {
  const acc = new FitnessFileAccumulator();
  const chunkSize = 64;
  const total = 1024;
  for (let offset = 0, index = 0; offset < total; offset += chunkSize, index++) {
    const chunk = new Uint8Array(Math.min(chunkSize, total - offset));
    chunk.fill(index & 0xff);
    chunk[0] = index & 0xff; // 首字节标记分片序号
    acc.push(chunk);
  }
  assert.equal(acc.chunkCount, 16);
  assert.equal(acc.byteLength, 1024);
  const bytes = acc.toBytes();
  assert.equal(bytes.length, 1024);
  assert.equal(bytes[0], 0);
  assert.equal(bytes[64], 1);
  assert.equal(bytes[128], 2);
});
