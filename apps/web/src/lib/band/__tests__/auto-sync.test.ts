/**
 * 分钟级自动同步调度器测试
 *
 * 这些都是"自动"和"手动"的本质差异点，出错了用户感知很强：
 *   - 开始要立刻跑一次，不能等一分钟
 *   - 上一轮没跑完不能并发（手环单链路）
 *   - 单次失败不能停掉循环
 *   - 连续失败要退避，成功要重置
 *   - 页面隐藏要暂停，回前台要恢复
 *
 * 用 Node 的假定时器（mock.timers）控制时间，不真等。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AutoSyncScheduler, type AutoSyncState } from '../auto-sync.ts';

/** 让所有挂起的微任务/宏任务跑完 */
const flush = () => new Promise((r) => setImmediate(r));

/** 造一个可控制成败/耗时的 runOnce */
function makeRunner() {
  const calls: number[] = [];
  let behavior: 'ok' | 'fail' | 'slow' = 'ok';
  let resolveSlow: (() => void) | null = null;

  const runOnce = async () => {
    calls.push(Date.now());
    if (behavior === 'fail') throw new Error('手环没响应');
    if (behavior === 'slow') {
      await new Promise<void>((res) => {
        resolveSlow = res;
      });
    }
  };

  return {
    runOnce,
    calls,
    setBehavior: (b: 'ok' | 'fail' | 'slow') => {
      behavior = b;
    },
    finishSlow: () => resolveSlow?.(),
  };
}

/** 收集状态变化 */
function makeStateSpy() {
  const states: AutoSyncState[] = [];
  return { states, onStateChange: (s: AutoSyncState) => states.push(s) };
}

/* ------------------------------------------------------------------ */

test('start 后立刻跑一次，不等一个间隔', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  const s = new AutoSyncScheduler({ runOnce: r.runOnce, ...spy }, { intervalMs: 60_000 });

  s.start();
  await flush();

  assert.equal(r.calls.length, 1, 'start 必须立刻跑一次');
  s.stop();
});

test('stop 之后不再跑', async () => {
  const r = makeRunner();
  const s = new AutoSyncScheduler({ runOnce: r.runOnce }, { intervalMs: 60_000 });
  s.start();
  await flush();
  const n = r.calls.length;

  s.stop();
  await flush();
  assert.equal(r.calls.length, n, 'stop 后不应再有新的调用');
});

test('成功一次后状态是 lastOk=true 且失败计数归零', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  const s = new AutoSyncScheduler({ runOnce: r.runOnce, ...spy }, { intervalMs: 60_000 });

  s.start();
  await flush();

  const st = s.getState();
  assert.equal(st.lastOk, true);
  assert.equal(st.consecutiveFailures, 0);
  assert.equal(st.lastError, null);
  assert.ok(st.lastRunAt instanceof Date);
  s.stop();
});

test('单次失败不停掉循环，并记录失败', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  r.setBehavior('fail');

  const s = new AutoSyncScheduler({ runOnce: r.runOnce, ...spy }, { intervalMs: 60_000 });
  s.start();
  await flush();

  const st = s.getState();
  assert.equal(st.running, true, '失败不能把循环停掉');
  assert.equal(st.lastOk, false);
  assert.equal(st.consecutiveFailures, 1);
  assert.match(st.lastError ?? '', /手环没响应/);
  s.stop();
});

test('失败后按指数退避，成功后退避重置', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  const s = new AutoSyncScheduler(
    { runOnce: r.runOnce, ...spy },
    { intervalMs: 1000, maxBackoffMs: 60_000 },
  );

  r.setBehavior('fail');
  s.start();
  await flush();
  // 第 1 次失败 → 退避 2000ms
  assert.equal(s.getState().consecutiveFailures, 1);

  // 用 runNow 再失败一次 → 第 2 次 → 退避 4000ms
  await s.runNow();
  assert.equal(s.getState().consecutiveFailures, 2);

  // 成功一次 → 归零
  r.setBehavior('ok');
  await s.runNow();
  assert.equal(s.getState().consecutiveFailures, 0);
  assert.equal(s.getState().lastOk, true);

  s.stop();
});

