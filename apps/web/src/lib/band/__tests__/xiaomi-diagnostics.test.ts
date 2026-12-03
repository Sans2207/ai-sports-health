/**
 * `xiaomi-protocol/diagnostics.ts` 单测（`pnpm --filter @ash/web test` 会带上）。
 *
 * 真机私有协议第一次实测发生在用户的手机上，我能拿到的只有他复制回来的一段文本，
 * 所以这里证的不是"日志好不好看"，而是三条硬不变量：
 * 1. authkey（含大小写变形、嵌套 extra、取证行里的）**绝不进导出文本**；
 * 2. 包里一定带 GATT 全量 dump、帧统计（tx/rx、ch1/ch5）、认证耗时、capture.jsonl；
 * 3. capture.jsonl 上限 400 帧，且崩溃前上一轮的日志能被读回来。
 *
 * Node 里没有 localStorage，按 WebStorage 最小面桩一个（桩它而不是跳过断言，
 * 要证的正是"写进持久化 store 再读回来"）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  XIAOMI_CAPTURE_FRAME_MAX,
  XIAOMI_DIAG_ENTRY_MAX,
  XIAOMI_DIAG_STORE_KEY,
  capCaptureJsonl,
  describeStatus,
  extractStatusCode,
  xiaomiDiagnostics,
} from '../xiaomi-protocol/diagnostics.ts';

/** 假 authkey（与任何真机 token 无关），故意大小写混合 */
const FAKE_KEY = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';
const FAKE_KEY_LOWER = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

const FEE0 = '0000fee0-0000-1000-8000-00805f9b34fb';
const FF01 = '0000ff01-0000-1000-8000-00805f9b34fb';
const FF0C = '0000ff0c-0000-1000-8000-00805f9b34fb';

type Bundle = ReturnType<typeof xiaomiDiagnostics.buildBundle>;

/** 极简 localStorage 桩：只实现 getItem/setItem */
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

/** 换个 query 再 import 一次 = 一个全新的模块实例，用它模拟"应用重启" */
async function freshInstance() {
  return import(`../xiaomi-protocol/diagnostics.ts?run=${Math.random().toString(36).slice(2)}`);
}

/** 构造一段 500 帧的 capture.jsonl（每行字段与 FrameCapture.toJSONL 一致） */
function makeCaptureJsonl(count: number): string {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    lines.push(
      JSON.stringify({ t: 1_700_000_000_000 + i, dir: i % 2 === 0 ? 'tx' : 'rx', ch: i % 2 === 0 ? 1 : 5, op: 2, hex: '00ff' }),
    );
  }
  return `${lines.join('\n')}\n`;
}

/* ------------------------------------------------------------------ */
/* authkey 脱敏 + 包内容                                               */
/* ------------------------------------------------------------------ */

