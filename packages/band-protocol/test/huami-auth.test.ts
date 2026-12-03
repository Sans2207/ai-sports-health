/**
 * 手环 7 认证测试
 *
 * ## 这些断言锁的是**真机踩出来的坑**
 * 1. 认证回复必须是**明文帧**（上游 `super(support, false)`）——
 *    我第一次用了加密帧，手环完全不理。
 * 2. 特征是 `00000016`/`00000017`，**不是 `00000009`**（真机扫描证明它不存在）。
 * 3. 端点号在 chunked 帧头里（认证 = `0x0082`），不是靠特征区分。
 *
 * 真机已验证通过：回 `10 05 01`。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHUNK_FLAG, ChunkedDecoder } from '../src/huami-chunked.ts';
import {
  AUTH,
  AUTH_ENDPOINT,
  authHandleConfirm,
  authHandlePubKey,
  authStart,
  HUAMI_UUID,
  HUAMI_UUID_SERVICE_MIBAND,
  parseAuthKey,
} from '../src/huami-auth.ts';

const AUTHKEY_HEX = '39b714ce837634d1bc7e214c8aa2cbae';

/* ------------------------------------------------------------------ */
/* UUID —— 防回退                                                      */
/* ------------------------------------------------------------------ */

test('UUID：用 00000016/00000017，不是 00000009', () => {
  assert.equal(HUAMI_UUID.chunkedWrite, '00000016-0000-3512-2118-0009af100700');
  assert.equal(HUAMI_UUID.chunkedRead, '00000017-0000-3512-2118-0009af100700');
  assert.equal(HUAMI_UUID_SERVICE_MIBAND, '0000fee0-0000-1000-8000-00805f9b34fb');

  // ★ 这条是防回退的核心：真机上没有 00000009，
  //   照着 Gadgetbridge 的 UUID_CHARACTERISTIC_AUTH 改回去必然跑不通，
  //   而且 Android 写不存在的特征时是**静默失败**，极难排查。
  for (const u of Object.values(HUAMI_UUID)) {
    assert.ok(!u.startsWith('00000009'), `不能出现 00000009：${u}`);
  }
});

test('AUTH_ENDPOINT 是 0x0082', () => {
  assert.equal(AUTH_ENDPOINT, 0x0082);
});

/* ------------------------------------------------------------------ */
/* authkey                                                             */
/* ------------------------------------------------------------------ */

test('parseAuthKey：接受 32 位十六进制与 0x 前缀', () => {
  const a = parseAuthKey(AUTHKEY_HEX);
  assert.equal(a.length, 16);
  assert.equal(a[0], 0x39);
  assert.equal(a[15], 0xae);

  const b = parseAuthKey('0x' + AUTHKEY_HEX);
  assert.deepEqual(Array.from(a), Array.from(b));

  const c = parseAuthKey(AUTHKEY_HEX.toUpperCase());
  assert.deepEqual(Array.from(a), Array.from(c), '大写也要接受');
});

test('parseAuthKey：长度不对要报错并带实际长度', () => {
  assert.throws(() => parseAuthKey('abcd'), /32 位.*4 位/);
  assert.throws(() => parseAuthKey(''), /32 位/);
});

test('parseAuthKey：16 字节 Uint8Array 直接可用，长度不对要报错', () => {
  const k = new Uint8Array(16).fill(7);
  assert.equal(parseAuthKey(k), k);
  assert.throws(() => parseAuthKey(new Uint8Array(8)), /16 字节.*8 字节/);
});

/* ------------------------------------------------------------------ */
/* 第一步：上报公钥                                                     */
/* ------------------------------------------------------------------ */

