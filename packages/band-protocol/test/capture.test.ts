/**
 * 内存环形缓冲取证测试（WebView 版的 FrameCapture）。
 * 要点：不写盘、容量固定、超过容量淘汰最旧、hex 导出可被分析脚本直接消费。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_CAPTURE_CAPACITY, FrameCapture } from '../src/capture.ts';

test('FrameCapture：push 计数、hex 与方向记录', () => {
  const capture = new FrameCapture();
  assert.equal(capture.capacity, DEFAULT_CAPTURE_CAPACITY);
  assert.equal(capture.frames, 0);
  assert.equal(capture.size, 0);

  capture.push('tx', 1, 2, Uint8Array.of(0xde, 0xad));
  capture.push('rx', 5, 2, Uint8Array.of(0x01, 0x02, 0x03));

  assert.equal(capture.frames, 2);
  assert.equal(capture.size, 2);
  const entries = capture.entries();
  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.seq, 1);
  assert.equal(entries[0]!.dir, 'tx');
  assert.equal(entries[0]!.ch, 1);
  assert.equal(entries[0]!.op, 2);
  assert.equal(entries[0]!.hex, 'dead');
  assert.equal(entries[0]!.len, 2);
  assert.equal(entries[1]!.seq, 2);
  assert.equal(entries[1]!.dir, 'rx');
  assert.equal(entries[1]!.ch, 5);
  assert.equal(entries[1]!.hex, '010203');
  assert.ok(entries[0]!.t > 0);
});

test('FrameCapture：容量满后淘汰最旧帧，累计计数 / dropped 正确', () => {
  const capture = new FrameCapture(3);
  capture.push('tx', 1, 1, Uint8Array.of(0));
  capture.push('tx', 1, 1, Uint8Array.of(1));
  capture.push('tx', 1, 1, Uint8Array.of(2));
  assert.equal(capture.size, 3);
  assert.equal(capture.dropped, 0);

  capture.push('tx', 1, 1, Uint8Array.of(3));
  capture.push('tx', 1, 1, Uint8Array.of(4));

  assert.equal(capture.frames, 5);
  assert.equal(capture.size, 3);
  assert.equal(capture.dropped, 2);
  // 只剩最近 3 帧（seq 3/4/5），顺序最旧→最新
  assert.deepEqual(capture.entries().map((entry) => entry.seq), [3, 4, 5]);
  assert.deepEqual(capture.toHexList(), ['02', '03', '04']);
});

test('FrameCapture：entries() 返回副本，外部改动不影响内部', () => {
  const capture = new FrameCapture(4);
  capture.push('rx', 1, 2, Uint8Array.of(0xaa));
  const entries = capture.entries();
  entries[0]!.hex = 'tampered';
  entries.push({ seq: 99, t: 0, dir: 'tx', ch: 0, op: 0, hex: '', len: 0 });
  assert.equal(capture.entries().length, 1);
  assert.equal(capture.entries()[0]!.hex, 'aa');
});

test('FrameCapture：toJSONL 每行可解析，字段与 device-bridge 取证文件一致', () => {
  const capture = new FrameCapture();
  capture.push('tx', 1, 2, Uint8Array.of(0x0f, 0xf0));
  capture.push('rx', 5, 2, Uint8Array.of(0x00));
  const lines = capture.toJSONL().trimEnd().split('\n');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const record = JSON.parse(line) as Record<string, unknown>;
    assert.deepEqual(Object.keys(record).sort(), ['ch', 'dir', 'hex', 'op', 't']);
    assert.ok(typeof record['t'] === 'number');
    assert.ok(record['dir'] === 'tx' || record['dir'] === 'rx');
  }
  assert.equal((JSON.parse(lines[0]!) as { hex: string }).hex, '0ff0');
  assert.equal((JSON.parse(lines[1]!) as { ch: number }).ch, 5);
});

test('FrameCapture：clear 重置缓冲与计数；非法容量抛错', () => {
  const capture = new FrameCapture(2);
  capture.push('tx', 1, 1, new Uint8Array(0));
  capture.clear();
  assert.equal(capture.frames, 0);
  assert.equal(capture.size, 0);
  assert.equal(capture.toJSONL(), '');

  assert.throws(() => new FrameCapture(0), /正整数/);
  assert.throws(() => new FrameCapture(-1), /正整数/);
  assert.throws(() => new FrameCapture(1.5), /正整数/);
});
