/**
 * 对照实验：手环 7（能连） vs 手环 11（不能），同一次扫描里对比两者的广播差异。
 *
 * 要回答的问题：为什么 7 在绑定态还能被识别/连接，11 不行？
 * 观察点：
 *   1) 广告包里带没带 localName（名字）—— 7 有名字，11 出现时 name=null
 *   2) 广告包里带没带 serviceUuids / manufacturerData —— 这决定"能不能被扫到并认出来"
 *   3) 是否可连接（广告标志位里 connectable）
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;

const hex = (b) => Array.from(b ?? [], (x) => x.toString(16).padStart(2, '0')).join(' ');
const seen = new Map();
noble.on('discover', (p) => {
  const id = p.id;
  const prev = seen.get(id) ?? { id, address: p.address, names: new Set(), uuids: new Set(), rssi: null, connectable: null, mfg: null };
  const n = p.advertisement?.localName;
  if (n) prev.names.add(n);
  for (const u of p.advertisement?.serviceUuids ?? []) prev.uuids.add(String(u));
  if (typeof p.rssi === 'number') prev.rssi = p.rssi;
  if (p.advertisement?.connectable != null) prev.connectable = p.advertisement.connectable;
  const md = p.advertisement?.manufacturerData;
  if (md) prev.mfg = hex(md instanceof Uint8Array ? md : new Uint8Array(md.buffer ?? md));
  seen.set(id, prev);
});
await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
noble.startScanning([], true, () => {});
await new Promise((r) => setTimeout(r, 25000));
try { noble.stopScanning(); } catch {}

const all = [...seen.values()];
const b7 = all.filter((d) => /band\s*7|Mi Smart Band 7|Xiaomi Smart Band 7/i.test([...d.names].join(' ')));
const b11 = all.filter((d) => /band\s*11/i.test([...d.names].join(' ')) || (d.address ?? '').toLowerCase().includes('74:fb:17:98:ea:42'));

console.log('=== 手环 7 ===');
if (!b7.length) console.log('  （本次没扫到）');
for (const d of b7) {
  console.log('  名字: ' + ([...d.names].join('/') || '(无名)'));
  console.log('  MAC: ' + d.address + '  RSSI: ' + d.rssi);
  console.log('  可连接: ' + d.connectable);
  console.log('  广播服务: ' + ([...d.uuids].join(', ') || '(无)'));
  console.log('  厂商数据: ' + (d.mfg ?? '(无)'));
}
console.log('');
console.log('=== 手环 11 ===');
if (!b11.length) console.log('  （本次没扫到 —— 说明它现在没在广播）');
for (const d of b11) {
  console.log('  名字: ' + ([...d.names].join('/') || '(无名)'));
  console.log('  MAC: ' + d.address + '  RSSI: ' + d.rssi);
  console.log('  可连接: ' + d.connectable);
  console.log('  广播服务: ' + ([...d.uuids].join(', ') || '(无)'));
  console.log('  厂商数据: ' + (d.mfg ?? '(无)'));
}
console.log('');
console.log('总设备: ' + all.length);
process.exit(0);