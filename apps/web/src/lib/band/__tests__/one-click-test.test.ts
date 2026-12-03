/**
 * `one-click-test.ts` 单测（`pnpm --filter @ash/web test` 会带上）。
 *
 * 这里测的是**编排逻辑**，不是协议细节：真机 BLE 在本机跑不了，但"先干什么、等多久、
 * 哪一步失败后后面的步骤该 skip 还是照跑、中止后链路有没有还回去、报告里有没有
 * 泄漏 authkey"全是纯逻辑，用 fake deps 就能钉死。
 *
 * fake 驱动方式是 task-10 明确要求的：`runOneClick(mode, deps)` 的依赖全部注入，
 * 时间用假时钟（`sleep` 直接推进 `now`），所以 15s/120s 的超时路径在 Node 里
 * 毫秒级跑完，既不 sleep 也不加载 Capacitor 插件。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTHKEY_HINT,
  ONE_CLICK_SAVE_DIR_DEFAULT,
  ONE_CLICK_STEP_ORDER,
  abortOneClick,
  buildOneClickReportFilename,
  copyOneClickReport,
  filesystemLikeFromModule,
  getOneClickSaveDir,
  oneClickStore,
  runOneClick,
  saveOneClickReportToPhone,
  saveReportWithFilesystem,
  setOneClickSaveDir,
  type OneClickDepsOverrides,
  type OneClickFilesystemLike,
  type OneClickRelaySnapshot,
  type OneClickStepId,
  type OneClickXiaomiSnapshot,
} from '../one-click-test.ts';
import type { ScannedDevice } from '../phone-relay.ts';
import type { XiaomiScannedDevice } from '../xiaomi-protocol/index.ts';

const HR_UUID = '0000180d-0000-1000-8000-00805f9b34fb';
const PRIVATE_STEPS: OneClickStepId[] = ['privateScan', 'privateConnect', 'auth', 'basic', 'history'];

/** 极简 localStorage 桩：保存目录偏好要能"写进去再读回来" */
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

/* ------------------------------------------------------------------ */
/* fake 世界：两组适配器 + 假时钟 + 假剪贴板                             */
/* ------------------------------------------------------------------ */

interface Calls {
  relayProbe: number;
  relayScan: number;
  relayStopScan: number;
  relayConnect: ScannedDevice[];
  relayDisconnect: number;
  relayStartReporting: number;
  relayStopReporting: number;
  xiaomiProbe: number;
  xiaomiScan: number;
  xiaomiStopScan: number;
  xiaomiConnect: XiaomiScannedDevice[];
  xiaomiDisconnect: number;
  requestToday: number;
  syncHistory: number;
  savePrefs: Array<{ deviceId?: string; deviceName?: string }>;
  fetchLive: number;
  copyTexts: string[];
  /** 每次自动保存到手机的内容与目录（fake 适配器） */
  saveCalls: Array<{ text: string; dir: string }>;
  relayDiag: number;
  xiaomiDiag: number;
  sleeps: number;
}

interface WorldConfig {
  authKeySet: boolean;
  authKey: string | null;
  relayCapability: 'available' | 'unavailable';
  relayReason: string | null;
  xiaomiCapability: 'available' | 'unavailable';
  xiaomiReason: string | null;
  liveOk: boolean;
  liveHr: number | null;
  liveDetail: string | null;
  hrDevices: ScannedDevice[];
  hrNotifying: boolean;
  hrLastHr: number | null;
  xiaomiSavedDeviceId: string | null;
  xiaomiSavedDeviceName: string | null;
  /** 一键测试固定目标 MAC；默认 null = 走"记住的设备 / 扫到的候选"旧路径 */
  xiaomiTargetDeviceId: string | null;
  xiaomiDevices: XiaomiScannedDevice[];
  xiaomiConnectError: string | null;
  authStep: OneClickXiaomiSnapshot['authStep'];
  gattFamily: string;
  basic: { steps: number; calories: number; heartRate?: number } | null;
  syncResults: Array<{ ok: boolean; id: number; error: string | null }>;
  syncError: string | null;
  copyOk: boolean;
  copyError: string | null;
  relayDiagText: string;
  xiaomiDiagText: string;
  relayDiagThrows: boolean;
  xiaomiDiagThrows: boolean;
  /** 数据服务器状态：配置了 base / base 原文 / 是否本地打包壳（离线降级用例用） */
  serverConfigured: boolean;
  serverBase: string;
  localShell: boolean;
  /** fake 的 GATT 摘要：连接失败时步骤 detail 必须带上它（真机 2026-10-17 教训） */
  gattSummaryText: string | null;
  /** 第 n 次 sleep 时自动 abort（测中止路径，不用等真超时） */
  abortAfterSleeps: number | null;
  /**
   * 保存到手机的行为（fake 适配器）：
   * desktop=非原生返回 null；ok=成功；permission-denied=抛 EPERM；generic-fail=返回 ok:false
   */
  saveBehavior: 'desktop' | 'ok' | 'permission-denied' | 'generic-fail';
}

function relayDevice(deviceId = 'AA:BB:CC:DD:EE:FF', name: string | null = 'Mi Band 11'): ScannedDevice {
  return { deviceId, name, rssi: -42, uuids: [HR_UUID] };
}

function xiaomiDevice(deviceId = 'AA:BB:CC:DD:EE:FF', name: string | null = 'Mi Band 11'): XiaomiScannedDevice {
  return { deviceId, name, rssi: -42, uuids: [], xiaomiHint: true };
}

const DEFAULT_CONFIG: WorldConfig = {
  authKeySet: true,
  authKey: null,
  relayCapability: 'available',
  relayReason: null,
  xiaomiCapability: 'available',
  xiaomiReason: null,
  liveOk: true,
  liveHr: 72,
  liveDetail: null,
  hrDevices: [relayDevice()],
  hrNotifying: true,
  hrLastHr: 88,
  xiaomiSavedDeviceId: null,
  xiaomiSavedDeviceName: null,
  xiaomiTargetDeviceId: null,
  xiaomiDevices: [xiaomiDevice()],
  xiaomiConnectError: null,
  authStep: 3,
  gattFamily: 'fee0',
  basic: { steps: 4200, calories: 186, heartRate: 72 },
  syncResults: [
    { ok: true, id: 41, error: null },
    { ok: true, id: 50, error: null },
  ],
  syncError: null,
  copyOk: true,
  copyError: null,
  relayDiagText: '【手机中继诊断包】订阅 0x2A37 · framesReceived=12 · 已上报 5 条',
  xiaomiDiagText: '【私有协议诊断包】family=fee0 · 认证 3/3 · ch1=8 ch5=6（含 capture.jsonl）',
  relayDiagThrows: false,
  xiaomiDiagThrows: false,
  // 默认：像网页端一样配了服务器（现有用例大多需要 env 探测服务器）
  serverConfigured: true,
  serverBase: 'http://192.168.1.5:3100',
  localShell: false,
  gattSummaryText:
    'fee0 家族 service=0000fee0-0000-1000-8000-00805f9b34fb ' +
    'write=0000ff01-0000-1000-8000-00805f9b34fb notify=0000ff0c-0000-1000-8000-00805f9b34fb',
  abortAfterSleeps: null,
  saveBehavior: 'desktop',
};

