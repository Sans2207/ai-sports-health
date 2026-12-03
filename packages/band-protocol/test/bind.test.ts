/**
 * 本地绑定（Local Bind v2）单测。
 *
 * 为什么值得单测：绑定是路线 2 的关键（未绑定态自己拿到 authkey），而它整条链路
 * 都是纯密码学 + 状态机——**不需要手环也不需要蓝牙**就能验到底：
 * ECDH 是否对、HKDF 是否与 node:crypto 一致、签名方向是否反了、
 * 密钥切分是否错位、CCM 的 AAD 是否正确。这些错了在真机上只会表现为
 * 「认证失败」四个字，根本分不出是哪一步。
 */
import assert from 'node:assert/strict';
import { createHash, hkdfSync, createHmac } from 'node:crypto';
import test from 'node:test';

import { aes128CcmOpen, aes128CcmSeal } from '../src/aes.ts';
import {
  BIND_HKDF_INFO,
  BIND_OOB_MODE,
  BIND_RESULT_AAD,
  BIND_RESULT_NONCE,
  BIND_VERIFY_MODE,
  BINDING_DEFAULTS,
  BindingError,
  createDefaultUserId,
  deriveAppDeviceId,
  finishBinding,
  generateBindingKeyPair,
  handleBindInfoV2,
  handleLocalDeviceConfirm,
  handleLocalDeviceVerify,
  hkdfSha256Expand,
  hkdfSha256Extract,
  md5,
  splitBoundKeys,
  startBinding,
  type BindingDeviceInfo,
  type BindingExchange,
} from '../src/bind.ts';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/* ------------------------------------------------------------------ */
/* 1. MD5：钉 RFC 1321 的已知向量                                      */
/* ------------------------------------------------------------------ */

test('md5：RFC 1321 已知向量全部对上（BindStartV2 的 hash_user_id 靠它）', () => {
  const vectors: Array<[string, string]> = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', '57edf4a22be3c955ac49da2e2107b67a'],
  ];
  for (const [input, expected] of vectors) {
    assert.equal(hex(md5(utf8(input))), expected, 'MD5(' + JSON.stringify(input) + ')');
  }
});

test('md5：中文/多字节按 UTF-8 处理，与 node:crypto 一致', () => {
  const text = '小米手环 11 — Ash Health';
  assert.equal(hex(md5(utf8(text))), createHash('md5').update(text, 'utf8').digest('hex'));
});

/* ------------------------------------------------------------------ */
/* 2. HKDF：与 node:crypto.hkdfSync 逐字节对拍                          */
/* ------------------------------------------------------------------ */

test('hkdfSha256 expand：与 node:crypto.hkdfSync 逐字节一致（多个长度/输入）', () => {
  const cases: Array<{ ikm: Uint8Array; salt: Uint8Array; info: string; len: number }> = [
    { ikm: new Uint8Array(32).fill(0x11), salt: new Uint8Array(32).fill(0x22), info: BIND_HKDF_INFO, len: 64 },
    { ikm: new Uint8Array(32).fill(0xab), salt: new Uint8Array(32).fill(0xcd), info: 'miwear-auth', len: 40 },
    { ikm: Uint8Array.from({ length: 32 }, (_, i) => i), salt: Uint8Array.from({ length: 32 }, (_, i) => 255 - i), info: '', len: 32 },
  ];
  for (const c of cases) {
    const prk = hkdfSha256Extract(c.salt, c.ikm);
    const mine = hkdfSha256Expand(prk, utf8(c.info), c.len);
    const expected = new Uint8Array(hkdfSync('sha256', c.ikm, c.salt, utf8(c.info), c.len));
    assert.equal(hex(mine), hex(expected), 'info=' + JSON.stringify(c.info) + ' len=' + c.len);
  }
});

/* ------------------------------------------------------------------ */
/* 3. 密钥切分                                                          */
/* ------------------------------------------------------------------ */