test('authStart：明文帧，端点 0x0082，载荷 04 02 00 02 + 48B 公钥', () => {
  const { state, frames } = authStart(23);

  assert.ok(frames.length >= 1);
  assert.equal(state.phase, 'pubkey-sent');
  assert.equal(state.publicKey.length, 48);
  assert.equal(state.privateKey.length, 24);

  const dec = new ChunkedDecoder(true);
  let msg = null;
  for (const f of frames) msg = dec.decode(f) ?? msg;

  assert.ok(msg);
  assert.equal(msg!.type, AUTH_ENDPOINT);

  const p = msg!.payload;
  assert.equal(p.length, 52, '载荷应为 4 + 48');
  assert.equal(p[0], 0x04, '命令 = PUB_KEY');
  assert.equal(p[1], 0x02);
  assert.equal(p[2], 0x00);
  assert.equal(p[3], 0x02);
  assert.deepEqual(Array.from(p.subarray(4)), Array.from(state.publicKey));
});

test('authStart：所有帧都是明文（无 ENCRYPTED 位）', () => {
  const { frames } = authStart(23);
  for (const f of frames) {
    assert.equal(
      f[1]! & CHUNK_FLAG.ENCRYPTED,
      0,
      `认证第一帧必须明文，flags=0x${f[1]!.toString(16)}`,
    );
  }
});

test('authStart：每次生成的密钥对不同（randRandomness 生效）', () => {
  const a = authStart(23);
  const b = authStart(23);
  assert.notDeepEqual(Array.from(a.state.publicKey), Array.from(b.state.publicKey));
  assert.notDeepEqual(Array.from(a.state.privateKey), Array.from(b.state.privateKey));
});

/* ------------------------------------------------------------------ */
/* 第二步：双重加密随机数 —— 真机最关键的坑                              */
/* ------------------------------------------------------------------ */

/** 造一个设备侧公钥响应（形状按真机抓到的 78 字节 chunked 帧里的 67 字节载荷） */
function makeDevicePubKeyResponse(
  remotePub: Uint8Array,
  remoteRandom: Uint8Array,
): Uint8Array {
  const p = new Uint8Array(3 + 16 + 48);
  p[0] = AUTH.RESPONSE;
  p[1] = AUTH.PUB_KEY;
  p[2] = AUTH.SUCCESS;
  p.set(remoteRandom, 3);
  p.set(remotePub, 19);
  return p;
}

test('authHandlePubKey：回复必须是**明文帧**（真机用加密帧时手环无响应）', () => {
  const { state } = authStart(23);

  // 用另一次 authStart 生成的密钥对冒充手环
  const dev = authStart(23);
  const payload = makeDevicePubKeyResponse(
    dev.state.publicKey,
    new Uint8Array(16).fill(0x11),
  );

  const authKey = parseAuthKey(AUTHKEY_HEX);
  const { frames } = authHandlePubKey(state, payload, authKey, 23);

  assert.ok(frames.length >= 1);

  // ★ 核心断言：不能有 ENCRYPTED 位
  //   真机实测：用加密帧时手环完全不回；改明文后立刻回 10 05 01
  for (const f of frames) {
    assert.equal(
      f[1]! & CHUNK_FLAG.ENCRYPTED,
      0,
      `认证第二帧不能加密。flags=0x${f[1]!.toString(16)}`,
    );
  }

  // 但仍能解出 33 字节载荷
  const dec = new ChunkedDecoder(true);
  let msg = null;
  for (const f of frames) msg = dec.decode(f) ?? msg;

  assert.ok(msg);
  assert.equal(msg!.type, AUTH_ENDPOINT);
  assert.equal(msg!.payload.length, 33, '1 + 16 + 16');
  assert.equal(msg!.payload[0], AUTH.SESSION_KEY, '命令 = 0x05');
});

test('authHandlePubKey：算出会话密钥与加密序号，且密钥非零', () => {
  const { state } = authStart(23);
  const dev = authStart(23);
  const payload = makeDevicePubKeyResponse(
    dev.state.publicKey,
    new Uint8Array(16).fill(0x22),
  );

  const authKey = parseAuthKey(AUTHKEY_HEX);
  authHandlePubKey(state, payload, authKey, 23);

  assert.equal(state.phase, 'await-confirm');
  assert.equal(state.sessionKey?.length, 16);
  assert.equal(typeof state.encryptionSequence, 'number');
  assert.ok(
    Array.from(state.sessionKey!).some((b) => b !== 0),
    '会话密钥不能全零（全零说明 ECDH 没算出来）',
  );
});