interface FakeWorld {
  cfg: WorldConfig;
  calls: Calls;
  deps: OneClickDepsOverrides;
  relayState: OneClickRelaySnapshot;
  xiaomiState: OneClickXiaomiSnapshot;
  clock: () => number;
}

function makeWorld(overrides: Partial<WorldConfig> = {}): FakeWorld {
  const cfg: WorldConfig = { ...DEFAULT_CONFIG, ...overrides };
  let clock = 1_700_000_000_000;

  const calls: Calls = {
    relayProbe: 0,
    relayScan: 0,
    relayStopScan: 0,
    relayConnect: [],
    relayDisconnect: 0,
    relayStartReporting: 0,
    relayStopReporting: 0,
    xiaomiProbe: 0,
    xiaomiScan: 0,
    xiaomiStopScan: 0,
    xiaomiConnect: [],
    xiaomiDisconnect: 0,
    requestToday: 0,
    syncHistory: 0,
    savePrefs: [],
    fetchLive: 0,
    copyTexts: [],
    saveCalls: [],
    relayDiag: 0,
    xiaomiDiag: 0,
    sleeps: 0,
  };

  const relayState: OneClickRelaySnapshot = {
    capability: cfg.relayCapability,
    capabilityReason: cfg.relayReason,
    scanning: false,
    devices: [],
    deviceId: null,
    notifying: false,
    lastHr: null,
  };

  const xiaomiState: OneClickXiaomiSnapshot = {
    capability: cfg.xiaomiCapability,
    capabilityReason: cfg.xiaomiReason,
    scanning: false,
    devices: [],
    device: null,
    state: 'idle',
    authStep: 0,
    lastHr: null,
    lastBasic: null,
    sync: { running: false, results: [], error: null },
    prefs: {
      authKeySet: cfg.authKeySet,
      ...(cfg.xiaomiSavedDeviceId ? { deviceId: cfg.xiaomiSavedDeviceId } : {}),
      ...(cfg.xiaomiSavedDeviceName ? { deviceName: cfg.xiaomiSavedDeviceName } : {}),
    },
    error: null,
    gatt: null,
  };

  const deps: OneClickDepsOverrides = {
    relay: {
      probeCapability: async () => {
        calls.relayProbe += 1;
        return relayState.capability;
      },
      loadPrefsIntoStore: () => ({}),
      startScan: async () => {
        calls.relayScan += 1;
        relayState.devices = cfg.hrDevices;
        relayState.scanning = false;
      },
      stopScan: async () => {
        calls.relayStopScan += 1;
        relayState.scanning = false;
      },
      connectDevice: async (device) => {
        calls.relayConnect.push(device);
        relayState.deviceId = device.deviceId;
        relayState.notifying = cfg.hrNotifying;
      },
      disconnectDevice: async () => {
        calls.relayDisconnect += 1;
        relayState.notifying = false;
        relayState.lastHr = null;
        relayState.deviceId = null;
      },
      startReporting: async () => {
        calls.relayStartReporting += 1;
        relayState.lastHr = cfg.hrLastHr;
      },
      stopReporting: async () => {
        calls.relayStopReporting += 1;
      },
      getState: () => relayState,
      hrServiceUuid: HR_UUID,
      buildDiagnostics: () => {
        calls.relayDiag += 1;
        if (cfg.relayDiagThrows) throw new Error('relay diag boom');
        return { text: cfg.relayDiagText };
      },
    },
    xiaomi: {
      probeCapability: async () => {
        calls.xiaomiProbe += 1;
        return xiaomiState.capability;
      },
      loadPrefsIntoStore: () => ({}),
      startScan: async () => {
        calls.xiaomiScan += 1;
        xiaomiState.devices = cfg.xiaomiDevices;
        xiaomiState.scanning = false;
      },
      stopScan: async () => {
        calls.xiaomiStopScan += 1;
        xiaomiState.scanning = false;
      },
      connectDevice: async (device) => {
        calls.xiaomiConnect.push(device);
        xiaomiState.device = device;
        if (cfg.xiaomiConnectError) {
          xiaomiState.state = 'error';
          xiaomiState.error = cfg.xiaomiConnectError;
          return;
        }
        xiaomiState.state = 'ready';
        xiaomiState.authStep = cfg.authStep;
        xiaomiState.gatt = { family: cfg.gattFamily };
        xiaomiState.lastBasic = cfg.basic;
        xiaomiState.lastHr = cfg.basic?.heartRate ?? null;
        xiaomiState.sync = { running: false, results: cfg.syncResults, error: cfg.syncError };
      },
      disconnect: async () => {
        calls.xiaomiDisconnect += 1;
        xiaomiState.state = 'closed';
      },
      requestToday: async () => {
        calls.requestToday += 1;
        xiaomiState.lastBasic = cfg.basic;
        xiaomiState.lastHr = cfg.basic?.heartRate ?? xiaomiState.lastHr;
      },
      syncHistory: async () => {
        calls.syncHistory += 1;
        xiaomiState.sync = { running: false, results: cfg.syncResults, error: cfg.syncError };
      },
      savePrefs: (patch) => {
        calls.savePrefs.push(patch);
        xiaomiState.prefs = {
          ...xiaomiState.prefs,
          ...patch,
          authKeySet: cfg.authKeySet,
        };
      },
      getState: () => xiaomiState,
      buildDiagnostics: () => {
        calls.xiaomiDiag += 1;
        if (cfg.xiaomiDiagThrows) throw new Error('xiaomi diag boom');
        return { text: cfg.xiaomiDiagText };
      },
      readAuthKey: () => cfg.authKey,
      targetDeviceId: cfg.xiaomiTargetDeviceId,
      gattSummary: () => cfg.gattSummaryText,
    },
    fetchLive: async () => {
      calls.fetchLive += 1;
      return { ok: cfg.liveOk, hr: cfg.liveHr, detail: cfg.liveDetail ?? undefined };
    },
    server: {
      hasServer: () => cfg.serverConfigured,
      base: () => cfg.serverBase,
      isLocalShell: () => cfg.localShell,
    },
    now: () => clock,
    sleep: async (ms) => {
      calls.sleeps += 1;
      clock += ms;
      if (cfg.abortAfterSleeps != null && calls.sleeps >= cfg.abortAfterSleeps) abortOneClick();
    },
    copyText: async (text) => {
      calls.copyTexts.push(text);
      return cfg.copyOk
        ? { copied: true, method: 'clipboard' as const }
        : { copied: false, method: 'none' as const, error: cfg.copyError ?? '剪贴板不可用' };
    },
    saveReport: async (text, dir) => {
      calls.saveCalls.push({ text, dir });
      if (cfg.saveBehavior === 'desktop') return null;
      if (cfg.saveBehavior === 'permission-denied') {
        throw new Error('Permission denied: EPERM (operation not permitted)');
      }
      if (cfg.saveBehavior === 'generic-fail') {
        return { ok: false, dir, error: '存储空间不足' };
      }
      return { ok: true, path: `${dir}/一键测试报告-20231115-061320.txt`, dir };
    },
    env: () => ({
      platform: 'capacitor' as const,
      ua: 'FakeUA/1.0 (Android 15)',
      href: 'http://192.168.1.5:3100/band',
    }),
  };

  return { cfg, calls, deps, relayState, xiaomiState, clock: () => clock };
}

