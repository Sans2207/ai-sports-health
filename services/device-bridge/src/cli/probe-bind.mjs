/**
 * 绑定探针：真机把 BindInfoV2 的**原始字节**打出来，验证 verify_mode / oob_mode 到底是什么。
 *
 * 为什么需要：App 里只看到"verify_mode=1（服务器 PSK）"，但 proto2 的枚举未出现时会默认成
 * 第一个值 1，所以**必须先确认这个 1 是设备真发的，还是我们读错字段/读到了默认值**。
 * 这个脚本只做：扫描 → 连接 → L1StartReq → 发 BindStartV2 → 打印回包原始 hex + 逐字段解码。
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/services/device-bridge/package.json');
const mod = await import(pathToFileURL(req.resolve('@stoprocent/noble')).href);
const noble = mod.default ?? mod;

const proto = await import(pathToFileURL('D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts').href).catch(async () => {
  // 直接跑 TS 源码需要 node 的类型剥离（Node 22+ 默认支持 .ts）
  return import('file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/packages/band-protocol/src/index.ts');
});
const { buildL1StartReq, buildBindStartV2, l1Encode, l1TryDecode, l2Encode, l2Decode, decodeWearPacket, protoRoot, md5, L1_TYPE, L1_CMD_CODE, L2_CHANNEL, L2_OPCODE, l1CmdDecode } = proto;

const Identity = '74FB1798EA42';
const norm = (s) => (s ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

const seen = new Map();
noble.on('discover', (p) => seen.set(norm(p.id), p));
await new Promise((resolve) => {
  if (noble.state === 'poweredOn') return resolve();
  noble.once('stateChange', (s) => { if (s === 'poweredOn') resolve(); });
});
console.log('扫描手环（15s）…');
noble.startScanning([], true, () => {});
let target = null;
for (let i = 0; i < 15 && !target; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  target = seen.get(Identity) ?? [...seen.values()].find((p) => /band\s*11/i.test(p.advertisement?.localName ?? '')) ?? null;
}
try { noble.stopScanning(); } catch {}
if (!target) { console.log('✖ 没扫到手环（手环要处于可广播/可配对状态）'); process.exit(0); }
console.log('✔ 找到：' + (target.advertisement?.localName ?? '(无名)') + ' | ' + target.address);

const connected = await new Promise((resolve) => {
  let done = false;
  const fin = (v) => { if (!done) { done = true; resolve(v); } };
  target.once('connect', () => fin(true));
  target.once('disconnect', () => fin(false));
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
notifyChar.on('data', (d) => {
  const b = new Uint8Array(d);
  rx.push(b);
});
await new Promise((r) => { notifyChar.subscribe(() => {}); setTimeout(r, 500); });

const send = async (bytes) => {
  for (let off = 0; off < bytes.length; off += 20) {
    const slice = bytes.subarray(off, Math.min(off + 20, bytes.length));
    await new Promise((res, rej) => writeChar.write(slice, true, (e) => e ? rej(e) : res()));
  }
};

// 1) L1StartReq
await send(l1Encode({ type: L1_TYPE.cmd, frx: false, seq: 0, payload: buildL1StartReq() }));
await new Promise((r) => setTimeout(r, 1500));
console.log('L1 握手回包数：' + rx.length);

// 2) BindStartV2
rx.length = 0;
const userId = 'ash-probe-user';
const bindStart = buildBindStartV2({ hashUserId: md5(new TextEncoder().encode(userId)), deviceName: 'Ash-Health-Phone', checkDynamicCode: false });
const l2 = l2Encode({ channel: L2_CHANNEL.pb, opcode: L2_OPCODE.write, payload: bindStart });
await send(l1Encode({ type: L1_TYPE.data, frx: false, seq: 0, payload: l2 }));
console.log('➡ 已发 BindStartV2，等设备回 BindInfoV2（8s）…');
await new Promise((r) => setTimeout(r, 8000));

console.log('⬅ 收到 ' + rx.length + ' 帧');
let rawBindInfo = null;
for (const frame of rx) {
  const dec = l1TryDecode(frame);
  if (!('packet' in dec)) { console.log('  非完整帧 ' + hex(frame)); continue; }
  const pkt = dec.packet;
  if (pkt.type !== L1_TYPE.data) { console.log('  L1 type=' + pkt.type + ' ' + hex(frame)); continue; }
  const l2d = l2Decode(pkt.payload);
  if (!l2d || l2d.channel !== L2_CHANNEL.pb) { console.log('  L2 非 pb：' + hex(frame)); continue; }
  console.log('  pb payload 原始 hex（' + l2d.payload.length + 'B）：' + hex(l2d.payload));
  try {
    const d = decodeWearPacket(l2d.payload);
    console.log('  解码：' + JSON.stringify(d, (k, v) => v instanceof Uint8Array ? hex(v) : v));
    if (d.kind === 'bind-info-v2') rawBindInfo = l2d.payload;
  } catch (e) { console.log('  解码失败：' + e.message); }
}

if (rawBindInfo) {
  console.log('');
  console.log('=== BindInfoV2 逐字段核对 ===');
  const WearPacket = protoRoot.lookupType('WearPacket');
  const pkt = WearPacket.decode(rawBindInfo);
  const info = pkt.account.bind_info_v2;
  console.log('  原始：' + hex(rawBindInfo));
  console.log('  verify_mode = ' + info.verify_mode + '   (1=SERVER_PSK, 2=APP_LOCAL)');
  console.log('  oob_mode    = ' + info.oob_mode + '   (0=NO_OOB,1=NUMERIC,2=DYNAMIC,3=BUTTON)');
  console.log('  had verify_mode field? ' + Object.prototype.hasOwnProperty.call(info, 'verify_mode'));
  console.log('  serial=' + info.serial_number + ' mac=' + info.mac + ' model=' + info.model);
  console.log('  device_random=' + hex(info.device_random ?? new Uint8Array(0)));
  console.log('');
  console.log('  结论：' + (Object.prototype.hasOwnProperty.call(info, 'verify_mode')
    ? 'verify_mode 是设备**真实发出**的字段'
    : '⚠️ verify_mode 字段**没有在线上出现**，之前读到的 1 是 proto2 默认值（我们误判了）'));
}
try { target.disconnect(); } catch {}
process.exit(0);
