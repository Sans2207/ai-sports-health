/**
 * kdf_miwear / 设备签名 / CCM 封装层测试。
 *
 * 这里的关键不是"函数能跑"，而是**与原 node:crypto 实现逐字节等价**：
 * 认证密钥错一位，真机就会停在 authenticating（不报错、只是不回包），
 * 所以用 node:crypto 写一份参考实现做对拍。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, createDecipheriv, createHmac, randomBytes as nodeRandomBytes } from 'node:crypto';

import {
  CCM_TAG_LEN,
  aes128CcmDecrypt,
  aes128CcmEncrypt,
  authkeyToBytes,
  buildCcmNonce,
  computeAppSign,
  kdfMiwear,
  randomBytes16,
  verifyDeviceSign,
} from '../src/kdf.ts';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** 参考实现：照搬原 device-bridge 的 node:crypto 逻辑，用于对拍 */
function referenceKdf(secret: Uint8Array, phoneNonce: Uint8Array, watchNonce: Uint8Array): Buffer {
  const initKey = Buffer.concat([Buffer.from(phoneNonce), Buffer.from(watchNonce)]);
  const hmacKey = createHmac('sha256', initKey).update(Buffer.from(secret)).digest();
  const okm = Buffer.alloc(64);
  let prev = Buffer.alloc(0);
  let offset = 0;
  for (let counter = 1; counter <= 3 && offset < 64; counter++) {
    prev = createHmac('sha256', hmacKey)
      .update(prev)
      .update(Buffer.from('miwear-auth'))
      .update(Buffer.from([counter]))
      .digest();
    const end = Math.min(offset + 32, 64);
    prev.copy(okm, offset, 0, end - offset);
    offset = end;
  }
  return okm;
}

test('CCM 标签长度是 4（线上事实）', () => {
  assert.equal(CCM_TAG_LEN, 4);
});

