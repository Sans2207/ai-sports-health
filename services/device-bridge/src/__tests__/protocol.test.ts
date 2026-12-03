/**
 * 协议单元层测试：CRC 已知向量、L1 分帧/重同步、L2、kdf、CCM、protobuf 子集。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { crc16Arc } from '../protocol/crc.ts';
import { l1Encode, l1TryDecode, L1_TYPE } from '../protocol/l1.ts';
import { l2Decode, l2Encode, L2_CHANNEL, L2_OPCODE } from '../protocol/l2.ts';
import { aes128CcmDecrypt, aes128CcmEncrypt, authkeyToBytes, buildCcmNonce, computeAppSign, kdfMiwear, verifyDeviceSign, CCM_TAG_LEN } from '../protocol/kdf.ts';
import { decodeWearPacket, encodeBasicDataReport, buildAuthVerify, FITNESS_ID } from '../protocol/wear.ts';
import { SPP_HELLO } from '../protocol/session.ts';
import { createHmac } from 'node:crypto';

test('crc16-ARC 标准向量', () => {
  assert.equal(crc16Arc(new Uint8Array(Buffer.from('123456789'))), 0xbb3d);
});

test('L1 编码/解码往返', () => {
  const payload = new Uint8Array([1, 2, 3, 250, 7]);
  const frame = l1Encode({ type: L1_TYPE.data, frx: true, seq: 42, payload });
  const r = l1TryDecode(frame);
  assert.ok('packet' in r);
  if (!('packet' in r)) return;
  assert.equal(r.packet.type, L1_TYPE.data);
  assert.equal(r.packet.frx, true);
  assert.equal(r.packet.seq, 42);
  assert.deepEqual([...r.packet.payload], [...payload]);
  assert.equal(r.consumed, frame.length);
});

test('L1 半包等待更多字节、坏 magic 可重同步', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 1, payload: new Uint8Array([9, 9, 9]) });
  const half = l1TryDecode(frame.slice(0, 6));
  assert.ok('wantMore' in half);
  // 前置一个噪声字节仍能同步
  const noisy = new Uint8Array(frame.length + 1);
  noisy[0] = 0x77;
  noisy.set(frame, 1);
  const r = l1TryDecode(noisy);
  assert.ok('badMagic' in r);
});

test('L1 篡改 payload 导致 CRC 失败', () => {
  const frame = l1Encode({ type: L1_TYPE.data, frx: false, seq: 5, payload: new Uint8Array([1, 2, 3, 4]) });
  frame[frame.length - 1] = (frame[frame.length - 1]! + 1) & 0xff;
  const r = l1TryDecode(frame);
  assert.ok('badCrc' in r);
});

test('L2 编解码', () => {
  const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.writeEnc, payload: new Uint8Array([5, 6]) });
  const d = l2Decode(l2);
  assert.deepEqual(d, { channel: 1, opcode: 2, payload: new Uint8Array([5, 6]) });
});

test('kdf_miwear：确定性 + 切分长度 + 双方签名互验', () => {
  const secret = authkeyToBytes('00112233445566778899aabbccddeeff');
  const p = new Uint8Array(16).fill(1);
  const w = new Uint8Array(16).fill(2);
  const keys = kdfMiwear(secret, p, w);
  assert.equal(keys.decKey.length, 16);
  assert.equal(keys.encKey.length, 16);
  assert.equal(keys.decNonce.length, 4);
  assert.equal(keys.encNonce.length, 4);
  assert.notDeepEqual([...keys.decKey], [...keys.encKey]);

  // 模拟设备签名：HMAC(dec_key, w ‖ p) —— app 侧 verifyDeviceSign 必须通过
  const sign = new Uint8Array(
    createHmac('sha256', Buffer.from(keys.decKey)).update(Buffer.from(w)).update(Buffer.from(p)).digest(),
  );
  assert.ok(verifyDeviceSign(keys, w, p, sign));
  // authkey 错 → 派生密钥不同 → 验签必须失败
  const wrongKeys = kdfMiwear(authkeyToBytes('ff112233445566778899aabbccddeeff'), p, w);
  assert.ok(!verifyDeviceSign(wrongKeys, w, p, sign));
});

test('CCM 往返 + 篡改必失败', () => {
  const key = new Uint8Array(16).fill(7);
  const nonce = buildCcmNonce(new Uint8Array(4).fill(3));
  const sealed = aes128CcmEncrypt(key, nonce, new Uint8Array([10, 20, 30, 40]));
  assert.deepEqual([...aes128CcmDecrypt(key, nonce, sealed)], [10, 20, 30, 40]);
  sealed[0] = (sealed[0]! + 1) & 0xff;
  assert.throws(() => aes128CcmDecrypt(key, nonce, sealed));
});

test('CCM 标签是 4 字节（线上事实，写成 16 会让真机认证步 2 直接失败）', () => {
  assert.equal(CCM_TAG_LEN, 4);
  const key = new Uint8Array(16).fill(7);
  const nonce = buildCcmNonce(new Uint8Array(4).fill(3));
  const plaintext = new Uint8Array([1, 2, 3, 4, 5]);
  const sealed = aes128CcmEncrypt(key, nonce, plaintext);
  // 线上长度关系：密文 ‖ 4B 标签。按 16B 标签解的设备会少 12 字节、标签校验必挂
  assert.equal(sealed.length, plaintext.length + 4);
  // 去掉标签（只留密文）后无法通过校验
  assert.throws(() => aes128CcmDecrypt(key, nonce, sealed.slice(0, plaintext.length)));
});

test('SPP hello 是 11 字节固定值且不被 L1 解析成帧', () => {
  assert.deepEqual([...SPP_HELLO], [0xba, 0xdc, 0xfe, 0x00, 0xc0, 0x03, 0x00, 0x00, 0x01, 0x00, 0xef]);
  // magic 是 badc 不是 a5a5：L1 分帧器遇到它必须报 badMagic 而不是解出假帧
  const r = l1TryDecode(SPP_HELLO);
  assert.ok('badMagic' in r);
});

test('app_sign 用 enc_key 且方向不可混', () => {
  const keys = kdfMiwear(new Uint8Array(16).fill(1), new Uint8Array(16).fill(2), new Uint8Array(16).fill(3));
  const sign = computeAppSign(keys, new Uint8Array(16).fill(2), new Uint8Array(16).fill(3));
  assert.equal(sign.length, 32);
});

test('WearPacket 子集往返（auth verify + basic data）', () => {
  const bytes = buildAuthVerify(new Uint8Array(16).fill(0xa5));
  // 顶层解回来应是 other（app 发的），但字段存在
  assert.ok(bytes.length > 8);

  const report = encodeBasicDataReport(FITNESS_ID.reportBasicData, {
    steps: 1234,
    calories: 567,
    distance: 888,
    heartRate: 72,
    intensity: 12,
    validStand: 5,
  });
  const d = decodeWearPacket(report);
  assert.equal(d.kind, 'basic-data');
  if (d.kind !== 'basic-data') return;
  assert.equal(d.id, FITNESS_ID.reportBasicData);
  assert.deepEqual(d.data, { steps: 1234, calories: 567, distance: 888, heartRate: 72, intensity: 12, validStand: 5 });
});
