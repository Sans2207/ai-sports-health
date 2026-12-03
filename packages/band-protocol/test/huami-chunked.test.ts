/**
 * Huami 2021 chunked 传输层测试
 *
 * ## 为什么这一层必须严格验证
 * 手环 7 **不接受裸包**：所有应用层数据（包括认证请求）都要封进 `0x03` 开头的
 * chunked 帧，而且要带 CRC32、按 writeHandle 变形的 AES 密钥、正确分片。
 * 任何一处不对，手环表现为"完全没反应"，没有任何错误码可看 —— 极难排查。
 *
 * ## 权威来源
 * 期望值来自 Gadgetbridge 原版 Java：
 *   - CRC32 用 `java.util.zip.CRC32` 实跑（见下方注释里的向量）
 *   - 帧结构逐字节对照 `Huami2021ChunkedEncoder.encode()`
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { aes128EcbDecrypt, aes128EcbEncrypt } from '../src/aes.ts';
import { crc32 } from '../src/crc32-huami.ts';
import {
  buildChunkedAck,
  calcMaxWriteChunk,
  CHUNK_FLAG,
  CHUNK_MAGIC,
  ChunkedDecoder,
  DEFAULT_MTU,
  encodeChunked,
} from '../src/huami-chunked.ts';

const hex = (b: Uint8Array): string =>
  Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

const unhex = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/* ------------------------------------------------------------------ */
/* CRC32（用 Java java.util.zip.CRC32 实跑出的向量）                    */
/* ------------------------------------------------------------------ */

test('crc32：与 Java java.util.zip.CRC32 完全一致', () => {
  // 下面这些期望值来自 Java：
  //   CRC32().update(new byte[0])            → 00000000
  //   CRC32().update("abc")                  → 352441c2
  //   CRC32().update("Hello, world!")        → ebe6c6e6
  //   CRC32().update(seq64 = 0,1,2,...,63)   → 100ece8c
  assert.equal(crc32(new Uint8Array(0)).toString(16).padStart(8, '0'), '00000000');
  assert.equal(crc32(new Uint8Array([0x61, 0x62, 0x63])).toString(16).padStart(8, '0'), '352441c2');
  assert.equal(
    crc32(new TextEncoder().encode('Hello, world!')).toString(16).padStart(8, '0'),
    'ebe6c6e6',
  );

  const seq64 = new Uint8Array(64);
  for (let i = 0; i < 64; i++) seq64[i] = i;
  assert.equal(crc32(seq64).toString(16).padStart(8, '0'), '100ece8c');
});

test('crc32：手环认证包形状的载荷（Java 得到 00f3579a）', () => {
  const p = new Uint8Array(52);
  p[0] = 0x04;
  p[1] = 0x02;
  p[2] = 0x00;
  p[3] = 0x02;
  for (let i = 4; i < 52; i++) p[i] = (i * 7) & 0xff;
  assert.equal(crc32(p).toString(16).padStart(8, '0'), '00f3579a');
});

/* ------------------------------------------------------------------ */
/* 帧结构                                                             */
/* ------------------------------------------------------------------ */

test('calcMaxWriteChunk：MTU 23 → 20；MTU 247 → 244', () => {
  assert.equal(calcMaxWriteChunk(23), 20);
  assert.equal(calcMaxWriteChunk(247), 244);
  // 极小 MTU 也被夹到 20，避免算出 0 长度块导致死循环
  assert.equal(calcMaxWriteChunk(5), 20);
});