test('authkeyToBytes：合法输入（大小写 / 空白）与否定路径', () => {
  const expected = [0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
  assert.deepEqual([...authkeyToBytes('00112233445566778899aabbccddeeff')], expected);
  assert.deepEqual([...authkeyToBytes('  00112233445566778899AABBCCDDEEFF  ')], expected);
  assert.throws(() => authkeyToBytes('00112233445566778899aabbccddee'), /32 位十六进制/);
  assert.throws(() => authkeyToBytes('00112233445566778899aabbccddeeff00'), /32 位十六进制/);
  assert.throws(() => authkeyToBytes('zz112233445566778899aabbccddeeff'), /32 位十六进制/);
  assert.throws(() => authkeyToBytes(''), /32 位十六进制/);
});

test('kdfMiwear 与 node:crypto 参考实现逐字节等价（确定性）', () => {
  for (let round = 0; round < 20; round++) {
    const secret = new Uint8Array(nodeRandomBytes(16));
    const phone = new Uint8Array(nodeRandomBytes(16));
    const watch = new Uint8Array(nodeRandomBytes(16));
    const expected = referenceKdf(secret, phone, watch);
    const keys = kdfMiwear(secret, phone, watch);

    const actual = Buffer.concat([Buffer.from(keys.decKey), Buffer.from(keys.encKey), Buffer.from(keys.decNonce), Buffer.from(keys.encNonce)]);
    assert.equal(hex(actual), expected.subarray(0, 40).toString('hex'), `round=${round}`);
    // 再算一次必须完全一样（纯函数、无隐藏状态）
    const again = kdfMiwear(secret, phone, watch);
    assert.equal(hex(again.encKey), hex(keys.encKey));
  }
});

test('kdfMiwear 切分长度 / 互异 / 输入长度校验', () => {
  const secret = authkeyToBytes('00112233445566778899aabbccddeeff');
  const phone = new Uint8Array(16).fill(1);
  const watch = new Uint8Array(16).fill(2);
  const keys = kdfMiwear(secret, phone, watch);
  assert.equal(keys.decKey.length, 16);
  assert.equal(keys.encKey.length, 16);
  assert.equal(keys.decNonce.length, 4);
  assert.equal(keys.encNonce.length, 4);
  assert.notDeepEqual([...keys.decKey], [...keys.encKey]);
  assert.notDeepEqual([...keys.decNonce], [...keys.encNonce]);

  assert.throws(() => kdfMiwear(new Uint8Array(15), phone, watch), /16 字节/);
  assert.throws(() => kdfMiwear(secret, new Uint8Array(17), watch), /16 字节/);
  assert.throws(() => kdfMiwear(secret, phone, new Uint8Array(0)), /16 字节/);
});

test('verifyDeviceSign：正向通过，authkey 错 / 签名篡改 / 长度不符必须失败', () => {
  const secret = authkeyToBytes('00112233445566778899aabbccddeeff');
  const phone = new Uint8Array(16).fill(1);
  const watch = new Uint8Array(16).fill(2);
  const keys = kdfMiwear(secret, phone, watch);

  // 设备侧签名 = HMAC-SHA256(dec_key, watch ‖ phone)
  const deviceSign = new Uint8Array(
    createHmac('sha256', Buffer.from(keys.decKey)).update(Buffer.from(watch)).update(Buffer.from(phone)).digest(),
  );
  assert.ok(verifyDeviceSign(keys, watch, phone, deviceSign));

  // 方向反了（phone ‖ watch）必须失败 —— 防止把两个 nonce 顺序写错
  const reversed = new Uint8Array(
    createHmac('sha256', Buffer.from(keys.decKey)).update(Buffer.from(phone)).update(Buffer.from(watch)).digest(),
  );
  assert.ok(!verifyDeviceSign(keys, watch, phone, reversed));

  const tampered = deviceSign.slice();
  tampered[0] = (tampered[0]! + 1) & 0xff;
  assert.ok(!verifyDeviceSign(keys, watch, phone, tampered));

  assert.ok(!verifyDeviceSign(keys, watch, phone, deviceSign.slice(0, 31)), '长度不符必须 false 而不是抛错');

  const wrongKeys = kdfMiwear(authkeyToBytes('ff112233445566778899aabbccddeeff'), phone, watch);
  assert.ok(!verifyDeviceSign(wrongKeys, watch, phone, deviceSign));
});

test('computeAppSign = HMAC(encKey, phone ‖ watch)，32 字节且与 node 对拍', () => {
  const secret = authkeyToBytes('00112233445566778899aabbccddeeff');
  const phone = new Uint8Array(16).fill(2);
  const watch = new Uint8Array(16).fill(3);
  const keys = kdfMiwear(secret, phone, watch);
  const appSign = computeAppSign(keys, phone, watch);

  const expected = createHmac('sha256', Buffer.from(keys.encKey)).update(Buffer.from(phone)).update(Buffer.from(watch)).digest();
  assert.equal(appSign.length, 32);
  assert.equal(hex(appSign), expected.toString('hex'));

  // app_sign 用 enc_key、device_sign 用 dec_key：两者绝不能相等
  const deviceSign = new Uint8Array(
    createHmac('sha256', Buffer.from(keys.decKey)).update(Buffer.from(watch)).update(Buffer.from(phone)).digest(),
  );
  assert.notEqual(hex(appSign), hex(deviceSign));
});

test('buildCcmNonce：4B encNonce ‖ 8B 全 0', () => {
  const nonce = buildCcmNonce(Uint8Array.from([0xde, 0xad, 0xbe, 0xef]));
  assert.equal(nonce.length, 12);
  assert.equal(hex(nonce), 'deadbeef0000000000000000');
});

test('aes128CcmEncrypt/Decrypt 往返 + 长度关系 + node:crypto 对拍', () => {
  const key = new Uint8Array(16).fill(7);
  const nonce = buildCcmNonce(new Uint8Array(4).fill(3));
  const plaintext = Uint8Array.from([10, 20, 30, 40, 50]);
  const sealed = aes128CcmEncrypt(key, nonce, plaintext);
  assert.equal(sealed.length, plaintext.length + 4);
  assert.deepEqual([...aes128CcmDecrypt(key, nonce, sealed)], [...plaintext]);

  const cipher = createCipheriv('aes-128-ccm', Buffer.from(key), Buffer.from(nonce), {
    authTagLength: 4,
    plaintextLength: plaintext.length,
  } as never) as ReturnType<typeof createCipheriv>;
  const expected = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final(), cipher.getAuthTag()]);
  assert.equal(hex(sealed), expected.toString('hex'));

  const decipher = createDecipheriv('aes-128-ccm', Buffer.from(key), Buffer.from(nonce), {
    authTagLength: 4,
    plaintextLength: plaintext.length,
  } as never) as ReturnType<typeof createDecipheriv>;
  decipher.setAuthTag(expected.subarray(expected.length - 4));
  assert.deepEqual([...aes128CcmDecrypt(key, nonce, new Uint8Array(expected))], [...plaintext]);
});

test('aes128Ccm 否定路径：篡改、错密钥、标签不足、nonce 不是 12B', () => {
  const key = new Uint8Array(16).fill(7);
  const nonce = buildCcmNonce(new Uint8Array(4).fill(3));
  const sealed = aes128CcmEncrypt(key, nonce, Uint8Array.from([1, 2, 3, 4]));

  const tampered = sealed.slice();
  tampered[0] = (tampered[0]! + 1) & 0xff;
  assert.throws(() => aes128CcmDecrypt(key, nonce, tampered), /认证标签/);
  assert.throws(() => aes128CcmDecrypt(new Uint8Array(16).fill(9), nonce, sealed), /认证标签/);
  assert.throws(() => aes128CcmDecrypt(key, nonce, sealed.slice(0, 3)), /长度不足/);
  assert.throws(() => aes128CcmDecrypt(key, new Uint8Array(11), sealed), /12 字节/);
  assert.throws(() => aes128CcmEncrypt(key, new Uint8Array(13), new Uint8Array(2)), /12 字节/);
});

test('randomBytes16：16 字节、非全零、两次不同', () => {
  const a = randomBytes16();
  const b = randomBytes16();
  assert.equal(a.length, 16);
  assert.notDeepEqual([...a], [...b]);
  assert.ok(a.some((byte) => byte !== 0));
});