/* ------------------------------------------------------------------ */
/* 断言小工具                                                          */
/* ------------------------------------------------------------------ */

function snap() {
  return oneClickStore.get();
}

function step(id: OneClickStepId) {
  const found = snap().steps.find((entry) => entry.id === id);
  assert.ok(found, `步骤 ${id} 应存在`);
  return found;
}

/* ------------------------------------------------------------------ */
/* 全通过与模式                                                        */
/* ------------------------------------------------------------------ */

test('全通过：8 步全 ok、报告齐全并自动复制、清理链路', async () => {
  const world = makeWorld();
  await runOneClick('all', world.deps);

  const state = snap();
  assert.equal(state.running, false);
  assert.equal(state.currentStep, null);
  assert.ok(state.startedAt != null && state.endedAt != null);
  assert.equal(state.steps.length, ONE_CLICK_STEP_ORDER.length);
  assert.deepEqual(state.steps.map((entry) => entry.id), ONE_CLICK_STEP_ORDER);
  assert.deepEqual(
    state.steps.map((entry) => entry.status),
    ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok'],
  );
  assert.deepEqual(state.summary, { ok: 8, fail: 0, skip: 0 });

  assert.ok(state.report, '全通过必须有报告');
  const text = state.report!.text;
  assert.match(text, /^====== 一键测试报告 ======/);
  assert.match(text, /模式：全测/);
  assert.match(text, /总耗时：[\d.]+ 秒/);
  assert.match(text, /平台：capacitor/);
  assert.match(text, /authkey 已保存：是/);
  assert.match(text, /数据服务器：已配置 http:\/\/192\.168\.1\.5:3100/);
  assert.match(text, /步骤：① 环境检查 ok\([\d.]+s\) ② 心率广播 ok/);
  assert.match(text, /失败\/跳过原因汇总：\n {2}（无）/);
  assert.match(text, /---- 诊断包 A：手机中继 ----/);
  assert.match(text, /---- 诊断包 B：私有协议 ----/);

  // 自动复制走注入的 copyText，且复制成功
  assert.equal(state.report!.copied, true);
  assert.equal(state.report!.method, 'clipboard');
  assert.equal(world.calls.copyTexts.length, 1);
  assert.equal(world.calls.copyTexts[0], text);

  // 结束清理：私有会话断开 + relay 断开（链路还回去）
  assert.equal(world.calls.xiaomiDisconnect, 1);
  assert.ok(world.calls.relayDisconnect >= 1);
  assert.ok(world.calls.relayStopReporting >= 1);
});

test('仅心率广播模式：私有协议 5 步 skip 且说明原因，报告模式正确', async () => {
  const world = makeWorld();
  await runOneClick('hr', world.deps);

  const state = snap();
  assert.equal(step('env').status, 'ok');
  assert.equal(step('hr').status, 'ok');
  for (const id of PRIVATE_STEPS) {
    assert.equal(step(id).status, 'skip');
    assert.match(step(id).detail ?? '', /仅心率广播模式/);
  }
  assert.equal(step('report').status, 'ok');
  assert.match(state.report!.text, /模式：仅心率广播/);
  // 只测心率时不该碰私有协议会话
  assert.equal(world.calls.xiaomiConnect.length, 0);
  assert.equal(world.calls.xiaomiDisconnect, 0);
  assert.equal(state.summary?.skip, 5);
});

test('仅私有协议模式：心率广播 skip，私有协议正常跑', async () => {
  const world = makeWorld();
  await runOneClick('private', world.deps);

  assert.equal(step('hr').status, 'skip');
  assert.match(step('hr').detail ?? '', /仅私有协议模式/);
  assert.equal(step('privateScan').status, 'ok');
  assert.equal(step('privateConnect').status, 'ok');
  assert.equal(step('auth').status, 'ok');
  assert.equal(step('basic').status, 'ok');
  assert.equal(step('history').status, 'ok');
  assert.equal(world.calls.relayConnect.length, 0);
  assert.equal(snap().summary?.skip, 1);
});

/* ------------------------------------------------------------------ */
/* 失败路径                                                            */
/* ------------------------------------------------------------------ */

test('无 authkey（全测）：env fail + 私有步骤 skip，但心率广播照跑且报告仍有 A 段', async () => {
  const world = makeWorld({ authKeySet: false, authKey: null });
  await runOneClick('all', world.deps);

  const state = snap();
  assert.equal(step('env').status, 'fail');
  assert.match(step('env').detail ?? '', new RegExp(AUTHKEY_HINT));
  assert.equal(step('hr').status, 'ok', '缺 authkey 不该影响心率广播');
  for (const id of PRIVATE_STEPS) {
    assert.equal(step(id).status, 'skip');
    assert.match(step(id).detail ?? '', /authkey/);
  }
  assert.equal(step('report').status, 'ok');
  assert.ok(state.report);
  assert.match(state.report!.text, /诊断包 A：手机中继/);
  assert.match(state.report!.text, /诊断包 B：私有协议/);
  assert.match(state.report!.text, /authkey 已保存：否/);
  assert.ok((state.summary?.fail ?? 0) >= 1);
  assert.ok((state.summary?.skip ?? 0) >= 5);
  // 没 authkey 时不该尝试连接私有协议
  assert.equal(world.calls.xiaomiConnect.length, 0);
});

test('桌面浏览器（BLE 不可用）：env fail，心率与私有都 skip，报告带「需在 App 内」', async () => {
  const world = makeWorld({
    relayCapability: 'unavailable',
    relayReason: '需在 App 内：桌面浏览器没有 BLE，请用出包后的 Android App 打开',
    xiaomiCapability: 'unavailable',
    xiaomiReason: '需在 App 内：桌面浏览器没有 BLE，请用出包后的 Android App 打开',
  });
  await runOneClick('all', world.deps);

  const state = snap();
  assert.equal(step('env').status, 'fail');
  assert.match(step('env').detail ?? '', /需在 App 内/);
  assert.equal(step('hr').status, 'skip');
  assert.match(step('hr').detail ?? '', /不可用/);
  assert.equal(step('privateScan').status, 'skip');
  assert.match(step('privateScan').detail ?? '', /不可用/);
  assert.ok(state.report);
  assert.match(state.report!.text, /需在 App 内/);
  assert.equal(world.calls.relayConnect.length, 0);
});

test('数据服务器不可达：env fail 但流程继续（报告仍生成）', async () => {
  const world = makeWorld({ liveOk: false, liveDetail: 'HTTP 502' });
  await runOneClick('hr', world.deps);

  assert.equal(step('env').status, 'fail');
  assert.match(step('env').detail ?? '', /数据服务器不可达：HTTP 502/);
  assert.equal(step('hr').status, 'ok');
  assert.match(snap().report!.text, /数据服务器：已配置 http:\/\/192\.168\.1\.5:3100/);
});