test('splitBoundKeys：64B 按线上口径切成 dec/enc/nonce/authkey，不串位', () => {
  const okm = Uint8Array.from({ length: 64 }, (_, i) => i);
  const keys = splitBoundKeys(okm);
  assert.equal(hex(keys.decKey), '000102030405060708090a0b0c0d0e0f');
  assert.equal(hex(keys.encKey), '101112131415161718191a1b1c1d1e1f');
  assert.equal(hex(keys.decNonce), '20212223');
  assert.equal(hex(keys.encNonce), '24252627');
  // authkey = [40..56) → 28..37 的十六进制；这 32 位 hex 就是小米运动健康日志里的 token
  assert.equal(keys.authKey, '28292a2b2c2d2e2f3031323334353637');
  assert.equal(keys.authKey.length, 32);
  assert.equal(/^[0-9a-f]{32}$/.test(keys.authKey), true);
});

test('splitBoundKeys：长度不对直接报错（不给半份密钥）', () => {
  assert.throws(() => splitBoundKeys(new Uint8Array(63)), /64 字节/);
});
/* ------------------------------------------------------------------ */
/* 4. CCM 的 AAD 支持（BindResultV2 需要 AAD="bind-data"）              */
/* ------------------------------------------------------------------ */

test('aes128CcmSeal/Open：带 AAD 能自洽，且 AAD 不对就解不开（认证标签覆盖 AAD）', () => {
  const key = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const nonce = BIND_RESULT_NONCE;
  const plain = utf8('ResultInfo(user_id=ash-demo)');

  const sealed = aes128CcmSeal(key, nonce, plain, 4, BIND_RESULT_AAD);
  assert.equal(sealed.length, plain.length + 4);
  assert.equal(hex(aes128CcmOpen(key, nonce, sealed, 4, BIND_RESULT_AAD)), hex(plain));

  // AAD 不同 → 认证标签不匹配 → 必须抛错（不能安静返回明文）
  assert.throws(() => aes128CcmOpen(key, nonce, sealed, 4, utf8('bind-datX')), /认证标签校验失败/);
  // 不带 AAD 也解不开（说明 AAD 真的进了 MAC）
  assert.throws(() => aes128CcmOpen(key, nonce, sealed, 4), /认证标签校验失败/);
});

test('aes128CcmSeal：不带 AAD 的老调用形态行为不变（认证/上报链路不受影响）', () => {
  // 复用 kdf.test 里的 NIST 风格自洽：同一 key/nonce/明文，带空 AAD 与不传 AAD 必须等价
  const key = Uint8Array.from({ length: 16 }, (_, i) => 0xf0 - i);
  const nonce = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const plain = utf8('no-aad');
  const a = aes128CcmSeal(key, nonce, plain);
  const b = aes128CcmSeal(key, nonce, plain, 4, new Uint8Array(0));
  assert.equal(hex(a), hex(b));
});

/* ------------------------------------------------------------------ */
/* 5. 完整绑定流程（用模拟设备走一遍 5 步）                              */
/* ------------------------------------------------------------------ */

/** 模拟设备侧：按协议生成 DeviceVerify（用同一套 ECDH + HMAC 公式） */
async function simulateDevice(exchange: BindingExchange): Promise<{
  devicePublicKey: Uint8Array;
  deviceRandom: Uint8Array;
  deviceSign: Uint8Array;
  deviceSideShared: Uint8Array;
}> {
  const { hmacSha256 } = await import('../src/crypto.ts');
  const devicePair = await generateBindingKeyPair();
  const deviceRandom = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
  // 设备侧算出同一个 shared secret（用 app 的公钥）
  const deviceSideShared = await (async () => {
    const subtle = globalThis.crypto.subtle;
    const appKey = await subtle.importKey('raw', exchange.keyPair.publicKeyRaw as unknown as ArrayBuffer, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await subtle.deriveBits({ name: 'ECDH', public: appKey }, devicePair.privateKey, 256);
    return new Uint8Array(bits);
  })();
  const deviceSign = hmacSha256(deviceSideShared, deviceRandom);
  return { devicePublicKey: devicePair.publicKeyRaw, deviceRandom, deviceSign, deviceSideShared };
}

const deviceInfo: BindingDeviceInfo = {
  serialNumber: '81244/DYAM JQ6V902133',
  mac: '74:FB:17:98:EA:42',
  model: 'M2616B1',
  did: '81244/DYAMJQ6V902133',
  deviceRandom: Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i),
  verifyMode: BIND_VERIFY_MODE.appLocal,
  oobMode: BIND_OOB_MODE.noOob,
};

