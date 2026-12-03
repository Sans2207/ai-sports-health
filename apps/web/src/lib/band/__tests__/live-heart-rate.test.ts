/**
 * 实时心率采集测试
 *
 * ## 为什么值得单独测
 * 这条路径是"用户点一下就能看到当前心率"，是原始需求里"实时"那半句的落地。
 * 它最容易出的错不是协议，而是**语义**：
 *   - 手环脱手时心率会掉到个位数 → 不能当成"心率 8"
 *   - 手环没开心率广播时订阅是成功的、只是永远没数据 → 必须给出可操作提示，
 *     而不是干等 15 秒然后说"超时"
 *
 * 这里用假 BLE 注入，不需要真手环。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  collectLiveHeartRate,
  HR_MEASUREMENT_UUID,
  HR_SERVICE_UUID,
  isValidLiveSample,
  LiveHrUnavailableError,
  summarizeLiveHr,
  type LiveHeartRate,
  type LiveHrBle,
} from '../live-heart-rate.ts';

const sample = (bpm: number, contact: boolean | null = true): LiveHeartRate => ({
  bpm,
  at: new Date(),
  contact,
});

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

test('UUID 用 SIG 标准心率服务（与中继链路一致）', () => {
  assert.equal(HR_SERVICE_UUID, '0000180d-0000-1000-8000-00805f9b34fb');
  assert.equal(HR_MEASUREMENT_UUID, '00002a37-0000-1000-8000-00805f9b34fb');
});

/* ------------------------------------------------------------------ */
/* 有效样本判定                                                        */
/* ------------------------------------------------------------------ */

test('有效样本：正常心率且贴着皮肤', () => {
  assert.equal(isValidLiveSample(sample(72)), true);
  assert.equal(isValidLiveSample(sample(25)), true, '下限 25 包含');
  assert.equal(isValidLiveSample(sample(249)), true, '上限 249 包含');
});

test('无效样本：手环明确说没贴皮肤', () => {
  // 脱手时手环仍可能报数字（往往是乱值），但 contact=false 就一律不采信
  assert.equal(isValidLiveSample(sample(72, false)), false);
});

test('无效样本：心率过低（脱手时会掉到个位数）', () => {
  assert.equal(isValidLiveSample(sample(0)), false);
  assert.equal(isValidLiveSample(sample(8)), false, '8 bpm 不是活人心率');
  assert.equal(isValidLiveSample(sample(24)), false);
});

test('无效样本：心率过高（>249 必然异常）', () => {
  assert.equal(isValidLiveSample(sample(250)), false);
  assert.equal(isValidLiveSample(sample(255)), false, '255 是活动链路的未测量哨兵');
  assert.equal(isValidLiveSample(sample(999)), false);
});

test('无效样本：NaN', () => {
  assert.equal(isValidLiveSample(sample(Number.NaN)), false);
});

/* ------------------------------------------------------------------ */
/* 统计                                                                */
/* ------------------------------------------------------------------ */

test('统计：均值/极值只算有效样本', () => {
  const r = summarizeLiveHr(
    [sample(70), sample(80), sample(90), sample(5), sample(72, false)],
    15_000,
  );

  assert.equal(r.samples.length, 5, '原始样本保留全部');
  assert.equal(r.valid.length, 3, '有效只有 3 个（5 bpm 与脱手被剔除）');
  assert.equal(r.averageBpm, 80, '(70+80+90)/3');
  assert.equal(r.minBpm, 70);
  assert.equal(r.maxBpm, 90);
  assert.equal(r.elapsedMs, 15_000);
});

test('统计：全是无效样本时各统计量为 null（不能返回 0 冒充）', () => {
  const r = summarizeLiveHr([sample(5), sample(0, false)], 10_000);
  assert.equal(r.valid.length, 0);
  assert.equal(r.averageBpm, null, '没有有效值时必须是 null，不能是 0');
  assert.equal(r.minBpm, null);
  assert.equal(r.maxBpm, null);
});

test('统计：均值四舍五入到整数', () => {
  // (70+71)/2 = 70.5 → 71
  const r = summarizeLiveHr([sample(70), sample(71)], 1000);
  assert.equal(r.averageBpm, 71);
});

test('统计：空输入不崩', () => {
  const r = summarizeLiveHr([], 0);
  assert.deepEqual(r.valid, []);
  assert.equal(r.averageBpm, null);
});

/* ------------------------------------------------------------------ */
/* 采集流程（假 BLE）                                                   */
/* ------------------------------------------------------------------ */