test('心率广播扫描 15s 没设备：fail + 可执行提示，前面的 env 不受影响', async () => {
  const world = makeWorld({ hrDevices: [] });
  await runOneClick('hr', world.deps);

  const state = snap();
  assert.equal(step('env').status, 'ok');
  assert.equal(step('hr').status, 'fail');
  assert.match(step('hr').detail ?? '', /没扫到/);
  assert.match(step('hr').detail ?? '', /心率广播/);
  assert.equal(step('report').status, 'ok');
  assert.ok(state.report);
  assert.equal(world.calls.relayConnect.length, 0);
});

test('私有协议扫描 15s 没设备：fail，后续私有步骤 skip（含"上一步未通过"）', async () => {
  const world = makeWorld({ xiaomiSavedDeviceId: null, xiaomiDevices: [] });
  await runOneClick('private', world.deps);

  const state = snap();
  assert.equal(step('env').status, 'ok');
  assert.equal(step('privateScan').status, 'fail');
  assert.match(step('privateScan').detail ?? '', /没扫到/);
  for (const id of ['privateConnect', 'auth', 'basic', 'history'] as OneClickStepId[]) {
    assert.equal(step(id).status, 'skip');
  }
  assert.match(step('privateConnect').detail ?? '', /上一步/);
  assert.ok(state.report);
  assert.equal(world.calls.xiaomiConnect.length, 0);
});

test('私有协议扫到多台像手环的设备且没记住设备：不猜，fail 并列出候选（真机连错设备的教训）', async () => {
  const world = makeWorld({
    xiaomiSavedDeviceId: null,
    xiaomiDevices: [
      xiaomiDevice('EE:F7:4B:77:F2:93', 'Xiaomi Smart Band 7 F293'),
      xiaomiDevice('DF:DB:36:46:16:0E', 'Xiaomi Smart Band 11 EA42'),
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'fail');
  assert.match(step('privateScan').detail ?? '', /2 台像手环/);
  assert.match(step('privateScan').detail ?? '', /Xiaomi Smart Band 11 EA42/);
  assert.match(step('privateScan').detail ?? '', /DF:DB:36:46:16:0E/);
  assert.equal(step('privateConnect').status, 'skip');
  // 绝不能"猜一台就开连"：这里一次连接都不该发起
  assert.equal(world.calls.xiaomiConnect.length, 0);
});

test('一键测试固定目标：目标是手环 11 时，即使扫到更近的手环 7 也只连目标', async () => {
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    // 上次连错的手环 7 还记在本机偏好里，也必须让位给固定目标
    xiaomiSavedDeviceId: 'EE:F7:4B:77:F2:93',
    xiaomiSavedDeviceName: 'Xiaomi Smart Band 7 F293',
    xiaomiDevices: [
      { deviceId: 'EE:F7:4B:77:F2:93', name: 'Xiaomi Smart Band 7 F293', rssi: -40, uuids: [], xiaomiHint: true },
      { deviceId: 'DF:DB:36:46:16:0E', name: 'Xiaomi Smart Band 11 EA42', rssi: -70, uuids: [], xiaomiHint: false },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'ok');
  assert.match(step('privateScan').detail ?? '', /目标手环/);
  assert.equal(world.calls.xiaomiConnect.length, 1);
  assert.equal(world.calls.xiaomiConnect[0]!.deviceId, 'DF:DB:36:46:16:0E');
});

test('一键测试固定目标：MAC 变了（手环重启/重绑）也能按名字认出目标', async () => {
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: 'EE:F7:4B:77:F2:93', name: 'Xiaomi Smart Band 7 F293', rssi: -40, uuids: [], xiaomiHint: true },
      // 目标手环换了蓝牙地址（随机静态地址重启后会重新生成），名字没变
      { deviceId: '11:22:33:44:55:66', name: 'Xiaomi Smart Band 11 EA42', rssi: -66, uuids: [], xiaomiHint: false },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'ok');
  assert.match(step('privateScan').detail ?? '', /按名字认到/);
  assert.equal(world.calls.xiaomiConnect.length, 1);
  assert.equal(world.calls.xiaomiConnect[0]!.deviceId, '11:22:33:44:55:66');
});

test('一键测试固定目标：身份地址 74:FB:17:98:EA:42（解绑/未绑定态广播的地址）也认作目标', async () => {
  // 2026-10-18 真机：手环「关于」页的身份地址是 74:FB:17:98:EA:42，解绑后广播的就是它；
  // 早先记录的 DF:DB:36:46:16:0E 是随机静态地址（重启/解绑/重绑会重新生成）。
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: 'EE:F7:4B:77:F2:93', name: 'Xiaomi Smart Band 7 F293', rssi: -40, uuids: [], xiaomiHint: true },
      { deviceId: '74:FB:17:98:EA:42', name: 'Xiaomi Smart Band 11 EA42', rssi: -36, uuids: [], xiaomiHint: false },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'ok');
  assert.equal(world.calls.xiaomiConnect.length, 1);
  assert.equal(world.calls.xiaomiConnect[0]!.deviceId, '74:FB:17:98:EA:42');
});

test('一键测试固定目标：名字只到型号（Xiaomi Smart Band 11）也认（后缀可能变）', async () => {
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: 'AA:BB:CC:DD:EE:FF', name: 'Xiaomi Smart Band 11', rssi: -50, uuids: [], xiaomiHint: false },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'ok');
  assert.equal(world.calls.xiaomiConnect.length, 1);
  assert.equal(world.calls.xiaomiConnect[0]!.deviceId, 'AA:BB:CC:DD:EE:FF');
});

test('一键测试固定目标：旁边有两只手环 11（都不是已知地址）时不猜，列出候选并零连接', async () => {
  // 注意：若其中一台命中**身份地址**，那属于"确认到目标"，不该走这条分支——
  // 所以这里两台都用未知地址，只靠名字/型号命中多台。
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: '11:22:33:44:55:66', name: 'Xiaomi Smart Band 11 AB12', rssi: -36, uuids: [], xiaomiHint: false },
      { deviceId: '11:AA:BB:CC:DD:EE', name: 'Xiaomi Smart Band 11 CD34', rssi: -70, uuids: [], xiaomiHint: false },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'fail');
  assert.match(step('privateScan').detail ?? '', /无法确定要测哪台/);
  // 一手环 11 是"同款"，不能再拿 RSSI 猜
  assert.equal(world.calls.xiaomiConnect.length, 0);
});

test('一键测试固定目标：扫不到时失败文案要给出"已绑定不广播"的可执行指引与扫到的清单', async () => {
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: 'EE:F7:4B:77:F2:93', name: 'Xiaomi Smart Band 7 F293', rssi: -40, uuids: [], xiaomiHint: true },
    ],
  });
  await runOneClick('private', world.deps);

  const detail = step('privateScan').detail ?? '';
  assert.equal(step('privateScan').status, 'fail');
  assert.match(detail, /已绑定/);
  assert.match(detail, /Share HR/);
  // 扫到的设备清单要进 detail（否则报告里看不出"到底扫到了什么"）
  assert.match(detail, /Xiaomi Smart Band 7 F293/);
});

