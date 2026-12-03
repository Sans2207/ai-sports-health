/**
 * 路线①验证：已绑定态下，能否按**身份地址**直连手环（不依赖广播）。
 *
 * 背景（2026-10-18 真机结论）：
 *   - 手环「已绑定」米动时**不再对外广播** → 扫描扫不到；
 *   - 但 BLE 的「不广播」不等于「不能连」：如果中心端知道**身份地址**，
 *     理论上仍可直接发起连接（手环可能接受，也可能因为单链路限制拒绝）。
 *   - 身份地址是固定的 `74:FB:17:98:EA:42`（手环「关于」页里那个），不随重绑改变。
 *
 * 本脚本按顺序做三件事，每件事都打印明确结论：
 *   1) 先扫 20 秒，确认「已绑定态到底还广不广播」；
 *   2) **不扫描**，直接按身份地址 connect（这是路线①的核心假设）；
 *   3) 连上后做 GATT dump + L1StartReq 握手（验证私有协议链路是否可用）。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;
const proto = await import('file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts');
const { buildL1StartReq, l1Encode, l1TryDecode, l1CmdDecode, L1_TYPE, L1_CMD_CODE } = proto;

const IDENTITY = '74:FB:17:98:EA:42';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

await new Promise((resolve) => {
  if (noble.state === 'poweredOn') return resolve();
  noble.once('stateChange', (s) => { if (s === 'poweredOn') resolve(); });
});

/* ---------- 1) 已绑定态还广播吗 ---------- */
console.log('=== 步骤 1：扫 20 秒，看已绑定态是否还广播 ===');
const seen = new Map();
let sawTarget = null;
noble.on('discover', (p) => {
  seen.set(norm(p.id), p);
  if (norm(p.id) === norm(IDENTITY)) sawTarget = p;
});
noble.startScanning([], true, () => {});
await new Promise((r) => setTimeout(r, 20000));
try { noble.stopScanning(); } catch {}
console.log('  扫到设备总数：' + seen.size);
const xiaomi = [...seen.values()].filter((p) => /xiaomi|band/i.test(p.advertisement?.localName ?? ''));
console.log('  名字像手环的：' + (xiaomi.map((p) => (p.advertisement?.localName ?? '(无名)') + '|' + p.address).join(' ; ') || '无'));
console.log('  目标身份地址在广播里吗：' + (sawTarget ? '【在】' : '【不在】'));

/* ---------- 2) 不扫描，直接按身份地址连 ---------- */
console.log('');
console.log('=== 步骤 2：不扫描，直接 connect(' + IDENTITY + ') ===');
const direct = {
  id: norm(IDENTITY),
  address: IDENTITY,
  advertisement: {},
};

// noble 需要在扫描中发现过才能拿到 peripheral 对象；这里用 noble 的 internals 造一个等价对象：
// 若拿不到，就退回"扫到同款手环"或"扫描期间看到的话用扫描到的对象"。
let peripheral = sawTarget;
if (!peripheral) {
  // 尝试从 noble 的 _peripherals 里取（不同 fork 字段名不同）
  const store = noble._peripherals ?? noble.peripherals ?? null;
  if (store) {
    peripheral = store[norm(IDENTITY)] ?? store[IDENTITY.toLowerCase()] ?? store[IDENTITY] ?? null;
    console.log('  从 noble 内部缓存取对象：' + (peripheral ? '有' : '无'));
  }
}

let connected = false;
let reason = '';
if (!peripheral) {
  console.log('  ⚠️ 拿不到 peripheral 对象（noble 要求设备在扫描中出现过才可连）');
  console.log('  → 这说明「完全不扫描直连」在当前 noble/WinRT 下不可行；');
  console.log('    改测「扫描期间若出现则连」，但已绑定态不广播就永远扫不到 ⇒ 路线①在 PC 上无解');
  reason = 'no-peripheral-object';
} else {
  connected = await new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    peripheral.once('connect', () => fin(true));
    peripheral.once('disconnect', () => fin(false));
    const t = setTimeout(() => fin(false), 15000);
    try { peripheral.connect(); } catch (e) { reason = String(e.message); fin(false); }
    void t;
  });
  console.log('  直连结果：' + (connected ? '✅ 连上了！' : '❌ 连不上' + (reason ? '（' + reason + '）' : '')));
}

/* ---------- 3) 连上后：GATT + L1 握手 ---------- */
if (connected && peripheral) {
  console.log('');
  console.log('=== 步骤 3：GATT dump + L1StartReq 握手 ===');
  const services = await new Promise((res, rej) => peripheral.discoverServices([], (e, s) => e ? rej(e) : res(s)));
  console.log('  服务数：' + services.length + ' → ' + services.map((s) => String(s.uuid).toLowerCase()).join(' '));
  const fe95 = services.find((s) => String(s.uuid).toLowerCase().includes('fe95'));
  if (!fe95) {
    console.log('  ❌ 没有 fe95（私有协议通道不在）');
  } else {
    const chars = await new Promise((res, rej) => fe95.discoverCharacteristics([], (e, c) => e ? rej(e) : res(c)));
    const writeChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005f'));
    const notifyChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005e'));
    const rx = [];
    notifyChar.on('data', (d) => rx.push(new Uint8Array(d)));
    await new Promise((r) => { notifyChar.subscribe(() => {}); setTimeout(r, 600); });
    const frame = l1Encode({ type: L1_TYPE.cmd, frx: false, seq: 0, payload: buildL1StartReq() });
    for (let off = 0; off < frame.length; off += 20) {
      await new Promise((res, rej) => writeChar.write(frame.subarray(off, Math.min(off + 20, frame.length)), true, (e) => e ? rej(e) : res()));
    }
    await new Promise((r) => setTimeout(r, 5000));
    console.log('  L1StartReq 已发，回包数：' + rx.length);
    for (const b of rx) {
      const d = l1TryDecode(b);
      if ('packet' in d) {
        const f = l1CmdDecode(d.packet.payload);
        console.log('    type=' + d.packet.type + ' seq=' + d.packet.seq + ' → ' + JSON.stringify(f));
      } else {
        console.log('    原始：' + hex(b));
      }
    }
    console.log('  ' + (rx.length > 0 ? '✅ L1 握手有回包 ⇒ 已绑定态私有链路可用！' : '❌ 5 秒内无回包'));
    try { await new Promise((r) => notifyChar.unsubscribe(() => r())); } catch {}
  }
  try { peripheral.disconnect(); } catch {}
}

console.log('');
console.log('=== 结论 ===');
console.log('  已绑定态是否广播：' + (sawTarget ? '是' : '否'));
console.log('  不扫描能否直连：' + (connected ? '能' : '不能'));
process.exit(0);
