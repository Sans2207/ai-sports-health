/**
 * B-163 ECDH 一致性测试 —— 用 Gadgetbridge 原版 Java 实跑出的权威向量比对。
 *
 * ## 为什么必须有这个文件
 * B-163 是冷门曲线，位序/字节序/公式任何一处错一位都会导致全错，
 * 而手环端只会表现成"认证失败"（`payload[2] == 0x25`），排查极难。
 * 所以在写任何会话代码之前，先用上游实跑的向量把移植版钉死。
 *
 * ## 向量怎么来的
 * 把 Gadgetbridge 的 `ECDH_B163.java` 原文件拷出来，配一个 `Vector.java` 直接跑：
 *
 *   javac -encoding UTF-8 -d out ref/ECDH_B163.java ref/Vector.java
 *   java -cp out ref.Vector
 *
 * 固定私钥：
 *   PRIV_A = 01 02 03 ... 18（24 字节）
 *   PRIV_B = a0 a1 a2 ... b7（24 字节）
 * 输出（原样抄到下面）：
 *   PUB_A    = a1e4ad02c2a44ea24152962c140ea063c69b2e5c07000000cd5073a06d67b78a3bc5f519ab85fb9cf5855dc801000000
 *   PUB_B    = fa74d78ca6a5c08506b749985428c0c80f9bb66b02000000de8b395e43bb9c93325fd26078a75c3878213bd100000000
 *   SHARED   = 501eab07ad2853114466307498ccd7db082c023505000000fdd9015afdc6d0890e80a530285dbb69f8c7fe3007000000
 *   MATCH    = true（双方算出同一个共享密钥）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BASE_ORDER,
  BASE_X,
  BASE_Y,
  CURVE_B,
  bytesToBigInt,
  bytesToPoint,
  ecdhGeneratePublic,
  ecdhGenerateShared,
  ecMulG,
  gfInv,
  gfMul,
  pointToBytes,
} from '../src/huami-b163.ts';

const hex = (b: Uint8Array): string =>
  Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

const unhex = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const PRIV_A = unhex('0102030405060708090a0b0c0d0e0f101112131415161718');
const PRIV_B = unhex('a0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7');

const PUB_A = 'a1e4ad02c2a44ea24152962c140ea063c69b2e5c07000000cd5073a06d67b78a3bc5f519ab85fb9cf5855dc801000000';
const PUB_B = 'fa74d78ca6a5c08506b749985428c0c80f9bb66b02000000de8b395e43bb9c93325fd26078a75c3878213bd100000000';
const SHARED = '501eab07ad2853114466307498ccd7db082c023505000000fdd9015afdc6d0890e80a530285dbb69f8c7fe3007000000';

/* ------------------------------------------------------------------ */
/* 域运算                                                              */
/* ------------------------------------------------------------------ */

test('gfMul：乘法单位元与零元', () => {
  assert.equal(gfMul(1n, 0x1234n), 0x1234n);
  assert.equal(gfMul(0x1234n, 1n), 0x1234n);
  assert.equal(gfMul(0n, 0x1234n), 0n);
});

test('gfInv：a * a^-1 == 1', () => {
  for (const a of [1n, 2n, 3n, 0x1234567890abcdefn, BASE_X, BASE_Y]) {
    const inv = gfInv(a);
    assert.equal(gfMul(a, inv), 1n, `gfInv 失败于 ${a.toString(16)}`);
  }
});

/* ------------------------------------------------------------------ */
/* 曲线参数自洽性                                                       */
/* ------------------------------------------------------------------ */

test('基点 G 在曲线上：y² + xy == x³ + x² + b', () => {
  const { x, y } = { x: BASE_X, y: BASE_Y };
  const lhs = gfMul(y, y) ^ gfMul(x, y);
  const rhs = gfMul(gfMul(x, x), x) ^ gfMul(x, x) ^ CURVE_B;
  assert.equal(lhs, rhs, '基点不在曲线上 → 曲线常量拼错了');
});

test('base_order 位长是 163', () => {
  assert.equal(BASE_ORDER.toString(2).length, 163);
});

/* ------------------------------------------------------------------ */
/* 与上游 Java 逐字节比对（核心测试）                                    */
/* ------------------------------------------------------------------ */

test('ecdhGeneratePublic(PRIV_A) 与 Gadgetbridge 原版完全一致', () => {
  assert.equal(hex(ecdhGeneratePublic(PRIV_A)), PUB_A);
});

test('ecdhGeneratePublic(PRIV_B) 与 Gadgetbridge 原版完全一致', () => {
  assert.equal(hex(ecdhGeneratePublic(PRIV_B)), PUB_B);
});

test('双方算出的共享密钥一致，且与上游一致', () => {
  const sharedA = ecdhGenerateShared(PRIV_A, unhex(PUB_B));
  const sharedB = ecdhGenerateShared(PRIV_B, unhex(PUB_A));

  assert.ok(sharedA, 'A 侧共享密钥为空');
  assert.ok(sharedB, 'B 侧共享密钥为空');
  assert.equal(hex(sharedA), SHARED, 'A 侧与上游不一致');
  assert.equal(hex(sharedB), SHARED, 'B 侧与上游不一致');
  assert.equal(hex(sharedA), hex(sharedB), '双方算出的不一致');
});

/* ------------------------------------------------------------------ */
/* 字节序（真踩过的坑）                                                 */
/* ------------------------------------------------------------------ */

test('字节序是**小端**（上游 bytes_to_int 的语义）', () => {
  // 这是曾经写错的地方：按大端解析会让公钥尾部出现 07000000 这种模式
  assert.equal(bytesToBigInt(unhex('0100')), 1n);
  assert.equal(bytesToBigInt(unhex('0001')), 256n);
  // 公钥尾部 24 字节的最后一个字是 0x00000001（小端表示为 01 00 00 00）
  assert.ok(PUB_A.endsWith('01000000'), '上游输出的高位字特征');
});

test('pointToBytes / bytesToPoint 往返无损', () => {
  const p = { x: BASE_X, y: BASE_Y };
  const round = bytesToPoint(pointToBytes(p));
  assert.equal(round.x, p.x);
  assert.equal(round.y, p.y);
});

/* ------------------------------------------------------------------ */
/* 边界                                                                */
/* ------------------------------------------------------------------ */

test('非法公钥返回 null（不抛异常，由调用方决定报错方式）', () => {
  assert.equal(ecdhGenerateShared(PRIV_A, new Uint8Array(48)), null);
  assert.equal(ecdhGenerateShared(PRIV_A, new Uint8Array(47)), null);
});

test('私钥 0 被拒绝', () => {
  assert.throws(() => ecdhGeneratePublic(new Uint8Array(24)));
});

test('ecMulG(1) == G', () => {
  const g = ecMulG(1n);
  assert.equal(g.x, BASE_X);
  assert.equal(g.y, BASE_Y);
});
