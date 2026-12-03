/**
 * 诊断包自测（`pnpm --filter @ash/web test` 会带上这个文件）。
 *
 * 为什么值得单测：真机 BLE 那条路在本机验证不了，而"证据能不能被安全地带出来"
 * （日志跨运行还在 + 令牌绝不跟着出去）是纯逻辑，不需要手机也不需要浏览器。
 * Node 里没有 localStorage，这里按 WebStorage 的最小面桩一个——
 * **桩它而不是跳过断言**，因为要证的正是"写进持久化 store 再读回来"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeStatus,
  extractStatusCode,
  relayDiagnostics,
} from '../relay-diagnostics.ts';

type Bundle = ReturnType<typeof relayDiagnostics.buildBundle>;

/** 极简 localStorage 桩：只实现 getItem/setItem，够 relay-diagnostics 用了 */
function installStore(seed: Record<string, string> = {}): Map<string, string> {
  const map = new Map(Object.entries(seed));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  return map;
}

function clearStore(): void {
  delete (globalThis as { localStorage?: unknown }).localStorage;
}

/** 换个 URL query 再 import 一次 = 一个全新的模块实例，用它模拟"应用重启" */
async function freshInstance() {
  return import(`../relay-diagnostics.ts?run=${Math.random().toString(36).slice(2)}`);
}

test('条目写进 localStorage，重启后作为"上一轮"读回来', () => {
  const map = installStore();
  try {
    relayDiagnostics.info('scan', '开始扫描');
    relayDiagnostics.warn('connect', '状态码 133 连接失败');
    relayDiagnostics.flushNow();

    const raw = map.get('ash.band.relay.diag');
    assert.ok(raw, 'flushNow 之后 store 里必须有东西');
    const parsed = JSON.parse(raw) as { schema: number; entries: { msg: string }[] };
    assert.equal(parsed.schema, 1);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[1]?.msg, '状态码 133 连接失败');
  } finally {
    clearStore();
  }
});

test('模拟 reload：上一轮的日志进 lastRunList，本次从空开始', async () => {
  installStore();
  try {
    // 用两个独立实例代表两轮运行（top-level 那个实例被前面的用例攒了日志，不能用）
    const firstRun = await freshInstance();
    firstRun.relayDiagnostics.info('subscribe', '已订阅 0x2A37');
    firstRun.relayDiagnostics.info('report', '已上报 3 条');
    firstRun.relayDiagnostics.flushNow();
    assert.equal(firstRun.relayDiagnostics.lastRunList().length, 0, '同一轮里不该有"上次运行"');
    assert.equal(firstRun.relayDiagnostics.list().length, 2);

    const reloaded = await freshInstance();
    const last = reloaded.relayDiagnostics.lastRunList();
    assert.equal(last.length, 2, '重启后应读到上一轮的 2 条');
    assert.deepEqual(
      last.map((e: { msg: string }) => e.msg),
      ['已订阅 0x2A37', '已上报 3 条'],
    );
    assert.equal(reloaded.relayDiagnostics.list().length, 0, '本次运行的缓冲该是空的');

    const bundle = reloaded.relayDiagnostics.buildBundle() as Bundle;
    assert.match(bundle.text, /【日志（上次运行）· 2 条/);
    assert.match(bundle.text, /已订阅 0x2A37/);
  } finally {
    clearStore();
  }
});

test('没有 localStorage（隐私模式）也不抛，只在包里记下失败', () => {
  clearStore();
  try {
    relayDiagnostics.info('probe', '能力探测完成');
    relayDiagnostics.flushNow();
    const bundle = relayDiagnostics.buildBundle();
    assert.match(bundle.text, /本机持久化：失败：/);
    assert.match(bundle.text, /没有 localStorage/);
  } finally {
    installStore();
  }
});

