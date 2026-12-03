/**
 * 状态转变监听：观察手环 11 在「重新绑定 → 强制停止米动」过程中的广播变化。
 *
 * 要验证的核心问题（2026-10-19）：
 *   **「已绑定但米动被强制停止」时，手环是否恢复广播？**
 *   - 若恢复 → 这条路就通了（广播能扫到 + authkey 有效）
 *   - 若不恢复 → 手环固件在绑定态一律不广播，只能走云 API 或导出导入
 *
 * 输出只关注"变"：出现/消失各报一次，中间安静。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;

const seconds = Number(process.argv[2] ?? 300);
const IDENTITY = '74fb1798ea42';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();

let lastState = null;
let lastRssi = null;
let current = null;

noble.on('discover', (p) => {
  const hit = norm(p.id) === IDENTITY;
  if (!hit) return;
  if (!current) {
    current = { at: Date.now(), name: p.advertisement?.localName ?? null, rssi: p.rssi };
  } else {
    if (typeof p.rssi === 'number') current.rssi = p.rssi;
    if (!current.name && p.advertisement?.localName) current.name = p.advertisement.localName;
  }
});

await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
noble.startScanning([], true, () => {});

console.log('开始监听 ' + seconds + ' 秒；只在手环状态变化时输出。');
console.log('');

const t0 = Date.now();
let lastTick = 0;
for (let i = 0; i < seconds; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  // 每 3 秒没有新广播就把 current 视为消失
  const alive = current && Date.now() - current.at < 4000;
  const state = alive ? 'on' : 'off';
  if (state !== lastState) {
    const t = ((Date.now() - t0) / 1000).toFixed(0);
    if (state === 'on') {
      console.log('+' + t + 's  ★ 手环出现：' + (current.name ?? '(无名)') + '  ' + current.rssi + 'dBm');
    } else {
      console.log('+' + t + 's  ─ 手环消失（不在广播）');
    }
    lastState = state;
  }
  if (state === 'on' && current && current.rssi !== lastRssi && i - lastTick > 20) {
    lastRssi = current.rssi;
    lastTick = i;
  }
}
try { noble.stopScanning(); } catch {}
console.log('');
console.log('=== 监听结束 ===');
console.log('最终状态：' + (lastState === 'on' ? '手环正在广播' : '手环不在广播'));
process.exit(0);