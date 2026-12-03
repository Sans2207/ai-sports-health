/**
 * 「按地址直连」单测（路线①：已绑定态不广播时唯一的连法）。
 *
 * 只测**地址校验与入参归一化**这类纯逻辑：真连要 Capacitor BLE，本机跑不了。
 * 但校验错了会导致"点了没反应/连错设备"，必须钉住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { connectByAddress, xiaomiStore } from '../xiaomi-protocol/store.ts';

test('connectByAddress：空地址 → 明确报错，不发起连接', async () => {
  await connectByAddress('   ');
  const s = xiaomiStore.get();
  assert.match(s.error ?? '', /设备地址是空的/);
  assert.equal(s.state, 'idle', '不能进入 connecting（那会让界面显示"连接中"却永远不动）');
});

test('connectByAddress：地址位数不对 → 明确报错并给出正确格式示例', async () => {
  await connectByAddress('74:FB:17:98:EA');
  const s = xiaomiStore.get();
  assert.match(s.error ?? '', /12 位十六进制/);
  assert.equal(s.state, 'idle');
});

test('connectByAddress：非法字符不会被当成合法地址（防止误连）', async () => {
  await connectByAddress('ZZ:FB:17:98:EA:42');
  const s = xiaomiStore.get();
  // ZZ 被剥掉后只剩 10 位 hex → 判非法
  assert.match(s.error ?? '', /12 位十六进制/);
  assert.equal(s.state, 'idle');
});

test('connectByAddress：12 位 hex 才放行（带冒号/不带冒号都接受）', async () => {
  // 合法地址会继续往下走：本机没有 BLE 插件 → 必然落到"BLE 不可用"，
  // 关键是：错误信息里不该再出现"地址格式不对"。
  for (const addr of ['74:FB:17:98:EA:42', '74fb1798ea42']) {
    await connectByAddress(addr);
    const s = xiaomiStore.get();
    assert.doesNotMatch(s.error ?? '', /设备地址是空的|12 位十六进制/, `地址 ${addr} 应通过格式校验`);
  }
});
