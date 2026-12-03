/**
 * 纯 JS 密码学原语测试：
 *  - SHA-256 / HMAC-SHA256：NIST(FIPS 180-4) 与 RFC 4231 已知向量 + node:crypto 对拍；
 *  - AES-128：NIST SP 800-38A 已知向量（ECB 分组、CTR）；
 *  - AES-CTR：与 node:crypto 的 aes-128-ctr 逐字节对拍（含多块、跨块边界、空输入）；
 *  - AES-CCM：与 node:crypto 的 aes-128-ccm 对拍（标签 4/8/16、长度 0..40、nonce 12/13），
 *    并钉住「篡改/错密钥/截断必抛错」。
 *
 * 测试里可以用 node:crypto（它就是对照组）；**src 里不许用**，见 README 与 typecheck 配置。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes as nodeRandomBytes } from 'node:crypto';

import { hmacSha256, randomBytes, sha256 } from '../src/crypto.ts';
import { aes128CcmOpen, aes128CcmSeal, aes128CtrCrypt, aes128EcbEncrypt, aes128EncryptBlock } from '../src/aes.ts';
import { asciiToBytes, bytesToHex, concatBytes, equalBytesConstantTime, hexToBytes } from '../src/util.ts';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));

/* --------------------------------- 字节工具 -------------------------------- */

test('hex 编解码与 Buffer 行为一致（含大写输入）', () => {
  const bytes = Uint8Array.from([0x00, 0x0f, 0xa5, 0xff, 0x10]);
  assert.equal(bytesToHex(bytes), '000fa5ff10');
  assert.deepEqual([...hexToBytes('000fa5ff10')], [...bytes]);
  assert.deepEqual([...hexToBytes('000FA5FF10')], [...bytes]);
  assert.equal(hexToBytes('').length, 0);
});

test('hex 解析的否定路径：奇数长度 / 非法字符', () => {
  assert.throws(() => hexToBytes('abc'), /偶数/);
  assert.throws(() => hexToBytes('zz'), /非法十六进制字符/);
  assert.throws(() => hexToBytes('0g'), /非法十六进制字符/);
});

test('concatBytes / equalBytesConstantTime / asciiToBytes', () => {
  assert.deepEqual([...concatBytes(Uint8Array.of(1, 2), new Uint8Array(0), Uint8Array.of(3))], [1, 2, 3]);
  assert.deepEqual([...concatBytes()], []);
  assert.ok(equalBytesConstantTime(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 3)));
  assert.ok(!equalBytesConstantTime(Uint8Array.of(1, 2, 3), Uint8Array.of(1, 2, 4)));
  assert.ok(!equalBytesConstantTime(Uint8Array.of(1, 2), Uint8Array.of(1, 2, 3)));
  assert.equal(bytesToHex(asciiToBytes('miwear-auth')), '6d69776561722d61757468');
});

test('randomBytes：长度正确、非全零、两次不同', () => {
  const a = randomBytes(16);
  const b = randomBytes(16);
  assert.equal(a.length, 16);
  assert.equal(b.length, 16);
  assert.ok(a.some((byte) => byte !== 0));
  assert.notDeepEqual([...a], [...b]);
  assert.throws(() => randomBytes(-1));
});

/* --------------------------------- SHA-256 -------------------------------- */

