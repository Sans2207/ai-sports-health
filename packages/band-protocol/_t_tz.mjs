import { decodeFetchTime, parseStartDateResponse } from './src/huami-activity.ts';

// 真机样本：2026-10-23 08:14:00 +08:00（时区字节 0x20 = 32 × 15min = +480min）
const buf = new Uint8Array([0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00, 0x20]);
const t = decodeFetchTime(buf);
console.log('decodeFetchTime(带时区 0x20) =', t.toISOString());
console.log('  期望 2026-10-23T00:14:00.000Z →', t.toISOString() === '2026-10-23T00:14:00.000Z' ? '✓' : '✗');

// 老逻辑对比：只读 7 字节按宿主时区
const old = new Date(2026, 9, 23, 8, 14, 0);
console.log('  老逻辑（宿主时区）      =', old.toISOString(), '（容器 UTC 时会差 8h）');
console.log('  宿主时区 offset       =', new Date().getTimezoneOffset(), '分钟');

// 完整 16 字节响应
const payload = new Uint8Array([
  0x10, 0x01, 0x01,
  0xa1, 0x05, 0x00, 0x00,
  0xea, 0x07, 0x0a, 0x17, 0x08, 0x0e, 0x00, 0x20,
  0x00,
]);
const r = parseStartDateResponse(payload);
console.log('\nparseStartDateResponse:');
console.log('  expectedBytes =', r?.expectedBytes);
console.log('  startTime     =', r?.startTime.toISOString());
