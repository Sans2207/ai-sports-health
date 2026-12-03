/**
 * L2 层测试：`channel + opcode + payload` 编解码 + 会话 AES-128-CTR 的两种 IV 模式。
 *
 * CTR 是整个协议栈最容易「认证过了却解不开上报包」的地方（IV 取法有争议），
 * 所以两种模式都既做往返、又与 node:crypto 逐字节对拍，钉住：
 *  - 'key'：IV = 密钥本身，每个包都从计数器 0 重新起一段密钥流；
 *  - 'nonce-counter'：IV = nonce(4B) ‖ 8B 大端计数器，每个 update 计数器 +1。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv } from 'node:crypto';

import { CtrCipher, L2_CHANNEL, L2_OPCODE, ctrDecrypt, l2Decode, l2Encode } from '../src/l2.ts';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

function nodeCtr(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  const cipher = createCipheriv('aes-128-ctr', Buffer.from(key), Buffer.from(iv));
  return Buffer.concat([cipher.update(Buffer.from(data)), cipher.final()]);
}

test('L2 编解码往返（含空 payload / 未知通道不报错）', () => {
  const encoded = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.writeEnc, payload: Uint8Array.of(5, 6) });
  assert.deepEqual([...encoded], [1, 2, 5, 6]);
  assert.deepEqual(l2Decode(encoded), { channel: 1, opcode: 2, payload: Uint8Array.of(5, 6) });

  const empty = l2Encode({ channel: L2_CHANNEL.fileFitness, opcode: L2_OPCODE.write, payload: new Uint8Array(0) });
  assert.deepEqual([...empty], [5, 1]);
  assert.deepEqual(l2Decode(empty), { channel: 5, opcode: 1, payload: new Uint8Array(0) });

  // 截断（0/1 字节）返回 null，而不是抛错或造出假包
  assert.equal(l2Decode(new Uint8Array(0)), null);
  assert.equal(l2Decode(Uint8Array.of(1)), null);
});

test('L2 通道/操作码常量（线上事实）', () => {
  assert.equal(L2_CHANNEL.pb, 1);
  assert.equal(L2_CHANNEL.fileFitness, 5);
  assert.deepEqual({ ...L2_OPCODE }, { write: 1, writeEnc: 2, read: 3 });
});

test("CtrCipher 'key' 模式：IV = 密钥，每包重启密钥流（与 node aes-128-ctr 对拍）", () => {
  const key = new Uint8Array(16).fill(9);
  const nonce = new Uint8Array(4).fill(4);
  const cipher = new CtrCipher(key, nonce, 'key');

  const first = new Uint8Array(40);
  for (let i = 0; i < first.length; i++) first[i] = i;
  const second = Uint8Array.of(1, 2, 3);

  // 默认模式也是 'key'
  assert.equal(new CtrCipher(key, nonce).update(first).length, first.length);

  assert.equal(hex(cipher.update(first)), nodeCtr(key, key, first).toString('hex'), 'IV 必须是 key 本身');
  // 第二个包不继承第一个包的计数器：又是从 IV=key 开始的同一串密钥流
  assert.equal(hex(cipher.update(second)), nodeCtr(key, key, second).toString('hex'));
});

test("CtrCipher 'nonce-counter' 模式：IV = nonce ‖ 8B 大端计数器，逐包 +1", () => {
  const key = new Uint8Array(16).fill(9);
  const nonce = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
  const cipher = new CtrCipher(key, nonce, 'nonce-counter');

  const ivFor = (counter: number): Uint8Array => {
    const iv = new Uint8Array(16);
    iv.set(nonce, 0);
    iv[15] = counter & 0xff;
    return iv;
  };

  const payload = new Uint8Array(20).fill(0x5a);
  assert.equal(hex(cipher.update(payload)), nodeCtr(key, ivFor(0), payload).toString('hex'));
  assert.equal(hex(cipher.update(payload)), nodeCtr(key, ivFor(1), payload).toString('hex'));
  assert.equal(hex(cipher.update(payload)), nodeCtr(key, ivFor(2), payload).toString('hex'));
});

test('CtrCipher 两种模式：加密后能用同参数的另一实例解回（加解密对称）', () => {
  const key = new Uint8Array(16).fill(1);
  const nonce = Uint8Array.from([7, 8, 9, 10]);
  const plaintext = new TextEncoder().encode('WearPacket 会话通道明文，长度跨两个 AES 块。');

  for (const mode of ['key', 'nonce-counter'] as const) {
    const enc = new CtrCipher(key, nonce, mode);
    const dec = new CtrCipher(key, nonce, mode);
    const sealed = enc.update(plaintext);
    assert.notDeepEqual([...sealed], [...plaintext], `mode=${mode}`);
    assert.deepEqual([...dec.update(sealed)], [...plaintext], `mode=${mode}`);
  }
});

test('ctrDecrypt：固定 IV 一次性解密，与 CtrCipher 的对应模式一致', () => {
  const key = new Uint8Array(16).fill(2);
  const iv = new Uint8Array(16).fill(3);
  const plaintext = new Uint8Array(48).fill(0xab);
  const sealed = nodeCtr(key, iv, plaintext);
  assert.equal(hex(ctrDecrypt(key, iv, new Uint8Array(sealed))), hex(plaintext));
  // 空输入不抛错
  assert.equal(ctrDecrypt(key, iv, new Uint8Array(0)).length, 0);
});