test('一键测试固定目标：扫不到目标手环 → fail 且绝不改连别的设备', async () => {
  const world = makeWorld({
    xiaomiTargetDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiDevices: [
      { deviceId: 'EE:F7:4B:77:F2:93', name: 'Xiaomi Smart Band 7 F293', rssi: -40, uuids: [], xiaomiHint: true },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'fail');
  assert.match(step('privateScan').detail ?? '', /没扫到一键测试的目标手环/);
  assert.match(step('privateScan').detail ?? '', /DF:DB:36:46:16:0E/);
  assert.equal(step('privateConnect').status, 'skip');
  assert.equal(world.calls.xiaomiConnect.length, 0);
});

test('连接后进入 error：privateConnect fail（detail 含强制停止小米运动健康），后续 skip', async () => {
  const world = makeWorld({
    xiaomiSavedDeviceId: 'AA:BB:CC:DD:EE:FF',
    xiaomiSavedDeviceName: 'Mi Band 11',
    xiaomiConnectError:
      '认证失败：手环 10 秒内没有完成认证；先强制停止小米运动健康（它会在后台占用/抢连手环）',
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateScan').status, 'ok');
  assert.match(step('privateScan').detail ?? '', /已记住|跳过扫描/);
  assert.equal(step('privateConnect').status, 'fail');
  assert.match(step('privateConnect').detail ?? '', /强制停止小米运动健康/);
  for (const id of ['auth', 'basic', 'history'] as OneClickStepId[]) {
    assert.equal(step(id).status, 'skip');
  }
  // 失败也要断开（清理链路）
  assert.ok(world.calls.xiaomiDisconnect >= 1);
});

test('认证未完成（authStep<3）：auth fail，basic/history skip', async () => {
  const world = makeWorld({ authStep: 2, xiaomiSavedDeviceId: 'AA:BB:CC:DD:EE:FF' });
  await runOneClick('private', world.deps);

  assert.equal(step('privateConnect').status, 'ok');
  assert.equal(step('auth').status, 'fail');
  assert.match(step('auth').detail ?? '', /认证未完成（进度 2\/3）/);
  assert.equal(step('basic').status, 'skip');
  assert.equal(step('history').status, 'skip');
});

test('历史 0 条：history fail（带 sync.error 或"没有历史数据"），报告仍生成', async () => {
  const world = makeWorld({
    xiaomiSavedDeviceId: 'AA:BB:CC:DD:EE:FF',
    syncResults: [],
    syncError: '设备今天没有历史数据',
  });
  await runOneClick('private', world.deps);

  assert.equal(step('basic').status, 'ok');
  assert.equal(step('history').status, 'fail');
  assert.match(step('history').detail ?? '', /设备今天没有历史数据/);
  assert.equal(step('report').status, 'ok');
  assert.ok(snap().report);
});

test('历史部分失败：history 仍 ok，detail 标注成功/失败条数', async () => {
  const world = makeWorld({
    xiaomiSavedDeviceId: 'AA:BB:CC:DD:EE:FF',
    syncResults: [
      { ok: true, id: 41, error: null },
      { ok: false, id: 50, error: '手环 1200ms 内没有应答' },
    ],
  });
  await runOneClick('private', world.deps);

  assert.equal(step('history').status, 'ok');
  assert.match(step('history').detail ?? '', /成功 1 条 \/ 失败 1 条/);
  assert.equal(snap().summary?.fail, 0);
});

/* ------------------------------------------------------------------ */
/* 中止                                                                */
/* ------------------------------------------------------------------ */

test('中止：等待中的步骤收成 skip、剩余步骤不执行、仍出报告并断开链路', async () => {
  // 心率广播扫不到设备 → 一直等；第 3 次轮询时用户点中止
  const world = makeWorld({ hrDevices: [], abortAfterSleeps: 3 });
  await runOneClick('all', world.deps);

  const state = snap();
  assert.equal(state.running, false);
  assert.equal(state.currentStep, null);
  assert.ok(state.steps.every((entry) => entry.status !== 'pending' && entry.status !== 'running'));
  assert.equal(step('hr').status, 'skip');
  assert.match(step('hr').detail ?? '', /中止/);
  for (const id of PRIVATE_STEPS) {
    assert.equal(step(id).status, 'skip');
    assert.match(step(id).detail ?? '', /中止/);
  }
  assert.ok(state.report, '中止也要生成报告（说明测到哪一步）');
  assert.match(state.report!.text, /====== 一键测试报告 ======/);
  assert.ok((state.summary?.skip ?? 0) >= 1);
  // 链路要还回去
  assert.ok(world.calls.relayDisconnect >= 1);
  assert.ok(world.calls.xiaomiDisconnect >= 1);
});

test('中止后再次开跑：abort 标记清零，能完整跑完', async () => {
  const first = makeWorld({ hrDevices: [], abortAfterSleeps: 2 });
  await runOneClick('all', first.deps);
  assert.equal(snap().running, false);

  const second = makeWorld();
  await runOneClick('all', second.deps);
  assert.deepEqual(snap().steps.map((entry) => entry.status), [
    'ok',
    'ok',
    'ok',
    'ok',
    'ok',
    'ok',
    'ok',
    'ok',
  ]);
});

/* ------------------------------------------------------------------ */
/* 报告脱敏与降级                                                       */
/* ------------------------------------------------------------------ */

test('报告不含 authkey（含大小写变形 / 诊断段里的泄漏），且三段标题齐全', async () => {
  const FAKE_KEY = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';
  const world = makeWorld({
    authKey: FAKE_KEY,
    xiaomiDiagText: `【私有协议诊断包】capture.jsonl {"t":1,"hex":"${FAKE_KEY.toLowerCase()}"}`,
    relayDiagText: `【手机中继诊断包】有日志误写了 authkey=${FAKE_KEY}`,
  });
  await runOneClick('all', world.deps);

  const report = snap().report;
  assert.ok(report);
  for (const text of [report!.text, ...world.calls.copyTexts]) {
    assert.ok(!text.toLowerCase().includes(FAKE_KEY.toLowerCase()), '报告/复制的文本都不许出现 authkey 明文');
  }
  assert.match(report!.text, /authkey 已保存：是（永不输出明文）/);
  assert.match(report!.text, /\[authkey\]/);
  assert.match(report!.text, /====== 一键测试报告 ======/);
  assert.match(report!.text, /诊断包 A：手机中继/);
  assert.match(report!.text, /诊断包 B：私有协议/);
});

test('诊断包生成失败：写「（未生成，原因：…）」而不是省略', async () => {
  const world = makeWorld({ relayDiagThrows: true });
  await runOneClick('private', world.deps);

  const text = snap().report!.text;
  assert.match(text, /---- 诊断包 A：手机中继 ----\n（未生成，原因：relay diag boom）/);
  assert.match(text, /---- 诊断包 B：私有协议 ----/);
  assert.equal(step('report').status, 'ok');
});

test('复制失败：report.copied=false / method=none / error 保留，报告步骤仍 ok', async () => {
  const world = makeWorld({ copyOk: false, copyError: '剪贴板不可用（非安全上下文）' });
  await runOneClick('hr', world.deps);

  const report = snap().report;
  assert.ok(report);
  assert.equal(report!.copied, false);
  assert.equal(report!.method, 'none');
  assert.match(report!.error ?? '', /剪贴板不可用/);
  assert.equal(step('report').status, 'ok');
  assert.match(step('report').detail ?? '', /复制失败/);
});

/* ------------------------------------------------------------------ */
/* copyOneClickReport                                                  */
/* ------------------------------------------------------------------ */

test('copyOneClickReport：没有报告时返回可读错误；跑完后重新复制会更新快照', async () => {
  // 用独立模块实例：避免同文件前面的用例已经生成过报告
  const fresh = await import(`../one-click-test.ts?run=${Math.random().toString(36).slice(2)}`);
  assert.equal(fresh.oneClickStore.get().report, null);
  const empty = await fresh.copyOneClickReport();
  assert.equal(empty.copied, false);
  assert.equal(empty.method, 'none');
  assert.match(empty.error ?? '', /先点/);

  const world = makeWorld({ copyOk: false, copyError: '第一次被浏览器拦' });
  await fresh.runOneClick('hr', world.deps);
  assert.equal(fresh.oneClickStore.get().report?.copied, false);

  const updated = await fresh.copyOneClickReport({
    copyText: async () => ({ copied: true, method: 'execCommand' as const }),
  });
  assert.equal(updated.copied, true);
  assert.equal(updated.method, 'execCommand');
  assert.equal(fresh.oneClickStore.get().report?.copied, true);
  assert.equal(fresh.oneClickStore.get().report?.method, 'execCommand');
});

/* ------------------------------------------------------------------ */
/* 保存到手机（task-12）                                                */
/* ------------------------------------------------------------------ */

test('原生保存成功：saved.ok=true、path 含目录与「一键测试报告-」、report 步骤 detail 带路径', async () => {
  const world = makeWorld({ saveBehavior: 'ok' });
  await runOneClick('all', world.deps);

  const state = snap();
  const report = state.report!;
  assert.ok(report.saved, '原生 App 内必须有 saved 结果');
  assert.equal(report.saved!.ok, true);
  assert.equal(report.saved!.dir, ONE_CLICK_SAVE_DIR_DEFAULT);
  assert.match(report.saved!.path ?? '', /^酒店\/测试数据\/一键测试报告-\d{8}-\d{6}\.txt$/);
  assert.equal(report.saveDir, ONE_CLICK_SAVE_DIR_DEFAULT);
  assert.equal(state.saveDir, ONE_CLICK_SAVE_DIR_DEFAULT);

  // fake 适配器拿到的正文就是报告正文、目录就是当前生效目录
  assert.equal(world.calls.saveCalls.length, 1);
  assert.equal(world.calls.saveCalls[0]!.text, report.text);
  assert.equal(world.calls.saveCalls[0]!.dir, ONE_CLICK_SAVE_DIR_DEFAULT);

  assert.equal(step('report').status, 'ok');
  assert.match(step('report').detail ?? '', /已保存到手机：/);
  assert.ok(state.log.some((line) => line.includes('报告已保存到手机')));
});

test('保存抛权限错（EPERM）：report 步骤仍 ok，saved.ok=false 且 error 带「所有文件访问权限」指引', async () => {
  const world = makeWorld({ saveBehavior: 'permission-denied' });
  await runOneClick('hr', world.deps);

  const state = snap();
  const saved = state.report!.saved;
  assert.ok(saved, 'App 内失败也要给对象');
  assert.equal(saved!.ok, false);
  assert.match(saved!.error ?? '', /保存到手机失败/);
  assert.match(saved!.error ?? '', /所有文件访问权限/);
  assert.match(saved!.error ?? '', /OriginOS/);

  // 保存失败不改变步骤状态与 summary
  assert.equal(step('report').status, 'ok');
  assert.equal(state.summary?.fail, 0);
  assert.match(step('report').detail ?? '', /保存失败：/);
  // 报告本身仍然完整、复制结果不受影响
  assert.ok(state.report!.text.length > 500);
  assert.equal(state.report!.copied, true);
});

test('桌面（非原生）：saved=null、saveDir 仍给默认值、detail 说明不落盘', async () => {
  const world = makeWorld({ saveBehavior: 'desktop' });
  await runOneClick('hr', world.deps);

  const report = snap().report!;
  assert.equal(report.saved, null);
  assert.equal(report.saveDir, ONE_CLICK_SAVE_DIR_DEFAULT);
  assert.equal(snap().saveDir, ONE_CLICK_SAVE_DIR_DEFAULT);
  assert.match(step('report').detail ?? '', /非原生平台未保存到手机/);
});

test('get/setOneClickSaveDir 归一化：去斜杠、拒绝 ../、空回默认、写回 localStorage', () => {
  const map = installStore();
  try {
    assert.equal(getOneClickSaveDir(), ONE_CLICK_SAVE_DIR_DEFAULT);
    assert.equal(setOneClickSaveDir('/酒店/测试数据/'), '酒店/测试数据');
    assert.equal(getOneClickSaveDir(), '酒店/测试数据');
    assert.equal(oneClickStore.get().saveDir, '酒店/测试数据');
    assert.equal(map.get('ash.band.oneclick.saveDir'), '酒店/测试数据');

    assert.equal(setOneClickSaveDir('../evil'), 'evil');
    assert.equal(getOneClickSaveDir(), 'evil');
    assert.equal(setOneClickSaveDir('a//b/../c'), 'a/b/c');
    assert.equal(setOneClickSaveDir('   '), ONE_CLICK_SAVE_DIR_DEFAULT);
    assert.equal(getOneClickSaveDir(), ONE_CLICK_SAVE_DIR_DEFAULT);
  } finally {
    clearStore();
  }
  // localStorage 不可用（隐私模式/非浏览器）也不抛，回默认
  clearStore();
  assert.equal(getOneClickSaveDir(), ONE_CLICK_SAVE_DIR_DEFAULT);
  assert.equal(setOneClickSaveDir('酒店/测试数据'), '酒店/测试数据');
});

test('报告文件名格式：一键测试报告-YYYYMMDD-HHmmss.txt', () => {
  assert.match(buildOneClickReportFilename(Date.now()), /^一键测试报告-\d{8}-\d{6}\.txt$/);
});

test('报告与 saved 文本都不含 authkey（诊断段泄漏也会被洗掉）', async () => {
  const FAKE_KEY = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';
  const world = makeWorld({
    saveBehavior: 'ok',
    authKey: FAKE_KEY,
    xiaomiDiagText: `【私有协议诊断包】capture.jsonl {"hex":"${FAKE_KEY.toLowerCase()}"}`,
  });
  await runOneClick('all', world.deps);

  const report = snap().report!;
  const savedJson = JSON.stringify(report.saved);
  const bodies = [
    report.text,
    savedJson,
    ...world.calls.copyTexts,
    ...world.calls.saveCalls.map((call) => call.text),
  ];
  for (const text of bodies) {
    assert.ok(!text.toLowerCase().includes(FAKE_KEY.toLowerCase()), '报告/saved/复制/保存的文本都不许含 authkey');
  }
  assert.match(report.text, /\[authkey\]/);
});

test('saveOneClickReportToPhone：无报告给可读错误；有报告时保存结果同步进 snapshot', async () => {
  const fresh = await import(`../one-click-test.ts?run=${Math.random().toString(36).slice(2)}`);
  installStore();
  try {
    const empty = await fresh.saveOneClickReportToPhone();
    assert.ok(empty);
    assert.equal(empty!.ok, false);
    assert.match(empty!.error ?? '', /还没有报告/);

    // 权限抛错 → 人话 + 「所有文件访问权限」指引
    const denied = await fresh.saveOneClickReportToPhone('报告正文', {
      saveReport: async () => {
        throw new Error('EACCES: Permission denied');
      },
    });
    assert.equal(denied!.ok, false);
    assert.match(denied!.error ?? '', /所有文件访问权限/);

    // 跑一轮（桌面：saved=null），再用独立入口保存：snapshot.report.saved 要被更新
    const world = makeWorld({ saveBehavior: 'desktop' });
    await fresh.runOneClick('hr', world.deps);
    assert.equal(fresh.oneClickStore.get().report?.saved, null);

    const saved = await fresh.saveOneClickReportToPhone(undefined, {
      saveReport: async (_text: string, dir: string) => ({ ok: true, path: `${dir}/manual.txt`, dir }),
    });
    assert.equal(saved!.ok, true);
    assert.match(saved!.path ?? '', /manual\.txt$/);
    assert.equal(fresh.oneClickStore.get().report?.saved?.ok, true);
    assert.equal(fresh.oneClickStore.get().report?.saved?.path?.endsWith('manual.txt'), true);
  } finally {
    clearStore();
  }
});

/* ------------------------------------------------------------------ */
/* 离线模式（task-19：本地打包 APK 没有同源 /api）                      */
/* ------------------------------------------------------------------ */

test('离线模式（本地壳 + 未配置服务器）：env 不 fail、detail 含「离线模式」、不探测服务器', async () => {
  const world = makeWorld({ serverConfigured: false, serverBase: '', localShell: true });
  await runOneClick('all', world.deps);

  const state = snap();
  // env 仍 ok：本地壳没配后端是合法状态，不能把"没配置"包装成"坏了"
  assert.equal(step('env').status, 'ok');
  assert.match(step('env').detail ?? '', /离线模式：未配置数据服务器（只做本机测试）/);
  assert.equal(state.summary?.fail, 0);
  // 不发任何服务器探测请求
  assert.equal(world.calls.fetchLive, 0, '离线模式不该探测数据服务器');
  // 心率广播本身照跑，只是不验证服务端回显
  assert.equal(step('hr').status, 'ok');
  assert.match(step('hr').detail ?? '', /离线模式：未验证服务端回显/);
  // 报告里的服务器一行
  assert.match(state.report!.text, /数据服务器：未配置（离线模式）/);
  assert.ok(!state.report!.text.includes('数据服务器：已配置'));
});

test('网页同源（未配置 base、非本地壳）：照旧探测相对路径，报告显示网页同源', async () => {
  const world = makeWorld({ serverConfigured: false, serverBase: '', localShell: false });
  await runOneClick('hr', world.deps);

  assert.equal(step('env').status, 'ok');
  assert.match(step('env').detail ?? '', /数据服务器可达/);
  assert.ok(world.calls.fetchLive >= 1, '网页同源应该照旧探测 /api/health/live');
  assert.match(snap().report!.text, /数据服务器：未配置（网页同源 \/api）/);
});

/* ------------------------------------------------------------------ */
/* 真机失败诊断（task-20：GATT 现场必须进步骤 detail）                  */
/* ------------------------------------------------------------------ */

test('连接/认证失败：privateConnect detail 带 GATT 现场（family/service/write/notify），不再"未采集"', async () => {
  const world = makeWorld({
    xiaomiSavedDeviceId: 'DF:DB:36:46:16:0E',
    xiaomiSavedDeviceName: 'Xiaomi Smart Band 11 EA42',
    xiaomiConnectError:
      '发送认证请求失败：写特征失败（fee0 家族 service=0000fee0-0000-1000-8000-00805f9b34fb，分片 1/1 20B）：' +
      '带响应失败「Writing characteristic failed.」，writeWithoutResponse 重试也失败「Writing characteristic failed.」',
  });
  await runOneClick('private', world.deps);

  assert.equal(step('privateConnect').status, 'fail');
  const detail = step('privateConnect').detail ?? '';
  assert.match(detail, /GATT：fee0 家族/);
  assert.match(detail, /service=0000fee0-0000-1000-8000-00805f9b34fb/);
  assert.match(detail, /write=0000ff01-0000-1000-8000-00805f9b34fb/);
  assert.match(detail, /notify=0000ff0c-0000-1000-8000-00805f9b34fb/);
  assert.match(detail, /写特征失败/);
});

test('连接成功：privateConnect detail 也带选中的 GATT 摘要', async () => {
  const world = makeWorld({ xiaomiSavedDeviceId: 'DF:DB:36:46:16:0E' });
  await runOneClick('private', world.deps);

  assert.equal(step('privateConnect').status, 'ok');
  assert.match(step('privateConnect').detail ?? '', /GATT：fee0 家族/);
  assert.match(step('privateConnect').detail ?? '', /write=0000ff01/);
});

/* ------------------------------------------------------------------ */
/* 保存兜底（task-20：mkdir → ExternalStorage 失败回退 Documents）      */
/* ------------------------------------------------------------------ */

interface FakeFsBehavior {
  /** 每次 mkdir 的结果（'ok' | 'exists' | 抛错原文） */
  mkdir?: Array<'ok' | 'exists' | string>;
  /** 每次 writeFile 的结果（'ok' | 抛错原文） */
  write?: Array<'ok' | string>;
}

function makeFakeFs(behavior: FakeFsBehavior = {}): {
  filesystem: OneClickFilesystemLike;
  calls: { order: string[]; mkdirs: string[]; writes: string[] };
} {
  let mkdirIndex = 0;
  let writeIndex = 0;
  const calls = { order: [] as string[], mkdirs: [] as string[], writes: [] as string[] };
  const filesystem: OneClickFilesystemLike = {
    Directory: { ExternalStorage: 'EXTERNAL', Documents: 'DOCUMENTS' },
    Encoding: { UTF8: 'utf8' },
    mkdir: async ({ path, directory }) => {
      calls.order.push(`mkdir:${directory}`);
      calls.mkdirs.push(`${directory}:${path}`);
      const outcome = behavior.mkdir?.[mkdirIndex++] ?? 'ok';
      if (outcome === 'exists') throw new Error('Directory exists');
      if (outcome !== 'ok') throw new Error(outcome);
    },
    writeFile: async ({ path, directory }) => {
      calls.order.push(`write:${directory}`);
      calls.writes.push(`${directory}:${path}`);
      const outcome = behavior.write?.[writeIndex++] ?? 'ok';
      if (outcome !== 'ok') throw new Error(outcome);
    },
  };
  return { filesystem, calls };
}

const SAVE_DIR = '酒店/测试数据';
const SAVE_FILE = '一键测试报告-20231115-061320.txt';

test('保存兜底：mkdir 抛「已存在」继续，ExternalStorage 写入成功', async () => {
  const { filesystem, calls } = makeFakeFs({ mkdir: ['exists'] });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, true);
  assert.equal(result.dir, SAVE_DIR);
  assert.equal(result.path, `${SAVE_DIR}/${SAVE_FILE}`);
  // 先 mkdir 再 writeFile，且只走 ExternalStorage
  assert.deepEqual(calls.order, ['mkdir:EXTERNAL', 'write:EXTERNAL']);
  assert.equal(calls.writes[0], `EXTERNAL:${SAVE_DIR}/${SAVE_FILE}`);
});

test('保存兜底：ExternalStorage 失败 → 自动回退 Documents，path 标 Documents/', async () => {
  const { filesystem, calls } = makeFakeFs({
    write: ["Parent folder doesn't exist.", 'ok'],
  });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, true);
  assert.equal(result.path, `Documents/${SAVE_DIR}/${SAVE_FILE}`);
  assert.equal(result.dir, SAVE_DIR);
  // External 两步入参都试过，再试 Documents
  assert.deepEqual(calls.order, ['mkdir:EXTERNAL', 'write:EXTERNAL', 'mkdir:DOCUMENTS', 'write:DOCUMENTS']);
});

test('保存兜底：两处都权限错 → ok=false 且 error 含「所有文件访问权限」', async () => {
  const { filesystem } = makeFakeFs({
    write: ['Permission denied: EPERM (operation not permitted)', 'EACCES: Permission denied'],
  });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, false);
  assert.equal(result.path, undefined);
  assert.match(result.error ?? '', /权限不足/);
  assert.match(result.error ?? '', /所有文件访问权限/);
  assert.match(result.error ?? '', /OriginOS/);
});

test('保存兜底：两处都 ENOENT / Parent folder → error 带建目录指引与原文', async () => {
  const { filesystem } = makeFakeFs({
    write: ["Parent folder doesn't exist.", "Parent folder doesn't exist."],
  });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /建目录/);
  assert.match(result.error ?? '', /所有文件访问权限/);
  assert.match(result.error ?? '', /Parent folder/);
  // 两处原始错误都要带回来（ExternalStorage / Documents）
  assert.match(result.error ?? '', /ExternalStorage/);
  assert.match(result.error ?? '', /Documents/);
});

