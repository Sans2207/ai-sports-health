/**
 * L1 分帧层测试：CRC 已知向量、线上字节布局、往返、半包/坏 magic/坏 CRC 等否定路径。
 *
 * 帧布局是互操作事实（改了真机就不认），所以除了往返，还逐字节钉住头部：
 * magic(A5 A5) / type|frx / seq / length(小端) / crc16(小端)。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { crc16Arc } from '../src/crc.ts';
import { L1_TYPE, l1Encode, l1TryDecode } from '../src/l1.ts';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

test('CRC-16/ARC 标准向量', () => {
  assert.equal(crc16Arc(new TextEncoder().encode('123456789')), 0xbb3d);
  assert.equal(crc16Arc(new Uint8Array(0)), 0x0000);
  assert.equal(crc16Arc(Uint8Array.of(0x00)), 0x0000);
  // 单字节 0x01 → 按位算得 0xC0C1（ARC 的常见校验值之一）
  assert.equal(crc16Arc(Uint8Array.of(0x01)), 0xc0c1);
});

test('L1 帧头字节布局（小端 + type|frx 位）', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: true, seq: 0x42, payload: Uint8Array.of(1, 2, 3) });
  assert.equal(frame.length, 8 + 3);
  assert.equal(frame[0], 0xa5);
  assert.equal(frame[1], 0xa5);
  assert.equal(frame[2], 0x13, 'type=Data(3) | frx(0x10)');
  assert.equal(frame[3], 0x42);
  assert.equal(frame[4], 0x03, 'length 低字节');
  assert.equal(frame[5], 0x00, 'length 高字节');
  const crc = crc16Arc(Uint8Array.of(1, 2, 3));
  assert.equal(frame[6], crc & 0xff);
  assert.equal(frame[7], (crc >>> 8) & 0xff);
  assert.equal(hex(frame.subarray(8)), '010203');
});

test('L1 四种 type 与 frx 位不互相污染', () => {
  for (const type of [L1_TYPE.nak, L1_TYPE.ack, L1_TYPE.cmd, L1_TYPE.data]) {
    for (const frx of [false, true]) {
      const frame = l1Encode({ type, frx, seq: 7, payload: new Uint8Array(0) });
      const decoded = l1TryDecode(frame);
      assert.ok('packet' in decoded);
      if (!('packet' in decoded)) return;
      assert.equal(decoded.packet.type, type);
      assert.equal(decoded.packet.frx, frx);
      assert.equal(decoded.packet.seq, 7);
      assert.equal(decoded.packet.payload.length, 0);
      assert.equal(decoded.consumed, 8);
    }
  }
});

test('L1 编码/解码往返（含 256B payload、seq 掩码）', () => {
  const payload = Uint8Array.from({ length: 256 }, (_, i) => i & 0xff);
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 0x1ff, payload });
  assert.equal(frame[3], 0xff, 'seq 只取低 8 位');
  const result = l1TryDecode(frame);
  assert.ok('packet' in result);
  if (!('packet' in result)) return;
  assert.equal(result.packet.seq, 0xff);
  assert.deepEqual([...result.packet.payload], [...payload]);
  assert.equal(result.consumed, frame.length);
});

test('L1 半包：字节不够头部 / 不够 payload 都返回 wantMore', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 1, payload: Uint8Array.of(9, 9, 9) });
  assert.ok('wantMore' in l1TryDecode(new Uint8Array(0)));
  assert.ok('wantMore' in l1TryDecode(frame.slice(0, 7)));
  assert.ok('wantMore' in l1TryDecode(frame.slice(0, 9)));
  // 差 1 字节补齐后即可解出
  assert.ok('packet' in l1TryDecode(frame));
});

test('L1 坏 magic：可被调用方跳 1 字节重新同步', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 3, payload: Uint8Array.of(1) });
  const noisy = new Uint8Array(frame.length + 1);
  noisy[0] = 0x77;
  noisy.set(frame, 1);
  assert.ok('badMagic' in l1TryDecode(noisy));
  // 跳过 1 字节后就是好帧
  const resynced = l1TryDecode(noisy.slice(1));
  assert.ok('packet' in resynced);
});

test('L1 坏 CRC：payload 被篡改必须报 badCrc（不是静默接受）', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 5, payload: Uint8Array.of(1, 2, 3, 4) });
  frame[frame.length - 1] = (frame[frame.length - 1]! + 1) & 0xff;
  assert.ok('badCrc' in l1TryDecode(frame));

  // 篡改 crc 字段本身同样失败
  const badCrcField = l1Encode({ type: L1_TYPE.data, frx: false, seq: 5, payload: Uint8Array.of(1, 2, 3, 4) });
  badCrcField[6] = (badCrcField[6]! + 1) & 0xff;
  assert.ok('badCrc' in l1TryDecode(badCrcField));
});

test('L1 大长度字段但字节不足时是 wantMore，不会越界读', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 2, payload: Uint8Array.of(1, 2) });
  frame[4] = 0xff;
  frame[5] = 0x00; // 谎称 255 字节 payload
  assert.ok('wantMore' in l1TryDecode(frame));
});