test('退避不超过 maxBackoffMs 封顶', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  // interval 1000，退避第 n 次 = 1000 * 2^n，封顶 5000
  const s = new AutoSyncScheduler(
    { runOnce: r.runOnce, ...spy },
    { intervalMs: 1000, maxBackoffMs: 5000 },
  );

  r.setBehavior('fail');
  s.start();
  await flush();

  for (let i = 0; i < 5; i++) await s.runNow();

  const st = s.getState();
  assert.equal(st.consecutiveFailures, 6);
  // nextRunAt 与 now 的差不应超过封顶值
  assert.ok(st.nextRunAt instanceof Date);
  const delay = st.nextRunAt!.getTime() - Date.now();
  assert.ok(delay <= 5000, `退避 ${delay}ms 不应超过 5000ms`);
  s.stop();
});

test('上一轮还在跑时，不会并发启动下一轮（手环单链路）', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  r.setBehavior('slow');

  const s = new AutoSyncScheduler({ runOnce: r.runOnce, ...spy }, { intervalMs: 50 });
  s.start();
  await flush();
  assert.equal(r.calls.length, 1, '第一轮已开始');

  // 等一个间隔，让定时器触发 —— 但上一轮还没结束
  await new Promise((res) => setTimeout(res, 120));
  assert.equal(r.calls.length, 1, '不能并发，必须跳过');

  // 结束上一轮
  r.finishSlow();
  await flush();

  s.stop();
});

test('页面隐藏时暂停，回前台恢复', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();

  let hidden = false;
  const vis: { fire: (() => void) | null } = { fire: null };

  const s = new AutoSyncScheduler(
    {
      runOnce: r.runOnce,
      ...spy,
      isHidden: () => hidden,
      onVisibilityChange: (cb) => {
        vis.fire = cb;
        return () => {
          vis.fire = null;
        };
      },
    },
    { intervalMs: 60_000 },
  );

  s.start();
  await flush();
  assert.equal(s.getState().paused, false);

  // 进后台
  hidden = true;
  vis.fire?.();
  assert.equal(s.getState().paused, true, '隐藏时必须暂停');
  assert.equal(s.getState().running, true, '暂停不等于关闭');
  assert.equal(s.getState().nextRunAt, null, '暂停时不安排下一次');

  // 回前台
  hidden = false;
  vis.fire?.();
  assert.equal(s.getState().paused, false);
  assert.ok(s.getState().nextRunAt instanceof Date, '恢复后要重新安排');

  s.stop();
  assert.equal(vis.fire, null, 'stop 要取消可见性订阅');
});

test('pauseWhenHidden=false 时不理会可见性', async () => {
  const r = makeRunner();
  const vis: { fire: (() => void) | null } = { fire: null };

  const s = new AutoSyncScheduler(
    {
      runOnce: r.runOnce,
      isHidden: () => true,
      onVisibilityChange: (cb) => {
        vis.fire = cb;
        return () => {};
      },
    },
    { intervalMs: 60_000, pauseWhenHidden: false },
  );

  s.start();
  await flush();
  vis.fire?.();
  assert.equal(s.getState().paused, false, '配置为不暂停时不该暂停');
  s.stop();
});

test('runNow 会清掉待触发的定时器，避免紧接着又跑一次', async () => {
  const r = makeRunner();
  const s = new AutoSyncScheduler({ runOnce: r.runOnce }, { intervalMs: 60_000 });

  s.start();
  await flush();
  const n = r.calls.length;

  await s.runNow();
  assert.equal(r.calls.length, n + 1);

  s.stop();
});

test('状态变化会通知 UI', async () => {
  const r = makeRunner();
  const spy = makeStateSpy();
  const s = new AutoSyncScheduler({ runOnce: r.runOnce, ...spy }, { intervalMs: 60_000 });

  s.start();
  await flush();

  assert.ok(spy.states.length >= 2, '至少要有 start 与完成后两次通知');
  assert.ok(spy.states.some((x) => x.running));
  assert.ok(spy.states.some((x) => x.lastOk === true));
  s.stop();
});