test('导出包：GATT dump / 帧统计 / 认证耗时齐全，authkey 原文（含变形/嵌套/取证行）绝不出现', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    const diag = mod.xiaomiDiagnostics;
    diag.setSecretProvider(() => FAKE_KEY);
    diag.setContext({
      platform: 'capacitor',
      nativePlatform: true,
      pluginLoaded: true,
      bleEnabled: true,
      authKeySet: true,
      deviceId: 'AA:BB:CC:DD:EE:FF',
      deviceName: 'Mi Band 11',
      state: 'error',
      authStep: 2,
      authTimeline: [
        { step: 1, at: 1_000, detail: '已发送认证请求（auth verify），等待手环回应' },
        { step: 2, at: 1_120, detail: '签名校验通过，已回认证确认，等待手环确认' },
      ],
      scan: {
        filter: null,
        count: 2,
        devices: [
          { deviceId: 'AA:BB:CC:DD:EE:FF', name: 'Mi Band 11', rssi: -42, uuids: [FEE0], xiaomiHint: true },
          { deviceId: '11:22:33:44:55:66', name: null, rssi: -88, uuids: [], xiaomiHint: false },
        ],
      },
      gattPick: { service: FEE0, write: FF01, notify: FF0C, family: 'fee0' },
      gatt: [
        {
          uuid: FEE0,
          characteristics: [
            { uuid: FF01, properties: { write: true, notify: false, read: false } },
            { uuid: FF0C, properties: { write: false, notify: true, read: true } },
          ],
        },
      ],
      frames: { frames: 12, size: 10, capacity: XIAOMI_CAPTURE_FRAME_MAX, tx: 7, rx: 5, ch1: 8, ch5: 2 },
      lastError: { stage: 'connect', name: 'Error', message: '手环 10000ms 内没有完成认证' },
      todayIds: [41, 50],
      lastHr: 72,
      lastBasic: { steps: 4200, calories: 186, ts: 1_700_000_000_000 },
      sync: {
        running: false,
        index: 2,
        total: 2,
        error: null,
        results: [
          { ok: true, id: 41, bytes: 48, chunks: 3, error: null },
          { ok: false, id: 50, bytes: 0, chunks: 0, error: '手环 5000ms 内没有应答' },
        ],
      },
    });
    diag.setLiveContext(() => ({
      captureJsonl: [
        JSON.stringify({ t: 1_700_000_000_001, dir: 'tx', ch: 1, op: 2, hex: FAKE_KEY_LOWER }),
        JSON.stringify({ t: 1_700_000_000_002, dir: 'rx', ch: 5, op: 2, hex: '00ff' }),
      ].join('\n'),
    }));

    // 三种泄漏面各来一条：记录前脱敏 + 序列化前脱敏都要挡住
    diag.info('connect', `authkey=${FAKE_KEY} 已带上`);
    diag.warn('connect', `用 ${FAKE_KEY_LOWER} 重试仍失败`);
    diag.error('auth', '认证失败', { headers: { authkey: FAKE_KEY }, nested: [{ v: FAKE_KEY }] });

    const bundle = diag.buildBundle();
    assert.ok(bundle.text.length > 800, `包不能是空白，实际 ${bundle.text.length} 字`);

    for (const text of [bundle.text, bundle.json]) {
      assert.ok(!text.toLowerCase().includes(FAKE_KEY_LOWER), 'authkey 原文绝不该出现在导出里');
      assert.match(text, /\[authkey\]/);
    }

    // 认证信息（时间线带各步耗时：第 1 步 0ms，第 2 步距起点/上一步都是 120ms）
    assert.match(bundle.text, /【认证】/);
    assert.match(bundle.text, /第 1 步\s+\+0ms/);
    assert.match(bundle.text, /第 2 步\s+\+120ms/);
    assert.match(bundle.text, /签名校验通过/);
    // GATT 全量 dump：服务 + [W]/[N] 标记都要在
    assert.match(bundle.text, /【GATT】/);
    assert.match(bundle.text, /0000fee0-0000-1000-8000-00805f9b34fb/);
    assert.match(bundle.text, /\[W\] 0000ff01-0000-1000-8000-00805f9b34fb/);
    assert.match(bundle.text, /\[NR\] 0000ff0c-0000-1000-8000-00805f9b34fb/);
    assert.match(bundle.text, /fee0 家族/);
    // 帧统计：tx/rx + ch1/ch5
    assert.match(bundle.text, /tx 7 帧 \/ rx 5 帧/);
    assert.match(bundle.text, /ch1 8 帧 \/ ch5 2 帧/);
    // 扫描 / 设备 / 错误 / 取证 / 末尾指引
    assert.match(bundle.text, /Mi Band 11/);
    assert.match(bundle.text, /AA:BB:CC:DD:EE:FF/);
    assert.match(bundle.text, /最近一次失败：connect · Error · 手环 10000ms 内没有完成认证/);
    assert.match(bundle.text, /【取证 capture\.jsonl · 2 帧（上限 400）】/);
    assert.match(bundle.text, /把这段整段发回/);
    assert.equal(bundle.captureFrames, 2);
  } finally {
    clearStore();
  }
});