test('完整绑定：5 步走完，派生出的 authkey 是 32 位 hex，且设备侧能解出同一份 ResultInfo', async () => {
  // app_device_id 不是随便的字符串：必须是 MD5(phoneId + MAC大写 + userId)，
  // 与小米运动健康 LocalBindTool.generateAppDeviceIdWithPhoneId 同一套算法。
  const appDeviceId = deriveAppDeviceId('phone-0001', '74:FB:17:98:EA:42', 'ash-demo-user');
  const { exchange, bindStart } = await startBinding({ userId: 'ash-demo-user', appDeviceId });

  // 步 1：BindStartV2 的 hash_user_id 必须是 MD5(user_id)
  assert.equal(hex(bindStart.hashUserId), createHash('md5').update('ash-demo-user').digest('hex'));
  assert.equal(bindStart.deviceName, BINDING_DEFAULTS.deviceName);
  // 真机实测：发 false 设备直接回 verify_mode=1（PSK），必须发 true
  assert.equal(bindStart.checkDynamicCode, true);

  // 步 1：AppVerify 要带 appDeviceId + 65B 未压缩 P-256 公钥
  const appVerify = handleBindInfoV2(exchange, deviceInfo);
  assert.equal(appVerify.appDeviceId, appDeviceId);
  assert.equal(appVerify.appPublicKey.length, 65);
  assert.equal(appVerify.appPublicKey[0], 0x04);

  // 步 2：设备回 DeviceVerify → 校验签名 + 派生密钥 + 产出 AppConfirm
  const device = await simulateDevice(exchange);
  const appConfirm = await handleLocalDeviceVerify(exchange, {
    devicePublicKey: device.devicePublicKey,
    deviceRandom: device.deviceRandom,
    deviceSign: device.deviceSign,
  });
  assert.equal(appConfirm.appRandom.length, 16);
  assert.equal(appConfirm.appSign.length, 32);
  // App 签名必须是 HMAC(shared, app_random)，方向不能反
  const { hmacSha256 } = await import('../src/crypto.ts');
  assert.equal(hex(appConfirm.appSign), hex(hmacSha256(device.deviceSideShared, appConfirm.appRandom)));

  // 步 3：LocalDeviceConfirm → BindResultV2（加密的 ResultInfo）
  const result = handleLocalDeviceConfirm(exchange, { confirmResult: true }, (info) => utf8(info.userId + '|' + info.deviceName));
  assert.ok(result.encryptResultInfo.length > 4);

  // 设备侧用同一份密钥解开，必须看到我们的 userId（证明密钥切片 + AAD 都对）
  const devPrk = hkdfSha256Extract(concatTyped(exchange.appRandom, device.deviceRandom), device.deviceSideShared);
  const devKeys = splitBoundKeys(hkdfSha256Expand(devPrk, utf8(BIND_HKDF_INFO), 64));
  const decrypted = aes128CcmOpen(devKeys.encKey, BIND_RESULT_NONCE, result.encryptResultInfo, 4, BIND_RESULT_AAD);
  assert.equal(hex(decrypted), hex(utf8('ash-demo-user|' + BINDING_DEFAULTS.deviceName)));

  // 步 4：收尾 → authkey
  const bound = finishBinding(exchange);
  assert.match(bound.authKey, /^[0-9a-f]{32}$/);
  assert.equal(bound.authKey, devKeys.authKey, '双方派生的 authkey 必须一致');
  assert.equal(bound.device.mac, '74:FB:17:98:EA:42');
  assert.equal(exchange.step, 5);
});

