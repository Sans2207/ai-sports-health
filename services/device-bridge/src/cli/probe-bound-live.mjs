/**
 * 在「已绑定 + 米动已断开」状态下，验证完整链路：
 *   扫描 → 连接 → GATT → L1 握手 → 认证（用 authkey）
 *
 * 这是路线②的最终验证：如果认证能过，说明这个状态就是我们要的。
 * 用法：node probe-bound-live.mjs [authkey]
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;
const proto = await import('file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts');
const { buildL1StartReq, l1Encode, l1TryDecode, l1CmdDecode, L1_TYPE, L1_CMD_CODE, buildAuthVerify, authkeyToBytes, kdfMiwear, verifyDeviceSign, computeAppSign, aes128CcmEncrypt, buildCompanionDevice, buildAuthConfirm, randomBytes16, l2Encode, l2Decode, decodeWearPacket, L2_CHANNEL, L2_OPCODE } = proto;

const authKey = process.argv[2] ?? '';
const IDENTITY = '74fb1798ea42';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

const seen = new Map();
noble.on('discover', (p) => seen.set(norm(p.id), p));
await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
console.log('扫描手环（20s）…');
noble.startScanning([], true, () => {});
let target = null;
for (let i = 0; i < 20 && !target; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  target = seen.get(IDENTITY) ?? [...seen.values()].find((p) => /band\s*11/i.test(p.advertisement?.localName ?? '')) ?? null;
}
try { noble.stopScanning(); } catch {}
if (!target) { console.log('✖ 手环没在广播：先让米动断开（不是解绑）'); process.exit(0); }
console.log('✔ 扫到：' + (target.advertisement?.localName ?? '(无名)') + ' | ' + target.address + ' | ' + target.rssi + 'dBm');

const connected = await new Promise((resolve) => {
  let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
  target.once('connect', () => fin(true)); target.once('disconnect', () => fin(false));
  setTimeout(() => fin(false), 12000);
  try { target.connect(); } catch { fin(false); }
});
if (!connected) { console.log('✖ 连接失败'); process.exit(0); }
console.log('✔ BLE 已连接');

const services = await new Promise((res, rej) => target.discoverServices([], (e, s) => e ? rej(e) : res(s)));
const fe95 = services.find((s) => String(s.uuid).toLowerCase().includes('fe95'));
const chars = await new Promise((res, rej) => fe95.discoverCharacteristics([], (e, c) => e ? rej(e) : res(c)));
const writeChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005f'));
const notifyChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005e'));

const rx = [];
notifyChar.on('data', (d) => rx.push(new Uint8Array(d)));
await new Promise((r) => { notifyChar.subscribe(() => {}); setTimeout(r, 600); });

const sendRaw = async (frame) => {
  for (let off = 0; off < frame.length; off += 20) {
    await new Promise((res, rej) => writeChar.write(frame.subarray(off, Math.min(off + 20, frame.length)), true, (e) => e ? rej(e) : res()));
  }
};

// L1 握手
await sendRaw(l1Encode({ type: L1_TYPE.cmd, frx: false, seq: 0, payload: buildL1StartReq() }));
await new Promise((r) => setTimeout(r, 1500));
const rsp = rx.map((b) => l1TryDecode(b)).find((d) => 'packet' in d && d.packet.type === L1_TYPE.cmd);
console.log(rsp ? '✔ L1 握手成功' : '✖ L1 握手失败');
if (!rsp) { target.disconnect(); process.exit(0); }

if (!authKey) {
  console.log('');
  console.log('（没提供 authkey，只验证到 L1 握手。把手环的 authkey 作为参数传进来可验证认证）');
  try { target.disconnect(); } catch {}
  process.exit(0);
}

// 认证 Step1: auth verify
rx.length = 0;
let seq = 0;
const sendL2 = async (pbBytes, encrypted) => {
  const payload = encrypted ? pbBytes : pbBytes;
  const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload });
  await sendRaw(l1Encode({ type: L1_TYPE.data, frx: false, seq: seq++ & 0xff, payload: l2 }));
};
const phoneRandom = randomBytes16();
await sendL2(buildAuthVerify(phoneRandom), false);
console.log('➡ 已发 auth verify，等设备回 device verify…');
await new Promise((r) => setTimeout(r, 4000));

let devVerify = null;
for (const b of rx) {
  const d = l1TryDecode(b);
  if (!('packet' in d) || d.packet.type !== L1_TYPE.data) continue;
  const l2 = l2Decode(d.packet.payload);
  if (!l2 || l2.channel !== L2_CHANNEL.pb) continue;
  try {
    const dec = decodeWearPacket(l2.payload);
    console.log('  收到: ' + dec.kind);
    if (dec.kind === 'auth-device-verify') devVerify = dec;
    if (dec.kind === 'account-error') console.log('  错误码: ' + dec.code);
  } catch {}
}

if (!devVerify) { console.log('✖ 没收到 device verify（authkey 或链路问题）'); target.disconnect(); process.exit(0); }
const keys = kdfMiwear(authkeyToBytes(authKey), phoneRandom, devVerify.deviceRandom);
if (!verifyDeviceSign(keys, devVerify.deviceRandom, phoneRandom, devVerify.deviceSign)) {
  console.log('✖ 签名校验失败：authkey 不对');
  target.disconnect(); process.exit(0);
}
console.log('✔ 设备签名校验通过（authkey 有效！）');

// 认证 Step3: auth confirm
const appSign = computeAppSign(keys, phoneRandom, devVerify.deviceRandom);
const encCompanion = aes128CcmEncrypt(keys.encKey, keys.encNonce, buildCompanionDevice('Ash-Health-Phone'));
rx.length = 0;
await sendL2(buildAuthConfirm(appSign, encCompanion), false);
await new Promise((r) => setTimeout(r, 4000));
let confirmed = false;
for (const b of rx) {
  const d = l1TryDecode(b);
  if (!('packet' in d) || d.packet.type !== L1_TYPE.data) continue;
  const l2 = l2Decode(d.packet.payload);
  if (!l2) continue;
  try {
    const dec = decodeWearPacket(l2.payload);
    if (dec.kind === 'auth-device-confirm') { confirmed = dec.confirmResult; console.log('  设备确认: ' + dec.confirmResult); }
    if (dec.kind === 'account-error') console.log('  错误码: ' + dec.code);
  } catch {}
}
console.log(confirmed ? '✅✅✅ 认证成功！这个状态可用（已绑定 + 米动断开）' : '✖ 认证未通过');
try { await new Promise((r) => notifyChar.unsubscribe(() => r())); } catch {}
try { target.disconnect(); } catch {}
process.exit(confirmed ? 0 : 1);