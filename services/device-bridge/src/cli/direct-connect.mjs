/**
 * 验证终极问题：已绑定 + 米动强制停止 时，能否**不扫描**直接按身份地址连上手环 11？
 *
 * 这直接回答用户的核心疑问：
 *   "断开连接就没有 authkey，不解开又识别不到" —— 是否两者可以兼得？
 *
 * 关键 API：noble.connectAsync(uuid) —— 不需要先扫描（WinRT 走 FromBluetoothAddressAsync）。
 * 如果这条能成，就证明「不需要广播也能连」，整个死结解开。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;
const proto = await import('file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts');
const { buildL1StartReq, l1Encode, l1TryDecode, L1_TYPE } = proto;

const IDENTITY = '74fb1798ea42';
await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
console.log('适配器已就绪，开始直接连接（不扫描）…');
console.log('目标：' + IDENTITY);
console.log('');

let peripheral = null;
try {
  peripheral = await noble.connectAsync(IDENTITY);
  console.log('✅✅ 直连成功！id: ' + peripheral.id);
} catch (e) {
  console.log('❌ 直连失败：' + e.message);
  process.exit(0);
}

// 连上后必须给它一点时间稳定（刚 connect 完立刻 discoverServices 会报
// "Device is unreachable while discovering services" —— WinRT 上很常见）
console.log('连接已建立，等 1.5s 让链路稳定…');
await new Promise((r) => setTimeout(r, 1500));

let services = [];
for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    services = await peripheral.discoverServicesAsync([]);
    console.log('服务发现成功（第 ' + attempt + ' 次尝试），共 ' + services.length + ' 个服务');
    break;
  } catch (e) {
    console.log('服务发现第 ' + attempt + ' 次失败：' + e.message);
    if (attempt < 3) await new Promise((r) => setTimeout(r, 1500));
  }
}
if (services.length === 0) {
  console.log('❌ 服务发现始终失败');
  try { await peripheral.disconnectAsync(); } catch {}
  process.exit(0);
}
console.log('服务数: ' + services.length);
const fe95 = services.find((s) => String(s.uuid).toLowerCase().includes('fe95'));
if (!fe95) {
  console.log('❌ 没有 fe95');
  await peripheral.disconnectAsync();
  process.exit(0);
}
const chars = await fe95.discoverCharacteristicsAsync([]);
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
console.log('L1StartReq 回包数: ' + rx.length);
console.log(rx.length > 0 ? '✅✅✅ 已绑定态下完整链路可用！' : '⚠️ 连上但 L1 无回包');
try { await notifyChar.unsubscribeAsync(); } catch {}
try { await peripheral.disconnectAsync(); } catch {}
process.exit(0);