test('authKeySet 只留布尔：有 key 时显示"已填写（值不进诊断包）"，没 key 时"未填写"', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    const diag = mod.xiaomiDiagnostics;

    diag.setSecretProvider(() => FAKE_KEY);
    assert.match(diag.buildBundle().text, /authkey：已填写（值不进诊断包）/);

    diag.setSecretProvider(() => '');
    assert.match(diag.buildBundle().text, /authkey：未填写/);
    diag.flushNow();
  } finally {
    clearStore();
  }
});

/* ------------------------------------------------------------------ */
/* capture.jsonl 上限                                                  */
/* ------------------------------------------------------------------ */

test('capture.jsonl 只带最后 400 帧（前面的被截掉），且包内计数正确', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    const diag = mod.xiaomiDiagnostics;
    diag.setLiveContext(() => ({ captureJsonl: makeCaptureJsonl(500) }));

    const bundle: Bundle = diag.buildBundle();
    assert.equal(bundle.captureFrames, XIAOMI_CAPTURE_FRAME_MAX);
    assert.match(bundle.text, /【取证 capture\.jsonl · 400 帧（上限 400）】/);
    // 前 100 帧被截掉，第 100 帧（t=...100）之后保留
    assert.ok(!bundle.text.includes('"t":1700000000099'), '第 99 帧应被截掉');
    assert.ok(bundle.text.includes('"t":1700000000100'), '第 100 帧应保留（最新 400 帧的第一帧）');
    assert.ok(bundle.text.includes('"t":1700000000499'), '最后一帧必须在');
  } finally {
    clearStore();
  }
});

test('capCaptureJsonl：空/undefined 返回空数组，超过上限只留最后 N 条', () => {
  assert.deepEqual(capCaptureJsonl(null), []);
  assert.deepEqual(capCaptureJsonl(''), []);
  assert.equal(capCaptureJsonl(makeCaptureJsonl(10)).length, 10);
  const capped = capCaptureJsonl(makeCaptureJsonl(500));
  assert.equal(capped.length, 400);
  assert.match(capped[capped.length - 1]!, /"t":1700000000499/);
});

/* ------------------------------------------------------------------ */
/* 持久化 / 上一轮日志                                                  */
/* ------------------------------------------------------------------ */

test('条目写进 localStorage，重启后作为"上一轮"读回来', async () => {
  const map = installStore();
  try {
    const first = await freshInstance();
    first.xiaomiDiagnostics.info('probe', '能力探测完成');
    first.xiaomiDiagnostics.flushNow();

    const raw = map.get(XIAOMI_DIAG_STORE_KEY);
    assert.ok(raw, 'flushNow 之后 store 里必须有东西');
    const parsed = JSON.parse(raw) as { schema: number; entries: { msg: string }[] };
    assert.equal(parsed.schema, 1);
    assert.equal(parsed.entries.length, 1);

    const reloaded = await freshInstance();
    assert.equal(reloaded.xiaomiDiagnostics.lastRunList().length, 1);
    assert.equal(reloaded.xiaomiDiagnostics.list().length, 0, '本次运行的缓冲该是空的');
    const bundle: Bundle = reloaded.xiaomiDiagnostics.buildBundle();
    assert.match(bundle.text, /【日志（上次运行）· 1 条/);
    assert.match(bundle.text, /能力探测完成/);
  } finally {
    clearStore();
  }
});

test('持久化里的旧 authkey 读回来也要重新脱敏（上一轮可能没脱敏）', async () => {
  installStore({
    [XIAOMI_DIAG_STORE_KEY]: JSON.stringify({
      schema: 1,
      savedAt: Date.now(),
      runId: 'oldrun',
      entries: [{ at: Date.now(), level: 'info', stage: 'connect', msg: `authkey=${FAKE_KEY}` }],
    }),
  });
  try {
    const mod = await freshInstance();
    mod.xiaomiDiagnostics.setSecretProvider(() => FAKE_KEY);
    const bundle: Bundle = mod.xiaomiDiagnostics.buildBundle();
    assert.ok(!bundle.text.toLowerCase().includes(FAKE_KEY_LOWER));
    assert.ok(!bundle.json.toLowerCase().includes(FAKE_KEY_LOWER));
    assert.match(bundle.text, /\[authkey\]/);
    assert.equal(mod.xiaomiDiagnostics.lastRunList().length, 1);
  } finally {
    clearStore();
  }
});