test('明文单帧：首字节 03，flags 含 FIRST|LAST|NEEDS_ACK', () => {
  const data = new Uint8Array([0xaa, 0xbb, 0xcc]);
  const frames = encodeChunked(data, 0x0082, 1, { encrypt: false });

  assert.equal(frames.length, 1, '3 字节数据应装进一帧');
  const f = frames[0]!;

  assert.equal(f[0], CHUNK_MAGIC, '首字节必须是 0x03');
  assert.equal(f[1]! & CHUNK_FLAG.FIRST, CHUNK_FLAG.FIRST);
  assert.equal(f[1]! & CHUNK_FLAG.LAST, CHUNK_FLAG.LAST);
  assert.equal(f[1]! & CHUNK_FLAG.NEEDS_ACK, CHUNK_FLAG.NEEDS_ACK);
  assert.equal(f[1]! & CHUNK_FLAG.ENCRYPTED, 0, '明文不该有加密位');

  // 首帧布局：03 flags 00(ext) handle count | len(4) type(2) data
  assert.equal(f[2], 0x00, 'extended 保留字节');
  assert.equal(f[3], 1, 'handle');
  assert.equal(f[4], 0, 'chunk count');
  // 长度 3（小端）
  assert.equal(f[5], 3);
  assert.equal(f[6], 0);
  assert.equal(f[7], 0);
  assert.equal(f[8], 0);
  // 端点类型 0x0082（小端）
  assert.equal(f[9], 0x82);
  assert.equal(f[10], 0x00);
  // 数据
  assert.deepEqual(Array.from(f.subarray(11)), [0xaa, 0xbb, 0xcc]);
});

test('明文多帧：首块带长度/类型，后续块头更短', () => {
  // MTU 23 → 首块最多 20-11=9 字节，后续块 20-5=15 字节
  const data = new Uint8Array(30).fill(0x11);
  const frames = encodeChunked(data, 0x004b, 5, { encrypt: false });

  assert.ok(frames.length >= 3, `30 字节在 MTU23 下应分多帧，实际 ${frames.length}`);

  // 首帧：FIRST 置位，LAST 不置位
  assert.equal(frames[0]![1]! & CHUNK_FLAG.FIRST, CHUNK_FLAG.FIRST);
  assert.equal(frames[0]![1]! & CHUNK_FLAG.LAST, 0);

  // 末帧：LAST + NEEDS_ACK
  const last = frames[frames.length - 1]!;
  assert.equal(last[1]! & CHUNK_FLAG.LAST, CHUNK_FLAG.LAST);
  assert.equal(last[1]! & CHUNK_FLAG.NEEDS_ACK, CHUNK_FLAG.NEEDS_ACK);

  // chunk 序号递增
  assert.equal(frames[0]![4], 0);
  assert.equal(frames[1]![4], 1);

  // 拼回去应等于原始数据（跳过各帧头）
  const parts: number[] = [];
  frames.forEach((f, idx) => {
    const headerLen = idx === 0 ? 11 : 5;
    parts.push(...Array.from(f.subarray(headerLen)));
  });
  assert.deepEqual(parts.slice(0, data.length), Array.from(data));
});

/* ------------------------------------------------------------------ */
/* 加密帧                                                             */
/* ------------------------------------------------------------------ */

test('加密帧：flags 有 ENCRYPTED 位，载荷是 AES 密文不是明文', () => {
  const sessionKey = unhex('000102030405060708090a0b0c0d0e0f');
  const data = new Uint8Array([0x01, 0x02, 0x03, 0x04]);

  // 用大 MTU，让密文能装进一帧 —— 否则首帧只有 9 字节空间，密文会被切成多帧，
  // 「单帧载荷长度是 16 的倍数」这个断言就不成立（切块发生在加密之后）。
  const frames = encodeChunked(data, 0x0082, 3, {
    encrypt: true,
    sessionKey,
    seqNr: 42,
    mtu: 247,
  });

  assert.equal(frames.length, 1, '大 MTU 下应装进一帧');
  const f = frames[0]!;
  assert.equal(f[1]! & CHUNK_FLAG.ENCRYPTED, CHUNK_FLAG.ENCRYPTED);
  assert.equal(f[2], 0x00);
  assert.equal(f[3], 3, 'handle');
  // 原始长度仍是 4（未加密长度），不是密文长度 16
  assert.equal(f[5], 4);

  // 载荷部分不该包含明文 01 02 03 04
  const payload = f.subarray(11);
  assert.equal(payload.length % 16, 0, '密文长度必须是 16 的倍数');
  assert.notDeepEqual(Array.from(payload.subarray(0, 4)), [0x01, 0x02, 0x03, 0x04]);
});