test('SHA-256 NIST 已知向量', () => {
  assert.equal(hex(sha256(new Uint8Array(0))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(sha256(utf8('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    hex(sha256(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  // 500 万个 'a' 的官方向量太慢，用 1 万字符覆盖多块压缩路径并与 node 对拍
  const long = new Uint8Array(10000).fill(0x61);
  assert.equal(hex(sha256(long)), createHash('sha256').update(Buffer.from(long)).digest('hex'));
});

test('SHA-256 与 node:crypto 逐字节对拍（0..200 字节覆盖所有补位余数）', () => {
  for (let length = 0; length <= 200; length++) {
    const data = new Uint8Array(nodeRandomBytes(length));
    assert.equal(hex(sha256(data)), createHash('sha256').update(Buffer.from(data)).digest('hex'), `length=${length}`);
  }
  // 跨 64 字节块边界的特殊长度
  for (const length of [55, 56, 57, 63, 64, 65, 119, 120, 128]) {
    const data = new Uint8Array(nodeRandomBytes(length));
    assert.equal(hex(sha256(data)), createHash('sha256').update(Buffer.from(data)).digest('hex'), `length=${length}`);
  }
});

/* ------------------------------ HMAC-SHA256 ------------------------------- */

test('HMAC-SHA256 RFC 4231 已知向量（含超过块长的 key）', () => {
  const cases: Array<{ key: Uint8Array; data: Uint8Array; expected: string }> = [
    {
      key: new Uint8Array(20).fill(0x0b),
      data: utf8('Hi There'),
      expected: 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    },
    {
      key: utf8('Jefe'),
      data: utf8('what do ya want for nothing?'),
      expected: '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    },
    {
      key: new Uint8Array(20).fill(0xaa),
      data: new Uint8Array(50).fill(0xdd),
      expected: '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
    },
    {
      // key 131 字节 > 64 字节块长：先 H(key) 再当 key
      key: new Uint8Array(131).fill(0xaa),
      data: utf8('Test Using Larger Than Block-Size Key - Hash Key First'),
      expected: '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    },
  ];
  for (const { key, data, expected } of cases) {
    assert.equal(hex(hmacSha256(key, data)), expected);
  }
});

test('HMAC-SHA256 与 node:crypto 对拍（变长 key / 多段拼接语义）', () => {
  const parts = [utf8('miwear-auth'), Uint8Array.of(1)] as const;
  for (const keyLength of [0, 1, 16, 63, 64, 65, 131]) {
    const key = new Uint8Array(nodeRandomBytes(keyLength));
    const data = new Uint8Array(nodeRandomBytes(37));
    const expected = createHmac('sha256', Buffer.from(key)).update(Buffer.from(data)).digest('hex');
    assert.equal(hex(hmacSha256(key, data)), expected, `keyLength=${keyLength}`);
  }
  // 多段拼接必须等价于先 concat 再算
  const key = new Uint8Array(nodeRandomBytes(16));
  const joined = concatBytes(...parts);
  assert.equal(hex(hmacSha256(key, ...parts)), hex(hmacSha256(key, joined)));
});

/* --------------------------------- AES-128 -------------------------------- */

const AES128_NIST_KEY = fromHex('2b7e151628aed2a6abf7158809cf4f3c');

test('AES-128 分组：NIST SP 800-38A F.1.1 ECB 已知向量', () => {
  const vectors: Array<[string, string]> = [
    ['6bc1bee22e409f96e93d7e117393172a', '3ad77bb40d7a3660a89ecaf32466ef97'],
    ['ae2d8a571e03ac9c9eb76fac45af8e51', 'f5d3d58503b9699de785895a96fdbaaf'],
    ['30c81c46a35ce411e5fbc1191a0a52ef', '43b1cd7f598ece23881b00e3ed030688'],
    ['f69f2445df4f9b17ad2b417be66c3710', '7b0c785e27e8ad3f8223207104725dd4'],
  ];
  for (const [plain, cipher] of vectors) {
    assert.equal(hex(aes128EncryptBlock(AES128_NIST_KEY, fromHex(plain))), cipher);
  }
  // ECB 多块拼接与逐块结果一致
  const blocks = concatBytes(...vectors.map(([plain]) => fromHex(plain)));
  assert.equal(hex(aes128EcbEncrypt(AES128_NIST_KEY, blocks)), vectors.map(([, c]) => c).join(''));
});

test('AES-128 分组：密钥/分组长度错误直接抛错（不给"静默错结果"）', () => {
  assert.throws(() => aes128EncryptBlock(new Uint8Array(15), new Uint8Array(16)), /密钥/);
  assert.throws(() => aes128EncryptBlock(AES128_NIST_KEY, new Uint8Array(15)));
  assert.throws(() => aes128EcbEncrypt(AES128_NIST_KEY, new Uint8Array(15)));
});

test('AES-128-CTR：NIST SP 800-38A F.5.1 已知向量', () => {
  const counter = fromHex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');
  const plaintext = fromHex(
    '6bc1bee22e409f96e93d7e117393172a' +
      'ae2d8a571e03ac9c9eb76fac45af8e51' +
      '30c81c46a35ce411e5fbc1191a0a52ef' +
      'f69f2445df4f9b17ad2b417be66c3710',
  );
  const expected = fromHex(
    '874d6191b620e3261bef6864990db6ce' +
      '9806f66b7970fdff8617187bb9fffdff' +
      '5ae4df3edbd5d35e5b4f09020db03eab' +
      '1e031dda2fbe03d1792170a0f3009cee',
  );
  assert.equal(hex(aes128CtrCrypt(AES128_NIST_KEY, counter, plaintext)), hex(expected));
  // 对称：再解一次回到明文
  assert.equal(hex(aes128CtrCrypt(AES128_NIST_KEY, counter, expected)), hex(plaintext));
});

test('AES-128-CTR 与 node:crypto 对拍：长度 0..80、IV=key 模式、计数器自增跨块', () => {
  for (let length = 0; length <= 80; length++) {
    const key = new Uint8Array(nodeRandomBytes(16));
    const iv = new Uint8Array(nodeRandomBytes(16));
    const data = new Uint8Array(nodeRandomBytes(length));
    const nodeCipher = createCipheriv('aes-128-ctr', Buffer.from(key), Buffer.from(iv));
    const expected = Buffer.concat([nodeCipher.update(Buffer.from(data)), nodeCipher.final()]);
    assert.equal(hex(aes128CtrCrypt(key, iv, data)), expected.toString('hex'), `length=${length}`);
  }
  // IV=key（L2 默认模式），且 40 字节 > 2 块，覆盖计数器自增
  const key = fromHex('00112233445566778899aabbccddeeff');
  const data = new Uint8Array(nodeRandomBytes(40));
  const nodeCipher = createCipheriv('aes-128-ctr', Buffer.from(key), Buffer.from(key));
  const expected = Buffer.concat([nodeCipher.update(Buffer.from(data)), nodeCipher.final()]);
  assert.equal(hex(aes128CtrCrypt(key, key, data)), expected.toString('hex'));
});

test('AES-128-CTR 的 IV 长度校验', () => {
  assert.throws(() => aes128CtrCrypt(new Uint8Array(16), new Uint8Array(15), new Uint8Array(4)), /IV/);
});

/* --------------------------------- AES-CCM -------------------------------- */

function nodeCcmSeal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, tagLength: number): Buffer {
  const cipher = createCipheriv('aes-128-ccm', Buffer.from(key), Buffer.from(nonce), {
    authTagLength: tagLength,
    plaintextLength: plaintext.length,
  } as never) as ReturnType<typeof createCipheriv>;
  return Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final(), cipher.getAuthTag()]);
}

function nodeCcmOpen(key: Uint8Array, nonce: Uint8Array, sealed: Buffer, tagLength: number): Buffer {
  const ciphertext = sealed.subarray(0, sealed.length - tagLength);
  const decipher = createDecipheriv('aes-128-ccm', Buffer.from(key), Buffer.from(nonce), {
    authTagLength: tagLength,
    plaintextLength: ciphertext.length,
  } as never) as ReturnType<typeof createDecipheriv>;
  decipher.setAuthTag(sealed.subarray(sealed.length - tagLength));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

test('AES-CCM 与 node:crypto 对拍：标签 4 字节 / nonce 12B / 长度 0..40', () => {
  const tagLength = 4;
  for (let length = 0; length <= 40; length++) {
    const key = new Uint8Array(nodeRandomBytes(16));
    const nonce = new Uint8Array(nodeRandomBytes(12));
    const plaintext = new Uint8Array(nodeRandomBytes(length));
    const expected = nodeCcmSeal(key, nonce, plaintext, tagLength);
    const sealed = aes128CcmSeal(key, nonce, plaintext, tagLength);
    assert.equal(hex(sealed), expected.toString('hex'), `length=${length}`);
    assert.equal(sealed.length, plaintext.length + tagLength);
    assert.equal(hex(aes128CcmOpen(key, nonce, sealed, tagLength)), hex(plaintext));
    // node 产的密文也必须能被我们解开
    assert.equal(hex(aes128CcmOpen(key, nonce, new Uint8Array(expected), tagLength)), hex(plaintext));
  }
});

test('AES-CCM 与 node:crypto 对拍：其它标签长度 8/16、nonce 13B(L=2)', () => {
  for (const tagLength of [8, 16]) {
    const key = new Uint8Array(nodeRandomBytes(16));
    const nonce = new Uint8Array(nodeRandomBytes(12));
    const plaintext = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.equal(
      hex(aes128CcmSeal(key, nonce, plaintext, tagLength)),
      nodeCcmSeal(key, nonce, plaintext, tagLength).toString('hex'),
      `tagLength=${tagLength}`,
    );
  }
  // 13B nonce → L=2（CCM 的另一种合法配置）
  const key = new Uint8Array(nodeRandomBytes(16));
  const nonce = new Uint8Array(nodeRandomBytes(13));
  const plaintext = Uint8Array.from([9, 8, 7, 6, 5]);
  assert.equal(hex(aes128CcmSeal(key, nonce, plaintext, 8)), nodeCcmSeal(key, nonce, plaintext, 8).toString('hex'));
});

test('AES-CCM 否定路径：篡改密文/标签、错密钥、截断、非法参数', () => {
  const key = new Uint8Array(16).fill(7);
  const nonce = new Uint8Array(12).fill(3);
  const plaintext = Uint8Array.from([10, 20, 30, 40]);
  const sealed = aes128CcmSeal(key, nonce, plaintext, 4);

  const tamperedCiphertext = sealed.slice();
  tamperedCiphertext[0] = (tamperedCiphertext[0]! + 1) & 0xff;
  assert.throws(() => aes128CcmOpen(key, nonce, tamperedCiphertext, 4), /认证标签/);

  const tamperedTag = sealed.slice();
  tamperedTag[tamperedTag.length - 1] = (tamperedTag[tamperedTag.length - 1]! + 1) & 0xff;
  assert.throws(() => aes128CcmOpen(key, nonce, tamperedTag, 4), /认证标签/);

  const wrongKey = new Uint8Array(16).fill(8);
  assert.throws(() => aes128CcmOpen(wrongKey, nonce, sealed, 4), /认证标签/);

  const wrongNonce = new Uint8Array(12).fill(4);
  assert.throws(() => aes128CcmOpen(key, wrongNonce, sealed, 4), /认证标签/);

  assert.throws(() => aes128CcmOpen(key, nonce, sealed.slice(0, 3), 4), /长度不足/);
  assert.throws(() => aes128CcmSeal(key, new Uint8Array(6), plaintext, 4), /nonce/);
  assert.throws(() => aes128CcmSeal(key, nonce, plaintext, 5), /标签长度/);
  assert.throws(() => aes128CcmSeal(new Uint8Array(15), nonce, plaintext, 4), /密钥/);
});