function concatTyped(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
/* ------------------------------------------------------------------ */
/* 6. 失败路径：必须明确报错，不能'先继续看看'                          */
/* ------------------------------------------------------------------ */

test('设备签名不对 → 中断绑定，且不写入任何密钥', async () => {
  const { exchange } = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  handleBindInfoV2(exchange, deviceInfo);
  const device = await simulateDevice(exchange);
  const badSign = new Uint8Array(device.deviceSign);
  badSign[0] = badSign[0]! ^ 1;
  await assert.rejects(
    () => handleLocalDeviceVerify(exchange, { devicePublicKey: device.devicePublicKey, deviceRandom: device.deviceRandom, deviceSign: badSign }),
    (err: unknown) => err instanceof BindingError && /签名校验失败/.test((err as Error).message),
  );
  assert.equal(exchange.keys, null, '签名失败时绝不能留下派生的密钥');
});

test('手环要求服务器 PSK 绑定 → 明确拒绝（不做半吊子本地绑定）', async () => {
  const { exchange } = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  assert.throws(
    () => handleBindInfoV2(exchange, { ...deviceInfo, verifyMode: BIND_VERIFY_MODE.serverPsk }),
    (err: unknown) => err instanceof BindingError && /服务器 PSK/.test((err as Error).message),
  );
});

test('手环要求动态码/数字比对 → 明确拒绝并说清原因', async () => {
  const { exchange } = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  assert.throws(
    () => handleBindInfoV2(exchange, { ...deviceInfo, oobMode: BIND_OOB_MODE.dynamicCode }),
    (err: unknown) => err instanceof BindingError && /动态码/.test((err as Error).message),
  );
});

test('设备拒绝绑定（confirm_result=false）→ 明确报错', async () => {
  const { exchange } = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  handleBindInfoV2(exchange, deviceInfo);
  const device = await simulateDevice(exchange);
  await handleLocalDeviceVerify(exchange, {
    devicePublicKey: device.devicePublicKey,
    deviceRandom: device.deviceRandom,
    deviceSign: device.deviceSign,
  });
  assert.throws(
    () => handleLocalDeviceConfirm(exchange, { confirmResult: false }, () => utf8('x')),
    (err: unknown) => err instanceof BindingError && /拒绝/.test((err as Error).message),
  );
});

test('状态机顺序错（没收到 BindInfoV2 就来 DeviceVerify）→ 立即报错', async () => {
  const { exchange } = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  await assert.rejects(
    () => handleLocalDeviceVerify(exchange, {
      devicePublicKey: new Uint8Array(65),
      deviceRandom: new Uint8Array(16),
      deviceSign: new Uint8Array(32),
    }),
    (err: unknown) => err instanceof BindingError && /BindInfoV2/.test((err as Error).message),
  );
});

test('配置校验：userId / appDeviceId 不能为空或超长（设备侧要求 1..64 字节）', async () => {
  await assert.rejects(() => startBinding({ userId: '', appDeviceId: 'app1' }), /1\.\.64/);
  await assert.rejects(() => startBinding({ userId: 'u'.repeat(65), appDeviceId: 'app1' }), /1\.\.64/);
  await assert.rejects(() => startBinding({ userId: 'u1', appDeviceId: '' }), /1\.\.64/);
});

test('deriveAppDeviceId：必须是 MD5(phoneId + MAC大写 + userId)，与米动 LocalBindTool 同算法', () => {
  const mac = '74:fb:17:98:ea:42';
  const phoneId = 'phone-0001';
  const userId = 'ash-demo-user';
  const expected = createHash('md5').update(phoneId + mac.toUpperCase() + userId).digest('hex');
  assert.equal(deriveAppDeviceId(phoneId, mac, userId), expected);
  // MAC 大小写不影响结果（内部统一转大写）
  assert.equal(deriveAppDeviceId(phoneId, mac.toUpperCase(), userId), expected);
  // 它是 32 位 hex（满足设备侧 1..64 字节要求）
  assert.match(deriveAppDeviceId(phoneId, mac, userId), /^[0-9a-f]{32}$/);
});

test('createDefaultUserId：生成本机默认 userId，格式稳定可存盘', () => {
  const a = createDefaultUserId();
  const b = createDefaultUserId();
  assert.match(a, /^ash-[0-9a-f]{16}$/);
  assert.notEqual(a, b, '两次生成必须不同（随机）');
  assert.ok(a.length <= 64, '必须满足设备侧 1..64 字节的要求');
});

test('每轮绑定生成独立的临时密钥与 app_random（绝不复用）', async () => {
  const first = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  const second = await startBinding({ userId: 'u1', appDeviceId: 'app1' });
  assert.notEqual(hex(first.exchange.appRandom), hex(second.exchange.appRandom));
  assert.notEqual(hex(first.exchange.keyPair.publicKeyRaw), hex(second.exchange.keyPair.publicKeyRaw));
});
/* ------------------------------------------------------------------ */
/* 7. 绑定报文的 protobuf 编解码（线格式必须能被设备认）                */
/* ------------------------------------------------------------------ */

test('BindStartV2：WearPacket.type=1(account)/id=17，payload 在 account.bind_start_v2', async () => {
  const { buildBindStartV2, decodeWearPacket, protoRoot } = await import('../src/wear.ts');
  const hashUserId = createHash('md5').update('ash-demo').digest();
  const bytes = buildBindStartV2({ hashUserId: new Uint8Array(hashUserId), deviceName: 'Ash-Health-Phone' });
  const WearPacket = protoRoot.lookupType('WearPacket');
  const pkt = WearPacket.decode(bytes) as unknown as {
    type: number;
    id: number;
    account: { bind_start_v2: { check_dynamic_code: boolean; hash_user_id: Uint8Array; device_name: string } };
  };
  assert.equal(pkt.type, 1);
  assert.equal(pkt.id, 17);
  assert.equal(pkt.account.bind_start_v2.check_dynamic_code, false);
  assert.equal(hex(pkt.account.bind_start_v2.hash_user_id), hex(new Uint8Array(hashUserId)));
  assert.equal(pkt.account.bind_start_v2.device_name, 'Ash-Health-Phone');
  // 绑定的响应包本身不该被认成别的种类
  assert.equal(decodeWearPacket(bytes).kind, 'other');
});

test('BindInfoV2 解码：设备发来的四个字段都取得到（否则状态机拿不到 device_random）', async () => {
  const { decodeWearPacket, encodeWearPacket, protoRoot } = await import('../src/wear.ts');
  const Account = protoRoot.lookupType('Account');
  const accountBytes = new Uint8Array(
    Account.encode(
      Account.create({
        bind_info_v2: {
          verify_mode: 2,
          oob_mode: 0,
          serial_number: '81244/DYAM JQ6V902133',
          mac: '74:FB:17:98:EA:42',
          model: 'M2616B1',
          did: '81244/DYAMJQ6V902133',
          device_random: Uint8Array.from({ length: 16 }, (_, i) => i),
        },
      }),
    ).finish(),
  );
  // 设备侧是 proto 嵌套，这里用 WearPacket 包一层再解，模拟线上形态
  const wire = encodeWearPacket({ type: 1, id: 17, account: Account.decode(accountBytes) as unknown as Record<string, unknown> });
  const decoded = decodeWearPacket(wire);
  assert.equal(decoded.kind, 'bind-info-v2');
  if (decoded.kind !== 'bind-info-v2') return;
  assert.equal(decoded.verifyMode, 2);
  assert.equal(decoded.oobMode, 0);
  assert.equal(decoded.mac, '74:FB:17:98:EA:42');
  assert.equal(decoded.model, 'M2616B1');
  assert.equal(decoded.deviceRandom.length, 16);
});

test('AppVerify / AppConfirm / BindResultV2：编码后能被解码器认出来（别发出去设备不认）', async () => {
  const {
    buildBindAppVerify,
    buildBindAppConfirm,
    buildBindResultV2,
    encodeBindResultInfo,
    protoRoot,
  } = await import('../src/wear.ts');
  const WearPacket = protoRoot.lookupType('WearPacket');

  const pub = new Uint8Array(65);
  pub[0] = 0x04;
  const verifyBytes = buildBindAppVerify('ash-health-phone', pub);
  const v = WearPacket.decode(verifyBytes) as unknown as {
    id: number;
    account: { local_app_verify: { app_device_id: string; app_public_key: Uint8Array } };
  };
  assert.equal(v.id, 18);
  assert.equal(v.account.local_app_verify.app_device_id, 'ash-health-phone');
  assert.equal(v.account.local_app_verify.app_public_key.length, 65);

  const confirmBytes = buildBindAppConfirm(new Uint8Array(16).fill(7), new Uint8Array(32).fill(9));
  const c = WearPacket.decode(confirmBytes) as unknown as {
    id: number;
    account: { local_app_confirm: { app_random: Uint8Array; app_sign: Uint8Array } };
  };
  assert.equal(c.id, 19);
  assert.equal(c.account.local_app_confirm.app_random.length, 16);
  assert.equal(c.account.local_app_confirm.app_sign.length, 32);

  const resultBytes = buildBindResultV2(new Uint8Array(20).fill(3));
  const r = WearPacket.decode(resultBytes) as unknown as {
    id: number;
    account: { bind_result_v2: { encrypt_result_info: Uint8Array } };
  };
  assert.equal(r.id, 25);
  assert.equal(r.account.bind_result_v2.encrypt_result_info.length, 20);

  const info = encodeBindResultInfo('ash-demo', 'Ash-Health-Phone');
  const ResultInfo = protoRoot.lookupType('BindLocal.ResultInfo');
  const decodedInfo = ResultInfo.decode(info) as unknown as { user_id: string; companion_device: { device_name: string } };
  assert.equal(decodedInfo.user_id, 'ash-demo');
  assert.equal(decodedInfo.companion_device.device_name, 'Ash-Health-Phone');
});
/* ------------------------------------------------------------------ */
/* 8. account-error 的判定（曾经的隐形 bug，必须双向钉住）              */
/* ------------------------------------------------------------------ */

test('真正的 ErrorCode 回执必须认出来（含 error_code=0 的成功回执）', async () => {
  const { decodeWearPacket, encodeWearPacket } = await import('../src/wear.ts');
  // 设备回 ErrorCode(0) = 绑定/认证成功。proto2 里 0 是显式写出的，必须能识别
  const ok = encodeWearPacket({ type: 1, id: 25, account: { error_code: 0 } });
  assert.deepEqual(decodeWearPacket(ok), { kind: 'account-error', code: 0 });
  const bad = encodeWearPacket({ type: 1, id: 25, account: { error_code: 7 } });
  assert.deepEqual(decodeWearPacket(bad), { kind: 'account-error', code: 7 });
});

test('没有 error_code 字段的包不能被误判成 account-error（原实现的隐形 bug）', async () => {
  const { decodeWearPacket, encodeWearPacket } = await import('../src/wear.ts');
  // 只带 bind_start_v2 / auth_app_verify 这类包，account 里没有 error_code
  const bindStart = encodeWearPacket({ type: 1, id: 17, account: { bind_start_v2: { check_dynamic_code: false, hash_user_id: new Uint8Array(16), device_name: 'x' } } });
  assert.notEqual(decodeWearPacket(bindStart).kind, 'account-error');
  const appVerify = encodeWearPacket({ type: 1, id: 26, account: { auth_app_verify: { app_random: new Uint8Array(16) } } });
  assert.notEqual(decodeWearPacket(appVerify).kind, 'account-error');
});
