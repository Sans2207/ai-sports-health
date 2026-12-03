/**
 * 关键实验：已绑定态 + 米动断开连接，手环是否恢复广播？
 *
 * 这是解开矛盾的钥匙：
 *   - 「绑定关系」（authkey 有效）  和  「当前是否有链路」 是两件事；
 *   - 用户说的"断开连接"可能是**解绑**（手环进二维码、authkey 失效）；
 *   - 如果只是「米动不再连它」（保留绑定），手环应该恢复广播 → 就能扫到 + 有 authkey。
 *
 * 本脚本只做一件事：长时间扫描，记录手环 11 到底出不出现、什么时候出现。
 * 用法：node watch-broadcast.mjs [秒数]
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;

const seconds = Number(process.argv[2] ?? 90);
const IDENTITY = '74fb1798ea42';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();

const seen = new Map();
let firstSeenAt = null;
noble.on('discover', (p) => {
  const hit = norm(p.id) === IDENTITY || /band\s*11/i.test(p.advertisement?.localName ?? '');
  seen.set(p.id, { id: p.id, name: p.advertisement?.localName ?? null, rssi: p.rssi, hit });
  if (hit && firstSeenAt == null) {
    firstSeenAt = Date.now();
    console.log('★★★ 手环 11 出现！ ' + JSON.stringify({ id: p.id, address: p.address, name: p.advertisement?.localName, rssi: p.rssi }));
  }
});
await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
noble.startScanning([], true, () => {});
console.log('开始监听 ' + seconds + ' 秒（现在去手机上操作：小米运动健康里让手环断开，但**不要解绑**）…');

const t0 = Date.now();
for (let i = 0; i < seconds; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  if ((i + 1) % 15 === 0) {
    const t = [...seen.values()].filter((d) => d.hit);
    console.log('+' + (i + 1) + 's  累计 ' + seen.size + ' 台  手环11: ' + (t.length ? '【在】' + t[0].rssi + 'dBm' : '不在'));
  }
}
try { noble.stopScanning(); } catch {}
console.log('');
console.log('=== 结论 ===');
console.log(firstSeenAt ? '手环 11 在本次监听中出现过（+ ' + ((firstSeenAt - t0) / 1000).toFixed(0) + 's）' : '手环 11 全程未出现');
const hits = [...seen.values()].filter((d) => d.hit);
if (hits.length) console.log('最后一次: ' + JSON.stringify(hits));
process.exit(0);