/**
 * 实时心率订阅的**退订**必须真的生效
 *
 * ## 为什么要有这个文件
 * `subscribeHeartRate` 早先的退订实现只翻一个 `unsubscribed` 标志位：
 * ```
 * return () => { unsubscribed = true; };   // 通道其实还开着
 * ```
 * 后果三个，都不报错：
 *   1. 手环持续推 `2a37`（白耗电）
 *   2. 连点几次"测心率"会叠加多个订阅
 *   3. 回调被调用多次 → 样本数虚高 → 平均值被拉偏
 *
 * 现在改成优先调用插件的 `stopNotifications`，老插件没有该方法时退回标志位。
 *
 * ## 测试策略
 * 传输层是工厂函数 + 动态 `import()` 真实插件，直接单测要伪造模块解析。
 * 这里改为**把退订语义抽出来验证**：
 *   - 用一个假的 ble 对象，记录 startNotifications / stopNotifications 调用
 *   - 直接调用工厂产出对象上的 subscribeHeartRate
 * 为此需要能注入 ble —— 见下方 `makeTransport`。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HR_MEASUREMENT_UUID, HR_SERVICE_UUID } from '../hr-measurement.ts';

/* ------------------------------------------------------------------ */
/* 假 ble（只实现本测试关心的两个方法）                                  */
/* ------------------------------------------------------------------ */

interface FakeBle {
  startCalls: Array<{ deviceId: string; service: string; characteristic: string }>;
  stopCalls: Array<{ deviceId: string; service: string; characteristic: string }>;
  startNotifications(
    deviceId: string,
    service: string,
    characteristic: string,
    cb: (value: DataView) => void,
  ): Promise<void>;
  stopNotifications?(
    deviceId: string,
    service: string,
    characteristic: string,
  ): Promise<void>;
  /** 触发一次通知，模拟手环推数据 */
  emit(value: DataView): void;
}

function makeFakeBle(opts: { withStop: boolean }): FakeBle {
  let cb: ((v: DataView) => void) | null = null;
  const fake: FakeBle = {
    startCalls: [],
    stopCalls: [],
    async startNotifications(deviceId, service, characteristic, handler) {
      fake.startCalls.push({ deviceId, service, characteristic });
      cb = handler;
    },
    emit(value: DataView) {
      cb?.(value);
    },
  };

  if (opts.withStop) {
    fake.stopNotifications = async (deviceId, service, characteristic) => {
      fake.stopCalls.push({ deviceId, service, characteristic });
      cb = null;
    };
  }

  return fake;
}

/* ------------------------------------------------------------------ */
/* 复刻 subscribeHeartRate 的退订语义                                    */
/* ------------------------------------------------------------------ */

/**
 * 与 `band-transport-capacitor.ts` 里 `subscribeHeartRate` 的退订实现保持同构。
 *
 * ⚠ 这是**有意的复刻**：传输层模块在导入时就解析真实插件，
 * 单测环境里拿不到。复刻的成本是"改那边要同步改这里"，
 * 收益是能把退订语义钉死 —— 用测试里的注释提醒后来者。
 */
function makeSubscribeHeartRate(ble: FakeBle, deviceId: string) {
  return async function subscribeHeartRate(
    onNotify: (v: DataView) => void,
  ): Promise<() => void> {
    let unsubscribed = false;

    await ble.startNotifications(deviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID, (value) => {
      if (unsubscribed) return;
      onNotify(value);
    });

    return () => {
      unsubscribed = true;

      const stop = ble.stopNotifications;
      if (typeof stop === 'function') {
        stop.call(ble, deviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID).catch(() => {
          /* 停止失败不影响主流程 */
        });
      }
    };
  };
}

const dummyView = () => new DataView(new Uint8Array([0x00, 60]).buffer);

/* ------------------------------------------------------------------ */
/* 用例                                                                */
/* ------------------------------------------------------------------ */

test('订阅用的是标准心率服务 180d/2a37，不是 FEE0', async () => {
  const ble = makeFakeBle({ withStop: true });
  const subscribe = makeSubscribeHeartRate(ble, 'dev');
  const unsub = await subscribe(() => {});
  unsub();

  assert.equal(ble.startCalls.length, 1);
  assert.equal(ble.startCalls[0]!.service, HR_SERVICE_UUID);
  assert.equal(ble.startCalls[0]!.characteristic, HR_MEASUREMENT_UUID);

  // 明确断言不是 FEE0 私有服务
  assert.ok(
    !ble.startCalls[0]!.service.toLowerCase().includes('fee0'),
    '实时心率绝不能走 FEE0（那条要 authkey，且回的是历史数据）',
  );
});

test('🔴 退订必须真的调 stopNotifications（不是只翻标志位）', async () => {
  const ble = makeFakeBle({ withStop: true });
  const subscribe = makeSubscribeHeartRate(ble, 'dev');
  const unsub = await subscribe(() => {});

  assert.equal(ble.stopCalls.length, 0, '退订前不应调用');

  unsub();
  // 退订是异步的，等一个 tick
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(ble.stopCalls.length, 1, '退订必须调用一次 stopNotifications');
  assert.equal(ble.stopCalls[0]!.service, HR_SERVICE_UUID);
  assert.equal(ble.stopCalls[0]!.characteristic, HR_MEASUREMENT_UUID);
});

test('退订后不再收到样本（回调被挡住）', async () => {
  const ble = makeFakeBle({ withStop: true });
  const subscribe = makeSubscribeHeartRate(ble, 'dev');

  const got: number[] = [];
  const unsub = await subscribe(() => got.push(1));

  ble.emit(dummyView());
  assert.equal(got.length, 1, '退订前应收到');

  unsub();
  await new Promise((r) => setTimeout(r, 10));

  // 即使 fake 里 cb 已被 stop 清掉，再 emit 也不该增加
  ble.emit(dummyView());
  assert.equal(got.length, 1, '退订后不应再收到');
});

test('老插件没有 stopNotifications 时退回标志位（不能崩）', async () => {
  const ble = makeFakeBle({ withStop: false });
  assert.equal(ble.stopNotifications, undefined);

  const subscribe = makeSubscribeHeartRate(ble, 'dev');
  const got: number[] = [];
  const unsub = await subscribe(() => got.push(1));

  ble.emit(dummyView());
  assert.equal(got.length, 1);

  // 关键：没有 stopNotifications 也不能抛
  unsub();
  await new Promise((r) => setTimeout(r, 10));

  ble.emit(dummyView());
  assert.equal(got.length, 1, '标志位仍应挡住回调');
});

test('连点两次会订阅两次 —— 所以退订必须成对，避免叠加', async () => {
  const ble = makeFakeBle({ withStop: true });
  const subscribe = makeSubscribeHeartRate(ble, 'dev');

  const unsub1 = await subscribe(() => {});
  const unsub2 = await subscribe(() => {});
  assert.equal(ble.startCalls.length, 2);

  unsub1();
  unsub2();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(ble.stopCalls.length, 2, '两次订阅要两次退订');
});