test('加密帧的密钥随 writeHandle 变化（这是最容易写错的地方）', () => {
  const sessionKey = unhex('000102030405060708090a0b0c0d0e0f');
  const data = new Uint8Array(4).fill(0x99);

  const f1 = encodeChunked(data, 0x0082, 1, { encrypt: true, sessionKey, seqNr: 0, mtu: 247 })[0]!;
  const f2 = encodeChunked(data, 0x0082, 2, { encrypt: true, sessionKey, seqNr: 0, mtu: 247 })[0]!;

  // 同样的明文/密钥/序号，只有 handle 不同 → 密文必须不同
  assert.notEqual(hex(f1.subarray(11)), hex(f2.subarray(11)));

  // 且用「sessionKey ^ handle」能各自解回来
  const mk = (h: number) => {
    const k = new Uint8Array(16);
    for (let i = 0; i < 16; i++) k[i] = sessionKey[i]! ^ h;
    return k;
  };
  const p1 = aes128EcbDecrypt(mk(1), f1.subarray(11));
  const p2 = aes128EcbDecrypt(mk(2), f2.subarray(11));

  assert.deepEqual(Array.from(p1.subarray(0, 4)), [0x99, 0x99, 0x99, 0x99]);
  assert.deepEqual(Array.from(p2.subarray(0, 4)), [0x99, 0x99, 0x99, 0x99]);
});

test('加密帧载荷含 seqNr 与 CRC32（按 Gadgetbridge 布局）', () => {
  const sessionKey = unhex('000102030405060708090a0b0c0d0e0f');
  const data = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
  const seqNr = 0x12345678;

  const frames = encodeChunked(data, 0x0082, 7, {
    encrypt: true,
    sessionKey,
    seqNr,
    mtu: 247,
  });
  const f = frames[0]!;

  const mk = new Uint8Array(16);
  for (let i = 0; i < 16; i++) mk[i] = sessionKey[i]! ^ 7;

  const plain = aes128EcbDecrypt(mk, f.subarray(11));

  // 前 4 字节是数据
  assert.deepEqual(Array.from(plain.subarray(0, 4)), [0xde, 0xad, 0xbe, 0xef]);
  // 接着 4 字节是 seqNr（小端）
  assert.deepEqual(Array.from(plain.subarray(4, 8)), [0x78, 0x56, 0x34, 0x12]);
  // 再 4 字节是 crc32(data || seqNr)（小端）
  const expectCrc = crc32(plain.subarray(0, 8));
  const gotCrc =
    (plain[8]! | (plain[9]! << 8) | (plain[10]! << 16) | (plain[11]! << 24)) >>> 0;
  assert.equal(gotCrc, expectCrc);
});

/* ------------------------------------------------------------------ */
/* 解码器                                                             */
/* ------------------------------------------------------------------ */

test('解码明文单帧：还原 type 与 payload', () => {
  const data = new Uint8Array([0x10, 0x04, 0x01, 0xaa, 0xbb]);
  const frames = encodeChunked(data, 0x0082, 1, { encrypt: false });

  const dec = new ChunkedDecoder(true);
  let msg = null;
  for (const f of frames) msg = dec.decode(f) ?? msg;

  assert.ok(msg, '应解出一条完整消息');
  assert.equal(msg!.type, 0x0082);
  assert.deepEqual(Array.from(msg!.payload), Array.from(data));
});

test('解码加密帧：还原 type 与 payload（含截断到原始长度）', () => {
  const sessionKey = unhex('00112233445566778899aabbccddeeff');
  // 5 字节数据 → 加密后补零到 16
  const data = new Uint8Array([0x10, 0x05, 0x01, 0x01, 0xfe]);
  const frames = encodeChunked(data, 0x004b, 4, {
    encrypt: true,
    sessionKey,
    seqNr: 100,
  });

  const dec = new ChunkedDecoder(true);
  let msg = null;
  for (const f of frames) msg = dec.decode(f, sessionKey) ?? msg;

  assert.ok(msg, '应解出消息');
  assert.equal(msg!.type, 0x004b);
  // 关键是长度被截断回 5，而不是 16（补的零不能带出来）
  assert.equal(msg!.payload.length, 5, `长度应截断到 5，实际 ${msg!.payload.length}`);
  assert.deepEqual(Array.from(msg!.payload), Array.from(data));
});