test('断开之后生成报告：连接现场（设备/订阅/帧数/GATT）不能被抹成「未采集」', () => {
  installStore();
  try {
    relayDiagnostics.setContext({
      connectedDevice: { deviceId: 'DF:DB:36:46:16:0E', label: 'Xiaomi Smart Band 11 EA42' },
      subscribed: true,
      framesReceived: 1,
      gattServices: ['0000180d-0000-1000-8000-00805f9b34fb'],
      deviceId: 'xiaomi-band-11',
    });
    // 断开：只标"现在没连着"，不抹上面的现场（2026-10-18 真机报告里整段"未采集"的根因）
    relayDiagnostics.setContext({ disconnected: true, lastDisconnectAt: Date.now() });

    const bundle = relayDiagnostics.buildBundle();
    assert.match(bundle.text, /Xiaomi Smart Band 11 EA42/);
    assert.match(bundle.text, /DF:DB:36:46:16:0E/);
    assert.match(bundle.text, /解出心率的帧数：1/);
    assert.match(bundle.text, /已断开/);
    assert.match(bundle.text, /断开前/);
    assert.doesNotMatch(bundle.text, /连接设备：未采集/);
  } finally {
    clearStore();
  }
});

test('扫描结果与"扫到了什么"都要进包（失败时区分"没扫到设备"和"扫到了但不是目标"）', () => {
  installStore();
  try {
    relayDiagnostics.setContext({
      lastScanCounts: { devices: 2, withHeartRateService: 1 },
      lastScanDevices: ['Xiaomi Smart Band 11 EA42 · DF:DB:36:46:16:0E · -41dBm', 'Mi Band 7 F293 · EE:F7:4B:77:F2:93 · -58dBm'],
    });
    const bundle = relayDiagnostics.buildBundle();
    assert.match(bundle.text, /扫到 2 台，带 0x180D 的 1 台/);
    assert.match(bundle.text, /Xiaomi Smart Band 11 EA42/);
    assert.match(bundle.text, /Mi Band 7 F293/);
    assert.doesNotMatch(bundle.text, /上次扫描结果：未采集/);
  } finally {
    clearStore();
  }
});

test('令牌出现在日志行里也不会进诊断包（原文、大小写变形、extra 三处都测）', () => {
  installStore();
  const TOKEN = 'AbC-9988-token-XYZ';
  try {
    relayDiagnostics.setSecretProvider(() => TOKEN);
    relayDiagnostics.info('report', `请求头 x-bridge-token: ${TOKEN} 已带上`);
    // 大小写不同也要换掉：脱敏是 case-insensitive 的
    relayDiagnostics.warn('report', '用 abc-9988-TOKEN-xyz 重试仍失败');
    relayDiagnostics.error('report', '上报失败', { headers: { 'x-bridge-token': TOKEN }, nested: [{ v: TOKEN }] });

    const bundle = relayDiagnostics.buildBundle();
    for (const form of [bundle.text, bundle.json]) {
      assert.ok(form.length > 0);
      assert.ok(!/abc-9988-token-xyz/i.test(form), '令牌原文绝不该出现在导出里');
      assert.match(form, /\[令牌\]/);
    }
    // 但"填没填"这个布尔必须留得住，否则无法判断"没上报"是不是因为没令牌
    assert.match(bundle.text, /令牌：已填写（值不进诊断包）/);

    // 清了令牌（用户没填）就不该有 [令牌]
    relayDiagnostics.setSecretProvider(() => '');
    const empty = relayDiagnostics.buildBundle();
    assert.match(empty.text, /令牌：未填写/);
    // 顺手落盘：别把去抖定时器留给后面的用例去污染 store
    relayDiagnostics.flushNow();
  } finally {
    relayDiagnostics.setSecretProvider(() => null);
  }
});