/** 造一个会按预设节奏推样本的假 BLE */
function fakeBle(frames: number[][], opts: { failSubscribe?: boolean } = {}): LiveHrBle {
  return {
    async startNotifications(_deviceId, service, char, cb) {
      assert.equal(service, HR_SERVICE_UUID);
      assert.equal(char, HR_MEASUREMENT_UUID);

      if (opts.failSubscribe) {
        throw new Error('characteristic not found');
      }

      // 尽快把帧推完（用微任务，不引入真实延时）
      let i = 0;
      const push = () => {
        if (i >= frames.length) return;
        const bytes = frames[i++]!;
        const buf = new Uint8Array(bytes);
        cb(new DataView(buf.buffer));
        setTimeout(push, 5);
      };
      setTimeout(push, 5);

      return () => {
        /* 退订 */
      };
    },
  };
}

/** 构造 0x2A37 帧：uint8 心率 + 无接触标志 */
function hrFrame(bpm: number): number[] {
  return [0x00, bpm]; // flags=0（uint8，无其它字段）
}

test('采集：收到足够样本就提前结束', async () => {
  const ble = fakeBle([
    hrFrame(70),
    hrFrame(72),
    hrFrame(74),
    hrFrame(76),
    hrFrame(78),
    hrFrame(80), // 第 6 个不该被等到
  ]);

  const r = await collectLiveHeartRate(ble, 'dev', {
    durationMs: 5000,
    minSamples: 5,
  });

  assert.equal(r.valid.length, 5, '凑够 5 个就停');
  assert.equal(r.averageBpm, 74, '(70+72+74+76+78)/5');
  assert.ok(r.elapsedMs < 2000, `应提前结束，实际 ${r.elapsedMs}ms`);
});

test('采集：样本不够时等满时长，用已有的算', async () => {
  const ble = fakeBle([hrFrame(66), hrFrame(68)]);

  const r = await collectLiveHeartRate(ble, 'dev', {
    durationMs: 400,
    minSamples: 10, // 要 10 个但只有 2 个
  });

  assert.equal(r.valid.length, 2);
  assert.equal(r.averageBpm, 67);
});

test('采集：onSample / onProgress 回调会被调用', async () => {
  const seen: number[] = [];
  const progress: number[] = [];
  const ble = fakeBle([hrFrame(70), hrFrame(71), hrFrame(72)]);

  await collectLiveHeartRate(ble, 'dev', {
    durationMs: 1000,
    minSamples: 3,
    onSample: (s) => seen.push(s.bpm),
    onProgress: (n) => progress.push(n),
  });

  assert.deepEqual(seen, [70, 71, 72]);
  assert.deepEqual(progress, [1, 2, 3]);
});

test('采集：特征不存在时报"固件不支持"，不是超时', async () => {
  const ble = fakeBle([], { failSubscribe: true });

  await assert.rejects(
    () => collectLiveHeartRate(ble, 'dev', { durationMs: 1000 }),
    (e: Error) => {
      assert.ok(e instanceof LiveHrUnavailableError);
      assert.match(e.message, /特征/);
      assert.equal((e as LiveHrUnavailableError).reason, 'no-notify');
      return true;
    },
  );
});

test('采集：一个样本都没有时报"没开心率广播"（最可操作的原因）', async () => {
  const ble = fakeBle([]); // 订阅成功但永不推送

  await assert.rejects(
    () => collectLiveHeartRate(ble, 'dev', { durationMs: 300 }),
    (e: Error) => {
      assert.ok(e instanceof LiveHrUnavailableError);
      // ★ 必须明确告诉用户去开"心率广播"，这是最常见的真实原因
      assert.match(e.message, /心率广播/);
      assert.match(e.message, /设置/);
      return true;
    },
  );
});

test('采集：样本全是无效值时说明"可能没贴皮肤"', async () => {
  // 心率 5（脱手典型值）
  const ble = fakeBle([hrFrame(5), hrFrame(8), hrFrame(3)]);

  await assert.rejects(
    () => collectLiveHeartRate(ble, 'dev', { durationMs: 400, minSamples: 10 }),
    (e: Error) => {
      assert.match(e.message, /没贴着皮肤|无效/);
      assert.equal((e as LiveHrUnavailableError).reason, 'no-data');
      return true;
    },
  );
});

test('采集：脏帧被跳过，不影响有效样本', async () => {
  const ble = fakeBle([
    [0x00], // 只有 flags，没有心率值 → 解析器返回 null
    hrFrame(75),
    [],
    hrFrame(77),
    hrFrame(79),
    hrFrame(81),
    hrFrame(83),
  ]);

  const r = await collectLiveHeartRate(ble, 'dev', {
    durationMs: 2000,
    minSamples: 4,
  });

  assert.equal(r.valid.length, 4, '脏帧不算进有效样本');
  assert.equal(r.averageBpm, 78, '(75+77+79+81)/4');
});