test('解码多帧加密消息：跨帧累积正确', () => {
  const sessionKey = unhex('000102030405060708090a0b0c0d0e0f');
  // 较大载荷，强制分多帧
  const data = new Uint8Array(60);
  for (let i = 0; i < 60; i++) data[i] = i;

  const frames = encodeChunked(data, 0x0082, 9, {
    encrypt: true,
    sessionKey,
    seqNr: 1,
  });
  assert.ok(frames.length > 1, '应分成多帧');

  const dec = new ChunkedDecoder(true);
  let msg = null;
  for (const f of frames) msg = dec.decode(f, sessionKey) ?? msg;

  assert.ok(msg);
  assert.equal(msg!.payload.length, 60);
  assert.deepEqual(Array.from(msg!.payload), Array.from(data));
});

test('解码器给出 ack 信息（末块带 NEEDS_ACK 时）', () => {
  const frames = encodeChunked(new Uint8Array([1, 2, 3]), 0x0082, 2, { encrypt: false });
  const dec = new ChunkedDecoder(true);
  const msg = dec.decode(frames[0]!);

  assert.ok(msg);
  assert.ok(msg!.ack, '末块要求 ack');
  assert.equal(msg!.ack!.handle, 2);
  assert.equal(msg!.ack!.count, 0);
});

test('解码器忽略非 chunked 帧（首字节不是 03）', () => {
  const dec = new ChunkedDecoder(true);
  assert.equal(dec.decode(new Uint8Array([0x04, 0x00, 0x01, 0x01, 0x00])), null);
});

test('解码器在 handle 变化时重置（防止串包）', () => {
  const dec = new ChunkedDecoder(true);
  const f1 = encodeChunked(new Uint8Array(30).fill(1), 0x0082, 1, { encrypt: false });
  const f2 = encodeChunked(new Uint8Array([9, 9]), 0x004b, 2, { encrypt: false });

  // 只喂 f1 的第一帧（不完整）
  dec.decode(f1[0]!);
  // 再喂 f2（不同 handle）应当能正常解出，不被前一条污染
  const msg = dec.decode(f2[0]!);
  assert.ok(msg, '换了 handle 应能重新开始');
  assert.equal(msg!.type, 0x004b);
});

/* ------------------------------------------------------------------ */
/* ack 帧                                                             */
/* ------------------------------------------------------------------ */

test('buildChunkedAck：格式是 04 00 handle 01 count', () => {
  const ack = buildChunkedAck(5, 2);
  assert.deepEqual(Array.from(ack), [0x04, 0x00, 0x05, 0x01, 0x02]);
});

test('DEFAULT_MTU 是 23（未协商时的保守值）', () => {
  assert.equal(DEFAULT_MTU, 23);
});

/* ------------------------------------------------------------------ */
/* 往返性质                                                            */
/* ------------------------------------------------------------------ */

test('往返：各种长度在 MTU 23 下都能无损编解码', () => {
  const sessionKey = unhex('ffeeddccbbaa99887766554433221100');
  for (const len of [0, 1, 5, 15, 16, 17, 31, 32, 52, 100, 255]) {
    const data = new Uint8Array(len);
    for (let i = 0; i < len; i++) data[i] = (i * 31) & 0xff;

    for (const encrypt of [false, true]) {
      const frames = encodeChunked(data, 0x0082, len % 255, {
        encrypt,
        sessionKey,
        seqNr: len,
      });
      const dec = new ChunkedDecoder(true);
      let msg = null;
      for (const f of frames) msg = dec.decode(f, sessionKey) ?? msg;

      assert.ok(msg, `len=${len} encrypt=${encrypt} 应解出消息`);
      assert.equal(msg!.payload.length, len, `len=${len} encrypt=${encrypt} 长度不符`);
      assert.deepEqual(
        Array.from(msg!.payload),
        Array.from(data),
        `len=${len} encrypt=${encrypt} 内容不符`,
      );
    }
  }
});