test('保存兜底：ExternalStorage 建目录权限错 → 直接回退 Documents 成功', async () => {
  const { filesystem, calls } = makeFakeFs({
    mkdir: ['EACCES: Permission denied', 'ok'],
  });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, true);
  assert.equal(result.path, `Documents/${SAVE_DIR}/${SAVE_FILE}`);
  // ExternalStorage 卡在 mkdir，没写文件；Documents 新建目录后写入
  assert.deepEqual(calls.order, ['mkdir:EXTERNAL', 'mkdir:DOCUMENTS', 'write:DOCUMENTS']);
  assert.equal(calls.writes.length, 1);
});

test('保存兜底：其他错误（如磁盘满）两处都失败 → 保留原文 + 建议', async () => {
  const { filesystem } = makeFakeFs({ write: ['No space left on device', 'No space left on device'] });
  const result = await saveReportWithFilesystem(filesystem, '报告正文', SAVE_DIR, SAVE_FILE);

  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /No space left on device/);
  assert.match(result.error ?? '', /所有文件访问权限/);
});

/* ------------------------------------------------------------------ */
/* 真机回归：命名空间误当 filesystem（`i.mkdir is not a function`）      */
/* ------------------------------------------------------------------ */

test('filesystemLikeFromModule：把 Filesystem 代理的 mkdir/writeFile 接到适配器上', async () => {
  const calls: string[] = [];
  const proxy = {
    mkdir: async (options: { path: string; directory: string }) => {
      calls.push(`proxy.mkdir:${options.directory}:${options.path}`);
    },
    writeFile: async (options: { path: string; directory: string }) => {
      calls.push(`proxy.writeFile:${options.directory}:${options.path}`);
    },
  };
  // 故意模拟真机：命名空间上**没有**顶层 mkdir/writeFile，方法只在 Filesystem 代理上
  const mod = {
    Filesystem: proxy,
    Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Documents: 'DOCUMENTS' },
    Encoding: { UTF8: 'utf8' },
  };
  assert.equal(typeof (mod as unknown as { mkdir?: unknown }).mkdir, 'undefined');

  const result = await saveReportWithFilesystem(filesystemLikeFromModule(mod), '报告正文', SAVE_DIR, SAVE_FILE);
  assert.equal(result.ok, true);
  assert.equal(result.path, `${SAVE_DIR}/${SAVE_FILE}`);
  assert.deepEqual(calls, [
    `proxy.mkdir:EXTERNAL_STORAGE:${SAVE_DIR}`,
    `proxy.writeFile:EXTERNAL_STORAGE:${SAVE_DIR}/${SAVE_FILE}`,
  ]);
});

