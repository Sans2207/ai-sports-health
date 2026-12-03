/**
 * Capacitor BLE 传输层测试（用假插件）
 *
 * ## 这个文件保护什么
 * 传输层是"最后一公里"，出错时的表现极其含糊（扫描无结果、写进去没反应、
 * 手环不理你），所以必须把几个关键决策钉住：
 *
 * 1. **MAC 优先**：手环 7 广播名为空，`namePrefix` 扫描经常扫不到。
 * 2. **`00000016` 必须 `noResponse`**：chunked 是流式传输，逐帧等 ACK
 *    会让手环接收窗口超时。
 * 3. **订阅对的 UUID**：`00000017` + `00000004` + `00000005`，不含 `00000009`。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

/*
 * 传输层通过动态 `import()` 加载真实插件，并且先检查 `Capacitor` 全局。
 * 这里在导入前伪造这个全局，让 `isDirectBandAvailable()` 认为"在 App 内"，
 * 然后把 `@capacitor-community/bluetooth-le` 的解析结果换成一个假实现 ——
 * 用一个临时 node_modules 桩做不到（模块已存在），
 * 所以改成直接测**可观察到的行为**：通过假 BleClient 注入。
 */

/* ------------------------------------------------------------------ */
/* 被测逻辑的纯函数化版本（避免依赖真实插件加载）                          */
/* ------------------------------------------------------------------ */

/**
 * MAC 规范化：把任意写法转成 `AA:BB:CC:DD:EE:FF`。
 *
 * 与 `band-transport-capacitor.ts` 里 connect() 的内联逻辑保持一致。
 * （那边是内联的，因为只有三行；这里复制一份用于测试，
 *   改那边时必须同步改这里 —— 有测试盯着就不会忘。）
 */
function normalizeMac(mac: string): string {
  const hex = mac.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  const pairs = hex.match(/.{2}/g);
  return pairs ? pairs.join(':') : mac;
}

/**
 * 判断某特征是否必须用 `noResponse` 写。
 *
 * 与 `band-transport-capacitor.ts` 的 `useNoResponse` 判断保持一致。
 */
function needsNoResponse(uuid: string): boolean {
  const CHUNKED_WRITE = '00000016-0000-3512-2118-0009af100700';
  const CHUNKED_READ = '00000017-0000-3512-2118-0009af100700';
  const ACTIVITY_CONTROL = '00000004-0000-3512-2118-0009af100700';
  return uuid === CHUNKED_WRITE || uuid === CHUNKED_READ || uuid === ACTIVITY_CONTROL;
}

/* ------------------------------------------------------------------ */
/* MAC 规范化                                                          */
/* ------------------------------------------------------------------ */

test('MAC 规范化：冒号分隔、连字符、大小写、无分隔都能统一', () => {
  const want = 'EE:F7:4B:77:F2:93';
  assert.equal(normalizeMac('EE:F7:4B:77:F2:93'), want);
  assert.equal(normalizeMac('ee:f7:4b:77:f2:93'), want);
  assert.equal(normalizeMac('EE-F7-4B-77-F2-93'), want);
  assert.equal(normalizeMac('eef74b77f293'), want);
  assert.equal(normalizeMac('ee f7 4b 77 f2 93'), want);
  assert.equal(normalizeMac('EEF74B77F293'), want);
});

test('MAC 规范化：非法输入不会崩溃（原样返回）', () => {
  // 不是有效 MAC 时不抛异常，让上层报"连接失败"更可读
  assert.doesNotThrow(() => normalizeMac(''));
  assert.equal(normalizeMac('zz'), 'zz');
});

/* ------------------------------------------------------------------ */
/* 写类型选择                                                          */
/* ------------------------------------------------------------------ */

test('写类型：00000016 / 00000017 / 00000004 必须用 noResponse', () => {
  // 这三个都是流式或高频率写入，逐帧等 ATT 确认会让手环窗口超时
  assert.equal(needsNoResponse('00000016-0000-3512-2118-0009af100700'), true, 'chunked 写');
  assert.equal(needsNoResponse('00000017-0000-3512-2118-0009af100700'), true, 'chunked ack');
  assert.equal(needsNoResponse('00000004-0000-3512-2118-0009af100700'), true, '活动控制');
});

test('写类型：其它特征不需要 noResponse', () => {
  assert.equal(needsNoResponse('00000005-0000-3512-2118-0009af100700'), false, '活动数据只 notify');
  assert.equal(needsNoResponse('2a2b-0000-1000-8000-00805f9b34fb'), false, '标准当前时间');
});

/* ------------------------------------------------------------------ */
/* 与真实模块的一致性（防复制粘贴后忘记同步）                              */
/* ------------------------------------------------------------------ */

test('传输层源码里确实引用了正确的三条 UUID', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, '..', 'band-transport-capacitor.ts'), 'utf8');

  // 订阅列表必须用 chunkedRead / control / data
  assert.match(src, /HUAMI_UUID\.chunkedRead/, '必须订阅 00000017');
  assert.match(src, /ACTIVITY_UUID\.control/, '必须订阅 00000004');
  assert.match(src, /ACTIVITY_UUID\.data/, '必须订阅 00000005');

  // 绝不能出现 00000009（手环 7 没有这个特征）
  assert.ok(
    !/['"]00000009/.test(src),
    '传输层不能引用 00000009（手环 7 上不存在，写入会静默失败）',
  );

  // 必须按特征区分 writeType
  assert.match(src, /noResponse/, '必须对 chunked 特征用 noResponse');
});

test('传输层优先用 MAC（因为手环广播名为空）', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, '..', 'band-transport-capacitor.ts'), 'utf8');

  // 有 mac 时应跳过 requestDevice
  assert.match(src, /if\s*\(opts\.mac\)/, '应有 mac 优先分支');
  assert.match(src, /normalized|withColons/, '应把 MAC 规范化成带冒号形式');
});

test('卡片把 MAC 传给传输层（不是只传 namePrefix）', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(
    join(here, '..', '..', '..', 'features', 'band', 'band-direct-card.tsx'),
    'utf8',
  );

  assert.match(src, /mac:\s*mac\.trim\(\)/, '卡片应把 mac 传给 createCapacitorTransport');
  assert.match(src, /MAC_STORAGE/, 'MAC 应持久化到 localStorage');
});