test('没有 localStorage（隐私模式）也不抛，只在包里记下失败', async () => {
  clearStore();
  try {
    const mod = await freshInstance();
    mod.xiaomiDiagnostics.info('probe', '能力探测完成');
    mod.xiaomiDiagnostics.flushNow();
    const bundle: Bundle = mod.xiaomiDiagnostics.buildBundle();
    assert.match(bundle.text, /本机持久化：失败：/);
    assert.match(bundle.text, /没有 localStorage/);
  } finally {
    installStore();
  }
});

test('日志环形缓冲上限 400 条，超出淘汰最旧的', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    for (let i = 0; i < XIAOMI_DIAG_ENTRY_MAX + 25; i++) mod.xiaomiDiagnostics.info('scan', `第 ${i} 条`);
    const list = mod.xiaomiDiagnostics.list();
    assert.equal(list.length, XIAOMI_DIAG_ENTRY_MAX);
    assert.equal(list[0]?.msg, '第 25 条');
    assert.equal(list[list.length - 1]?.msg, `第 ${XIAOMI_DIAG_ENTRY_MAX + 24} 条`);
    mod.xiaomiDiagnostics.flushNow();
  } finally {
    clearStore();
  }
});

/* ------------------------------------------------------------------ */
/* 复制兜底 / 状态码解读                                                */
/* ------------------------------------------------------------------ */

test('两档复制都不可用时也必须带回原文（UI 靠它铺 textarea，不给"按了没反应"）', async () => {
  installStore();
  try {
    // Node 里有 navigator 但没有 clipboard，也没有 document：正好是"兜底全失败"
    const mod = await freshInstance();
    mod.xiaomiDiagnostics.info('diagnostics', '先来一条，保证包不为空');
    const result = await mod.xiaomiDiagnostics.copyBundle();
    assert.equal(result.copied, false);
    assert.equal(result.method, 'none');
    assert.ok(result.text.length > 500, '复制失败也要把整包原文交出去');
    assert.match(result.text, /【环境】/);
    assert.match(result.text, /【GATT】/);
    assert.match(result.error ?? '', /execCommand|clipboard/);
    mod.xiaomiDiagnostics.flushNow();
  } finally {
    clearStore();
  }
});

test('describeStatus：收录的码给解读，未收录的明说不猜，原文始终并排', () => {
  const s133 = describeStatus(133, 'Call not handled: status: 133');
  assert.match(s133, /^状态码 133（/);
  assert.match(s133, /通用失败，含义最宽/);
  assert.match(s133, /原文：Call not handled: status: 133$/);

  assert.match(describeStatus(8), /两种解释都有/);
  assert.match(describeStatus(8), /原文：（插件未给出原文）$/);

  assert.equal(describeStatus(9999, 'some plugin text'), '状态码 9999（未收录，保留原文）｜原文：some plugin text');

  assert.equal(extractStatusCode('Call not handled: status: 133'), 133);
  assert.equal(extractStatusCode('connectDevice failed, code 8'), 8);
  assert.equal(extractStatusCode('133'), 133);
  assert.equal(extractStatusCode('no status here'), null);
});

test('captureError 记进【错误】并把状态码解读并排带上', async () => {
  installStore();
  try {
    const mod = await freshInstance();
    mod.xiaomiDiagnostics.captureError('connect', new Error('Call not handled: status: 133'));
    const bundle: Bundle = mod.xiaomiDiagnostics.buildBundle();
    assert.match(bundle.text, /【错误】/);
    assert.match(bundle.text, /状态码 133（通用失败/);
    assert.match(bundle.text, /最近一次失败：connect/);
    mod.xiaomiDiagnostics.flushNow();
  } finally {
    clearStore();
  }
});