test('authHandlePubKey：设备拒绝公钥（status≠0x01）要抛错', () => {
  const { state } = authStart(23);
  const dev = authStart(23);
  const payload = makeDevicePubKeyResponse(dev.state.publicKey, new Uint8Array(16));
  payload[2] = 0x02;

  assert.throws(
    () => authHandlePubKey(state, payload, parseAuthKey(AUTHKEY_HEX), 23),
    /拒绝公钥/,
  );
});

test('authHandlePubKey：载荷太短要抛错（不能越界读）', () => {
  const { state } = authStart(23);
  const short = new Uint8Array([0x10, 0x04, 0x01]);
  assert.throws(
    () => authHandlePubKey(state, short, parseAuthKey(AUTHKEY_HEX), 23),
    /太短/,
  );
});

test('authHandlePubKey：首字节/命令字节不对要抛错', () => {
  const { state } = authStart(23);
  const dev = authStart(23);
  const authKey = parseAuthKey(AUTHKEY_HEX);

  const wrongPrefix = makeDevicePubKeyResponse(dev.state.publicKey, new Uint8Array(16));
  wrongPrefix[0] = 0x20;
  assert.throws(() => authHandlePubKey(state, wrongPrefix, authKey, 23), /不是 0x10/);

  const wrongCmd = makeDevicePubKeyResponse(dev.state.publicKey, new Uint8Array(16));
  wrongCmd[1] = 0x05;
  assert.throws(() => authHandlePubKey(state, wrongCmd, authKey, 23), /不是 0x04/);
});

test('authHandlePubKey：非法公钥（不在曲线上）要抛错', () => {
  const { state } = authStart(23);
  // 全 0xFF 的公钥几乎不可能在曲线上
  const badPub = new Uint8Array(48).fill(0xff);
  const payload = makeDevicePubKeyResponse(badPub, new Uint8Array(16));

  assert.throws(
    () => authHandlePubKey(state, payload, parseAuthKey(AUTHKEY_HEX), 23),
    /ECDH 失败|非法/,
  );
});

/* ------------------------------------------------------------------ */
/* 第三步：确认                                                         */
/* ------------------------------------------------------------------ */

test('authHandleConfirm：0x25 → authkey 错，错误信息要能指导操作', () => {
  const { state } = authStart(23);
  const ok = authHandleConfirm(state, new Uint8Array([0x10, 0x05, 0x25]));

  assert.equal(ok, false);
  assert.equal(state.phase, 'failed');
  assert.match(state.error ?? '', /authkey 不对/);
  // 错误信息要告诉用户怎么办，而不是只说"失败"
  assert.match(state.error ?? '', /小米运动健康|重置/);
});

test('authHandleConfirm：0x01 → 成功（真机实际收到的字节）', () => {
  const { state } = authStart(23);
  // 真机抓到的确认包就是 10 05 01
  const ok = authHandleConfirm(state, new Uint8Array([0x10, 0x05, 0x01]));

  assert.equal(ok, true);
  assert.equal(state.phase, 'authenticated');
  assert.equal(state.error, undefined);
});

test('authHandleConfirm：非确认包（命令不是 0x05）要拒绝', () => {
  const { state } = authStart(23);
  assert.equal(authHandleConfirm(state, new Uint8Array([0x10, 0x04, 0x01])), false);
  assert.equal(state.phase, 'failed');
});

test('authHandleConfirm：未知状态码要拒绝', () => {
  const { state } = authStart(23);
  assert.equal(authHandleConfirm(state, new Uint8Array([0x10, 0x05, 0x77])), false);
  assert.match(state.error ?? '', /0x77/);
});

test('authHandleConfirm：载荷太短要拒绝（不越界）', () => {
  const { state } = authStart(23);
  assert.equal(authHandleConfirm(state, new Uint8Array([0x10])), false);
  assert.match(state.error ?? '', /太短/);
});
