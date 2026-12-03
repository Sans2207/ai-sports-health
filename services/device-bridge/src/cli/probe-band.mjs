/**
 * PC 端真机探针：验证「手环 11 的 BLE 私有通道 + L1 链路启动握手」。
 *
 * 为什么单独留这个脚本（2026-10-18 真机联调产物）：
 * - 手机 App 里出问题时，**必须能有一个不依赖 App/WebView 的最小复现路径**，
 *   否则永远分不清"是 App 的 bug"还是"手环/协议的问题"。
 * - 这个脚本只依赖 `@stoprocent/noble`（Windows 走 WinRT，实测可用），
 *   复刻的是 `packages/band-protocol/src/{l1,l1cmd}.ts` 的**帧格式**（不是复制协议逻辑），
 *   用来在真机上确认：GATT 家族 → 写/通知特征 → L1StartReq → 设备是否回 L1StartRsp。
 *
 * 2026-10-18 实测结果（手环 11 / M2616B1，未绑定态）：
 *   fe95：0050[read] 005e[writeWithoutResponse,notify] 005f[writeWithoutResponse,notify]
 *   写入 L1StartReq（30B）→ 6 秒内收到 L1StartRsp：cmd=2 version=3.2.15 mps=32768 tx_win=3 send_timeout=6000
 *   ⇒ **握手通**，可以继续做认证（认证需要有效 authkey，未绑定态会失败）。
 *
 * 用法（在 services/device-bridge 目录下）：
 *   node src/cli/probe-band.mjs                 # 自动按名字/身份地址找手环
 *   node src/cli/probe-band.mjs 74:FB:17:98:EA:42   # 指定地址
 *
 * 前置（代码解决不了的）：
 *   - 手环**已绑定**小米运动健康时不对外广播 → 先在小米运动健康里解绑，或在手环开 Share HR；
 *   - 手机上的小米运动健康要先**强制停止**（它会抢链路），手环要亮屏、在身边。
 */
import { createRequire } from 'node:module';

const IDENTITY_DEFAULT = '74:FB:17:98:EA:42';
const argAddress = process.argv[2] ?? null;

const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

/* ---------- L1 帧（与 packages/band-protocol/src/l1.ts 同格式） ---------- */
function crc16Arc(data) {
  let c = 0;
  for (const b of data) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c & 1) !== 0 ? (c >>> 1) ^ 0xa001 : c >>> 1;
  }
  return c & 0xffff;
}
function l1Encode(type, seq, payload) {
  const out = new Uint8Array(8 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0xa5a5, true);
  out[2] = type & 0x0f;
  out[3] = seq & 0xff;
  dv.setUint16(4, payload.length, true);
  dv.setUint16(6, crc16Arc(payload), true);
  out.set(payload, 8);
  return out;
}
function u16(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v & 0xffff, true);
  return b;
}
function buildL1StartReq() {
  const parts = [1]; // cmd = L1StartReq
  const push = (t, v) => parts.push(t, v.length & 0xff, (v.length >> 8) & 0xff, ...v);
  push(1, Uint8Array.from([1, 0, 0])); // version 1.0.0
  push(2, u16(64512)); // mps
  push(3, u16(32)); // tx_win
  push(4, u16(10000)); // send_timeout
  return Uint8Array.from(parts);
}

/** 解 L1 帧头（只用于打印，不做完整会话） */
function describeFrame(bytes) {
  if (bytes.length < 8) return '（不足 8 字节）';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(0, true) !== 0xa5a5) return `magic 不对（${hex(bytes.subarray(0, 2))}）`;
  const type = bytes[2] & 0x0f;
  const frx = (bytes[2] & 0x10) !== 0;
  const seq = bytes[3];
  const len = dv.getUint16(4, true);
  const names = ['Nak', 'Ack', 'Cmd', 'Data'];
  return `type=${names[type] ?? type}${frx ? '(frx)' : ''} seq=${seq} len=${len} payload=${hex(bytes.subarray(8, 8 + Math.min(len, 32)))}`;
}

/* ---------- 找设备 ---------- */
const req = createRequire(new URL('../../package.json', import.meta.url));
let noble;
try {
  const mod = await import(req.resolve('@stoprocent/noble'));
  noble = mod.default ?? mod;
} catch (e) {
  console.error(`✖ BLE 依赖不可用：${e.message}\n  先装：corepack pnpm --filter @ash/device-bridge add @stoprocent/noble`);
  process.exit(1);
}