test('持久化里的旧令牌也会被重新脱敏（读回来时再过一遍）', async () => {
  const TOKEN = 'Persisted-Secret-1';
  const map = installStore({
    'ash.band.relay.diag': JSON.stringify({
      schema: 1,
      savedAt: Date.now(),
      runId: 'oldrun',
      // 假定上一轮有版本没脱敏：读回来时也要洗掉
      entries: [{ at: Date.now(), level: 'info', stage: 'report', msg: `token=${TOKEN}` }],
    }),
  });
  try {
    const mod = await freshInstance();
    mod.relayDiagnostics.setSecretProvider(() => TOKEN);
    const bundle = mod.relayDiagnostics.buildBundle() as Bundle;
    assert.ok(!bundle.text.includes(TOKEN));
    assert.ok(!bundle.json.includes(TOKEN));
    assert.match(bundle.text, /\[令牌\]/);
    assert.equal(mod.relayDiagnostics.lastRunList().length, 1);
    assert.ok(map.get('ash.band.relay.diag'));
  } finally {
    clearStore();
  }
});

test('什么都没记过也要产出一个可用的包（按钮不能给出空白）', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    const bundle = mod.relayDiagnostics.buildBundle() as Bundle;
    assert.ok(bundle.text.length > 200, `空运行也要有内容，实际 ${bundle.text.length} 字`);
    assert.match(bundle.text, /ai-sports-health 手机中继诊断包/);
    for (const head of ['【环境】', '【扫描】', '【链路】', '【上报】', '【错误】', '【日志（本次）', '【日志（上次运行）']) {
      assert.ok(bundle.text.includes(head), `缺分组：${head}`);
    }
    assert.match(bundle.text, /未采集/);
    const parsed = JSON.parse(bundle.json) as { counts: { thisRun: number } };
    assert.equal(parsed.counts.thisRun, 0);
    assert.equal(bundle.entries, 0);
  } finally {
    clearStore();
  }
});

test('两档复制都不可用时也必须带回原文（UI 靠它铺 textarea，不给"按了没反应"）', async () => {
  installStore();
  try {
    // Node 里有 navigator 但没有 clipboard，也没有 document：正好就是"兜底全失败"那种环境
    relayDiagnostics.info('report', '先来一条，保证包不为空');
    const result = await relayDiagnostics.copyBundle();
    assert.equal(result.copied, false);
    assert.equal(result.method, 'none');
    assert.ok(result.text.length > 200, '复制失败也要把整包原文交出去');
    assert.match(result.text, /【环境】/);
    assert.match(result.error ?? '', /execCommand|clipboard/);
    relayDiagnostics.flushNow();
  } finally {
    clearStore();
  }
});

test('describeStatus：收录的码给解读，没收录的明说不猜，原文始终并排', () => {  const s133 = describeStatus(133, 'Call not handled: status: 133');
  assert.match(s133, /^状态码 133（/);
  assert.match(s133, /通用失败，含义最宽/);
  assert.match(s133, /链路被占用\/不可连\/超时都归它/);
  assert.match(s133, /原文：Call not handled: status: 133$/);

  const s8 = describeStatus(8);
  assert.match(s8, /两种解释都有/);
  assert.match(s8, /原文：（插件未给出原文）$/);

  // 未收录的码：整句就是"未收录 + 保留原文"，一个字都不许编
  assert.equal(describeStatus(9999, 'some plugin text'), '状态码 9999（未收录，保留原文）｜原文：some plugin text');
  assert.equal(describeStatus(200), '状态码 200（未收录，保留原文）｜原文：（插件未给出原文）');
});

test('状态码从插件原文里捞得出来，错误级记录会带进包', () => {
  installStore();
  try {
    assert.equal(extractStatusCode('Call not handled: status: 133'), 133);
    assert.equal(extractStatusCode('connectDevice failed, code 8'), 8);
    assert.equal(extractStatusCode('133'), 133);
    assert.equal(extractStatusCode('no status here'), null);

    relayDiagnostics.captureError('connect', new Error('Call not handled: status: 133'));
    const bundle = relayDiagnostics.buildBundle();
    assert.match(bundle.text, /【错误】[\s\S]*状态码 133（通用失败/);
    assert.match(bundle.text, /"code":133|"code": 133/);
    assert.match(relayDiagnostics.getContext().lastError?.message ?? '', /status: 133/);
    relayDiagnostics.flushNow();
  } finally {
    clearStore();
  }
});