test('filesystemLikeFromModule：插件没有 mkdir 时跳过建目录，直接 writeFile（recursive 自己建父目录）', async () => {
  const writes: string[] = [];
  const mod = {
    Filesystem: {
      writeFile: async (options: { path: string; directory: string }) => {
        writes.push(`${options.directory}:${options.path}`);
      },
    },
    Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Documents: 'DOCUMENTS' },
    Encoding: { UTF8: 'utf8' },
  };
  const like = filesystemLikeFromModule(mod);
  assert.equal(like.mkdir, undefined);

  const result = await saveReportWithFilesystem(like, '报告正文', SAVE_DIR, SAVE_FILE);
  assert.equal(result.ok, true);
  assert.deepEqual(writes, [`EXTERNAL_STORAGE:${SAVE_DIR}/${SAVE_FILE}`]);
});

test('filesystemLikeFromModule：插件没有 writeFile 时给出人话错误（不抛 TypeError）', async () => {
  const like = filesystemLikeFromModule({
    Filesystem: {},
    Directory: { ExternalStorage: 'EXTERNAL_STORAGE', Documents: 'DOCUMENTS' },
    Encoding: { UTF8: 'utf8' },
  });
  const result = await saveReportWithFilesystem(like, '报告正文', SAVE_DIR, SAVE_FILE);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Filesystem 插件没有 writeFile/);
  assert.match(result.error ?? '', /ExternalStorage/);
  assert.match(result.error ?? '', /Documents/);
});