const seen = new Map();
noble.on('discover', (p) => seen.set(norm(p.id), p));
await new Promise((resolve) => {
  if (noble.state === 'poweredOn') return resolve();
  noble.once('stateChange', (s) => {
    if (s === 'poweredOn') resolve();
  });
});

console.log(`扫描中（15s，找 ${argAddress ?? IDENTITY_DEFAULT} / 名字含 Band 11）…`);
noble.startScanning([], true, () => {});
let target = null;
for (let i = 0; i < 15 && !target; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  if (argAddress) {
    target = seen.get(norm(argAddress)) ?? null;
  } else {
    target =
      seen.get(norm(IDENTITY_DEFAULT)) ??
      [...seen.values()].find((p) => /band\s*11/i.test(p.advertisement?.localName ?? '')) ??
      null;
  }
}
try {
  noble.stopScanning();
} catch {}
if (!target) {
  console.log('✖ 没扫到手环。先确认：手环已绑定小米运动健康时不广播（解绑或开 Share HR）、亮屏、在身边');
  process.exit(0);
}
console.log(`✔ 找到：${target.advertisement?.localName ?? '(无名)'} | ${target.address} | rssi=${target.rssi}`);

/* ---------- 连接 + GATT ---------- */
const connected = await new Promise((resolve) => {
  let done = false;
  const finish = (v) => {
    if (!done) {
      done = true;
      resolve(v);
    }
  };
  target.once('connect', () => finish(true));
  target.once('disconnect', () => finish(false));
  setTimeout(() => finish(false), 12_000);
  try {
    target.connect();
  } catch {
    finish(false);
  }
});
if (!connected) {
  console.log('✖ 连接失败（手环可能被小米运动健康/系统蓝牙占着）');
  process.exit(0);
}
console.log('✔ BLE 已连接');

const services = await new Promise((resolve, reject) =>
  target.discoverServices([], (e, s) => (e ? reject(e) : resolve(s))),
);
const fe95 = services.find((s) => String(s.uuid).toLowerCase().includes('fe95'));
if (!fe95) {
  console.log(`✖ 没有 fe95 服务；实际服务：${services.map((s) => String(s.uuid)).join(', ')}`);
  try {
    target.disconnect();
  } catch {}
  process.exit(0);
}
const chars = await new Promise((resolve, reject) =>
  fe95.discoverCharacteristics([], (e, c) => (e ? reject(e) : resolve(c))),
);
console.log(`fe95 特征：${chars.map((c) => `${String(c.uuid)}[${(c.properties ?? []).join(',')}]`).join(' ')}`);

const writeChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005f'));
const notifyChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005e'));
if (!writeChar || !notifyChar) {
  console.log('✖ 缺少 005f（写）或 005e（通知）特征');
  try {
    target.disconnect();
  } catch {}
  process.exit(0);
}

/* ---------- 订阅 + 发 L1StartReq ---------- */
const rx = [];
await new Promise((resolve) => {
  notifyChar.subscribe((err) => {
    if (err) console.log(`订阅失败：${err.message}`);
  });
  notifyChar.on('data', (d) => {
    const b = new Uint8Array(d);
    rx.push(b);
    console.log(`⬅ RX ${b.length}B: ${hex(b.subarray(0, 48))}${b.length > 48 ? '…' : ''}\n   → ${describeFrame(b)}`);
  });
  setTimeout(resolve, 800);
});

const payload = buildL1StartReq();
const frame = l1Encode(2, 0, payload);
console.log(`➡ L1StartReq payload ${payload.length}B: ${hex(payload)}`);
console.log(`➡ L1 帧 ${frame.length}B: ${hex(frame)}`);
const CHUNK = 20;
for (let off = 0; off < frame.length; off += CHUNK) {
  const slice = frame.subarray(off, Math.min(off + CHUNK, frame.length));
  await new Promise((resolve, reject) => writeChar.write(slice, true, (e) => (e ? reject(e) : resolve())));
}
console.log('等待 L1StartRsp（最多 6s）…');
const t0 = Date.now();
while (Date.now() - t0 < 6000 && rx.length === 0) await new Promise((r) => setTimeout(r, 200));
console.log(rx.length === 0 ? '✖ 6 秒内没有任何通知回包' : `✔ 收到 ${rx.length} 帧 —— L1 链路握手有回包`);

try {
  await new Promise((r) => notifyChar.unsubscribe(() => r()));
} catch {}
try {
  target.disconnect();
} catch {}
process.exit(rx.length === 0 ? 1 : 0);
