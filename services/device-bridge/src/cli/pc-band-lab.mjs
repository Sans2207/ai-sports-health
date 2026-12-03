/**
 * PC 端完整链路测试台（不依赖手机 App）。
 *
 * 目的：让「连接 → 服务发现 → L1 握手 → 认证」这条链在电脑上就能反复验证，
 * 不用每次出 APK 让你装。BLE 后端用 noble（Windows 走 WinRT）。
 *
 * 用法：node pc-band-lab.mjs [authkey]
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const noble = (await import(pathToFileURL(req.resolve('@stoprocent/noble')).href)).default ?? (await import(pathToFileURL(req.resolve('@stoprocent/noble')).href));
const proto = await import('file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts');

const IDENTITY = '74fb1798ea42';
const IDENTITY_FMT = '74:fb:17:98:ea:42';
const authKey = process.argv[2] ?? '';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const log = (...a) => console.log(...a);

await new Promise((r) => { if (noble.state === 'poweredOn') return r(); noble.once('stateChange', (s) => { if (s === 'poweredOn') r(); }); });
log('BLE 适配器已就绪');

/* ---------- 1) 扫描（确认是否广播） ---------- */
const seen = new Map();
noble.on('discover', (p) => seen.set(norm(p.id), p));
noble.startScanning([], true, () => {});
log('扫描 20s…');
await sleep(20000);
try { noble.stopScanning(); } catch {}
const target = seen.get(IDENTITY);
log('  扫到设备总数: ' + seen.size);
log('  目标手环在广播: ' + (target ? '是 (' + target.rssi + 'dBm)' : '否'));

/* ---------- 1.5) 主动配对（关键！AstroBox 就是这么连上的） ---------- */
log('');
log('发起 LE 配对（手环会弹「配对请求」，请在表盘点 ✓）…');
// noble 的 API：peripheral 需要先有对象；若没扫描到，用 connectAsync 拿对象后再 pair
let peripheral = target ?? null;
if (!peripheral) {
  try {
    peripheral = await noble.connectAsync(IDENTITY);
    log('  已拿到设备对象');
  } catch (e) {
    log('  拿设备对象失败: ' + e.message);
  }
}
if (peripheral) {
  try {
    await peripheral.pairAsync?.() ?? peripheral.pair?.();
    log('  配对成功');
  } catch (e) {
    log('  配对失败（继续尝试连接）: ' + e.message);
  }
  // 配对后断开，重新连（让链路带加密参数）
  try { await peripheral.disconnectAsync(); } catch {}
  peripheral = null;
  await sleep(1000);
}

/* ---------- 2) 连接（多次尝试 + 长超时） ---------- */
log('');
log('连接手环（最多 3 次）…');
let connected = false;
for (let attempt = 1; attempt <= 3 && !connected; attempt++) {
  try {
    if (!peripheral) {
      peripheral = await noble.connectAsync(IDENTITY);
    } else {
      await peripheral.connectAsync();
    }
    connected = true;
    log('  第 ' + attempt + ' 次: 连接成功 (state=' + peripheral.state + ')');
  } catch (e) {
    log('  第 ' + attempt + ' 次: ' + e.message);
    try { if (peripheral) await peripheral.disconnectAsync(); } catch {}
    peripheral = null;
    await sleep(1200);
  }
}
if (!connected) { log('✖ 连接失败，结束'); process.exit(1); }

/* ---------- 3) 服务发现（重试 + 加大间隔） ---------- */
log('');
log('服务发现（最多 6 次，递增等待）…');
let services = [];
for (let attempt = 1; attempt <= 6; attempt++) {
  try {
    services = await peripheral.discoverServicesAsync([]);
    log('  第 ' + attempt + ' 次: 成功，' + services.length + ' 个服务');
    break;
  } catch (e) {
    log('  第 ' + attempt + ' 次: ' + e.message);
    if (attempt === 6) { log('✖ 服务发现始终失败'); process.exit(1); }
    await sleep(attempt * 700);
  }
}

log('');
log('服务列表:');
for (const s of services) log('  ' + String(s.uuid).toLowerCase());

const fe95 = services.find((s) => String(s.uuid).toLowerCase().includes('fe95'));
if (!fe95) { log('✖ 没有 fe95 服务'); process.exit(1); }
const chars = await fe95.discoverCharacteristicsAsync([]);
log('');
log('fe95 特征:');
for (const c of chars) log('  ' + String(c.uuid).toLowerCase() + '  [' + (c.properties ?? []).join(',') + ']');

const writeChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005f'));
const notifyChar = chars.find((c) => String(c.uuid).toLowerCase().includes('005e'));
if (!writeChar || !notifyChar) { log('✖ 缺少 005f/005e'); process.exit(1); }

/* ---------- 4) 订阅 + L1 握手 ---------- */
const rx = [];
await new Promise((r) => { notifyChar.subscribe(() => {}); notifyChar.on('data', (d) => rx.push(new Uint8Array(d))); setTimeout(r, 600); });
log('');
log('已订阅通知，发 L1StartReq…');
const frame = proto.l1Encode({ type: proto.L1_TYPE.cmd, frx: false, seq: 0, payload: proto.buildL1StartReq() });
for (let off = 0; off < frame.length; off += 20) {
  await new Promise((res, rej) => writeChar.write(frame.subarray(off, Math.min(off + 20, frame.length)), true, (e) => e ? rej(e) : res()));
}
await sleep(4000);
log('  回包数: ' + rx.length);
let handshakeOk = false;
for (const b of rx) {
  const d = proto.l1TryDecode(b);
  if ('packet' in d && d.packet.type === proto.L1_TYPE.cmd) { handshakeOk = true; }
}
log('  L1 握手: ' + (handshakeOk ? '✅ 成功' : '❌ 无回包'));

/* ---------- 5) 认证（可选） ---------- */
if (handshakeOk && authKey) {
  log('');
  log('开始认证…');
  let seq = 0;
  const sendL2 = async (pb) => {
    const l2 = proto.l2Encode({ channel: proto.L2_CHANNEL.pb, opcode: proto.L2_OPCODE.write, payload: pb });
    const f = proto.l1Encode({ type: proto.L1_TYPE.data, frx: false, seq: seq++ & 0xff, payload: l2 });
    for (let off = 0; off < f.length; off += 20) {
      await new Promise((res, rej) => writeChar.write(f.subarray(off, Math.min(off + 20, f.length)), true, (e) => e ? rej(e) : res()));
    }
  };
  rx.length = 0;
  const phoneRandom = proto.randomBytes16();
  await sendL2(proto.buildAuthVerify(phoneRandom));
  await sleep(4000);
  let devVerify = null;
  for (const b of rx) {
    const d = proto.l1TryDecode(b);
    if (!('packet' in d) || d.packet.type !== proto.L1_TYPE.data) continue;
    const l2 = proto.l2Decode(d.packet.payload);
    if (!l2) continue;
    try {
      const dec = proto.decodeWearPacket(l2.payload);
      log('    收到: ' + dec.kind + (dec.kind === 'account-error' ? ' code=' + dec.code : ''));
      if (dec.kind === 'auth-device-verify') devVerify = dec;
    } catch {}
  }
  if (!devVerify) { log('  ✖ 没收到 device verify'); }
  else {
    const keys = proto.kdfMiwear(proto.authkeyToBytes(authKey), phoneRandom, devVerify.deviceRandom);
    const ok = proto.verifyDeviceSign(keys, devVerify.deviceRandom, phoneRandom, devVerify.deviceSign);
    log('  签名校验: ' + (ok ? '✅ authkey 正确' : '❌ authkey 不对'));
    if (ok) {
      const appSign = proto.computeAppSign(keys, phoneRandom, devVerify.deviceRandom);
      const enc = proto.aes128CcmEncrypt(keys.encKey, keys.encNonce, proto.buildCompanionDevice('Ash-Health-Phone'));
      rx.length = 0;
      await sendL2(proto.buildAuthConfirm(appSign, enc));
      await sleep(4000);
      let confirmed = null;
      for (const b of rx) {
        const d = proto.l1TryDecode(b);
        if (!('packet' in d) || d.packet.type !== proto.L1_TYPE.data) continue;
        const l2 = proto.l2Decode(d.packet.payload);
        if (!l2) continue;
        try {
          const dec = proto.decodeWearPacket(l2.payload);
          if (dec.kind === 'auth-device-confirm') confirmed = dec.confirmResult;
          log('    收到: ' + dec.kind);
        } catch {}
      }
      log('  认证结果: ' + (confirmed === true ? '✅✅ 完全成功！' : '❌ 未确认'));
    }
  }
} else if (handshakeOk && !authKey) {
  log('');
  log('（链路已通。传 authkey 参数可继续验证认证：node pc-band-lab.mjs <32位hex>）');
}

try { await notifyChar.unsubscribeAsync(); } catch {}
try { await peripheral.disconnectAsync(); } catch {}
log('');
log('=== 测试结束 ===');
process.exit(0);