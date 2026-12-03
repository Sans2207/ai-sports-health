/**
 * `live-source.ts` 单测（`pnpm --filter @ash/web test` 会带上这个文件）。
 *
 * 为什么值得单测：界面上的"当前心率"到底来自 SSE 还是库里哪条流，只靠眼睛看
 * 数字是分不出来的（数字一样）。取舍规则、来源标签、陈旧判定全是纯逻辑，
 * 在 Node 里就能把每条分支钉死，不需要连数据库、不需要浏览器，更不碰用户的真实数据。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_STALE_AFTER_MS,
  HEART_RATE_MAX,
  HEART_RATE_MIN,
  LIVE_SOURCE_LABELS,
  formatRelativeTime,
  isValidHeartRate,
  liveSourceLabel,
  normalizeLiveSource,
  pickLiveHeartRate,
} from '../live-source.ts';

/** 固定"现在"，避免用例随真实时钟漂移；2026-10-17T10:00:00Z = 北京时间 18:00 */
const NOW = Date.UTC(2026, 9, 17, 10, 0, 0);
const minutesAgo = (n: number) => NOW - n * 60_000;

/* ------------------------------------------------------------------ */
/* 优先级：SSE 帧 > 服务端最新一条                                       */
/* ------------------------------------------------------------------ */

test('有 SSE 实时帧时优先用它，服务端样本再新也不顶掉', () => {
  const pick = pickLiveHeartRate(
    {
      sse: { hr: 128, ts: NOW - 1_000 },
      // 服务端样本的 ts 甚至更"新"，但 SSE 才是真·实时
      server: { hr: 72, ts: NOW, source: 'band_live', deviceId: 'xiaomi-band-11' },
    },
    { now: NOW },
  );

  assert.ok(pick);
  assert.equal(pick.origin, 'live');
  assert.equal(pick.hr, 128);
  assert.equal(pick.label, LIVE_SOURCE_LABELS.live);
  assert.equal(pick.ageLabel, '刚刚');
  assert.equal(pick.stale, false);
  assert.equal(pick.deviceId, null, 'SSE 帧不带 deviceId');
});

test('SSE 有效但服务端全空时仍然有值', () => {
  const pick = pickLiveHeartRate({ sse: { hr: 96, ts: NOW - 30_000 } }, { now: NOW });
  assert.equal(pick?.origin, 'live');
  assert.equal(pick?.hr, 96);
});

test('没有 SSE 时退到服务端最新一条（band_live → 设备桥）', () => {
  const pick = pickLiveHeartRate(
    {
      sse: null,
      server: { hr: 72, ts: minutesAgo(3), source: 'band_live', deviceId: 'xiaomi-band-11' },
    },
    { now: NOW },
  );

  assert.ok(pick);
  assert.equal(pick.origin, 'band_live');
  assert.equal(pick.label, '设备桥');
  assert.equal(pick.hr, 72);
  assert.equal(pick.ageLabel, '3 分钟前');
  assert.equal(pick.stale, false);
  assert.equal(pick.deviceId, 'xiaomi-band-11');
});

test('phone_relay 样本的来源标签是手机中继，与设备桥可区分', () => {
  const pick = pickLiveHeartRate(
    { server: { hr: 84, ts: minutesAgo(90), source: 'phone_relay', deviceId: 'xiaomi-band-11' } },
    { now: NOW },
  );

  assert.equal(pick?.origin, 'phone_relay');
  assert.equal(pick?.label, '手机中继');
  assert.equal(pick?.ageLabel, '1 小时前');
  // 同一份输入换 source，标签必须跟着变（这就是"来源可分辨"）
  const band = pickLiveHeartRate(
    { server: { hr: 84, ts: minutesAgo(90), source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(band?.label, '设备桥');
});

/* ------------------------------------------------------------------ */
/* 来源校验：只认两条实时流                                             */
/* ------------------------------------------------------------------ */

test('未知来源（历史导入 mifitness / 空 source）不冒充实时流', () => {
  assert.equal(
    pickLiveHeartRate(
      { server: { hr: 66, ts: minutesAgo(1), source: 'mifitness', deviceId: 'mi-fitness' } },
      { now: NOW },
    ),
    null,
  );
  assert.equal(pickLiveHeartRate({ server: { hr: 66, ts: minutesAgo(1), source: null } }, { now: NOW }), null);
  // 大小写/空格做兼容
  assert.equal(
    pickLiveHeartRate({ server: { hr: 66, ts: minutesAgo(1), source: ' Phone_Relay ' } }, { now: NOW })?.origin,
    'phone_relay',
  );
});

/* ------------------------------------------------------------------ */
/* 陈旧判定                                                             */
/* ------------------------------------------------------------------ */

test('超过 5 分钟标 stale；刚好 5 分钟不算（阈值是严格大于）', () => {
  const justNow = pickLiveHeartRate(
    { server: { hr: 70, ts: NOW - 4 * 60_000, source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(justNow?.stale, false);
  assert.equal(justNow?.ageLabel, '4 分钟前');

  const boundary = pickLiveHeartRate(
    { server: { hr: 70, ts: NOW - DEFAULT_STALE_AFTER_MS, source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(boundary?.stale, false, '刚好 5 分钟还在容忍范围内');

  const stale = pickLiveHeartRate(
    { server: { hr: 70, ts: NOW - DEFAULT_STALE_AFTER_MS - 1, source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(stale?.stale, true);
  // 29 小时前的值：一定陈旧，且相对时间要说得明白（不能只说"今天"）
  const old = pickLiveHeartRate(
    { server: { hr: 70, ts: NOW - 29 * 3_600_000, source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(old?.stale, true);
  assert.equal(old?.ageLabel, '昨天');
});

test('陈旧阈值可注入（采集间隔不同时可以收紧/放宽）', () => {
  const pick = pickLiveHeartRate(
    { server: { hr: 70, ts: NOW - 90_000, source: 'phone_relay' } },
    { now: NOW, staleAfterMs: 60_000 },
  );
  assert.equal(pick?.stale, true);
});

test('有效窗口 maxAgeMs：超出窗口的样本当"没有"（首页 24 小时口径）', () => {
  const DAY = 24 * 60 * 60_000;
  const oldSample = { hr: 70, ts: NOW - 25 * 3_600_000, source: 'band_live' as const };

  // 不传窗口：/band 仍能把它显示成"昨天入库（陈旧）"
  const unrestricted = pickLiveHeartRate({ server: oldSample }, { now: NOW });
  assert.equal(unrestricted?.hr, 70);
  assert.equal(unrestricted?.stale, true);

  // 传 24 小时窗口：视为没有，让首页回退到静息心率（与服务端查询一致）
  assert.equal(pickLiveHeartRate({ server: oldSample }, { now: NOW, maxAgeMs: DAY }), null);

  // 窗口内仍然可用
  const fresh = pickLiveHeartRate(
    { server: { hr: 73, ts: NOW - 23 * 3_600_000, source: 'phone_relay' } },
    { now: NOW, maxAgeMs: DAY },
  );
  assert.equal(fresh?.origin, 'phone_relay');
  assert.equal(fresh?.ageLabel, '23 小时前');
});

/* ------------------------------------------------------------------ */
/* 空值 / 脏值                                                          */
/* ------------------------------------------------------------------ */

test('全空时返回 null（让调用方去回退静息心率或"还没有数据"）', () => {
  assert.equal(pickLiveHeartRate(undefined, { now: NOW }), null);
  assert.equal(pickLiveHeartRate(null, { now: NOW }), null);
  assert.equal(pickLiveHeartRate({}, { now: NOW }), null);
  assert.equal(pickLiveHeartRate({ sse: null, server: null }, { now: NOW }), null);
});

test('脏心率逐级忽略：SSE 脏了退服务端，服务端也脏才返回 null', () => {
  const goodServer = { hr: 75, ts: minutesAgo(2), source: 'band_live' as const };

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -5, 999, '88', null, undefined] as unknown[]) {
    const pick = pickLiveHeartRate({ sse: { hr: bad, ts: NOW }, server: goodServer }, { now: NOW });
    assert.equal(pick?.origin, 'band_live', `SSE 心率 ${String(bad)} 应被忽略并回退服务端`);
    assert.equal(pick?.hr, 75);
  }

  for (const bad of [Number.NaN, 0, 999, '72'] as unknown[]) {
    const pick = pickLiveHeartRate(
      { sse: null, server: { hr: bad, ts: minutesAgo(1), source: 'phone_relay' } },
      { now: NOW },
    );
    assert.equal(pick, null, `服务端心率 ${String(bad)} 应被忽略`);
  }
});

test('时间戳脏了的样本也要忽略（不能拿 NaN 算"几分钟前"）', () => {
  // SSE 心率对但 ts 缺失 → 退服务端
  const fallback = pickLiveHeartRate(
    { sse: { hr: 130, ts: null }, server: { hr: 74, ts: minutesAgo(1), source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(fallback?.origin, 'band_live');
  assert.equal(fallback?.hr, 74);

  // 服务端 ts 缺失/0/空串/不可解析 → null
  for (const badTs of [null, 0, '', 'not-a-date', Number.NaN] as unknown[]) {
    assert.equal(
      pickLiveHeartRate({ server: { hr: 74, ts: badTs, source: 'band_live' } }, { now: NOW }),
      null,
      `ts ${String(badTs)} 应被忽略`,
    );
  }
});

test('时间戳可以是 ISO 字符串或 Date（服务端 props 与轮询接口口径不同）', () => {
  const fromIso = pickLiveHeartRate(
    { server: { hr: 71, ts: new Date(minutesAgo(2)).toISOString(), source: 'band_live' } },
    { now: NOW },
  );
  assert.equal(fromIso?.ageLabel, '2 分钟前');

  const fromDate = pickLiveHeartRate(
    { server: { hr: 71, ts: new Date(minutesAgo(2)), source: 'phone_relay' } },
    { now: new Date(NOW) },
  );
  assert.equal(fromDate?.origin, 'phone_relay');
  assert.equal(fromDate?.ageLabel, '2 分钟前');
});

/* ------------------------------------------------------------------ */
/* 工具函数                                                             */
/* ------------------------------------------------------------------ */

test('isValidHeartRate 边界与类型', () => {
  assert.equal(isValidHeartRate(HEART_RATE_MIN), true);
  assert.equal(isValidHeartRate(HEART_RATE_MAX), true);
  assert.equal(isValidHeartRate(HEART_RATE_MIN - 1), false);
  assert.equal(isValidHeartRate(HEART_RATE_MAX + 1), false);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -Infinity, '80', null, undefined, {}]) {
    assert.equal(isValidHeartRate(bad), false);
  }
});

test('normalizeLiveSource / liveSourceLabel 只对已知来源给标签', () => {
  assert.equal(normalizeLiveSource('band_live'), 'band_live');
  assert.equal(normalizeLiveSource('phone_relay'), 'phone_relay');
  assert.equal(normalizeLiveSource('band_direct'), 'band_direct');
  assert.equal(normalizeLiveSource('MIFITNESS'), null);
  assert.equal(normalizeLiveSource('gb_huami'), null);
  assert.equal(normalizeLiveSource(undefined), null);
  assert.equal(normalizeLiveSource(42), null);

  assert.equal(liveSourceLabel('band_live'), '设备桥');
  assert.equal(liveSourceLabel('phone_relay'), '手机中继');
  assert.equal(liveSourceLabel('band_direct'), '手环直连');
  assert.equal(liveSourceLabel('mifitness'), null);
  assert.deepEqual(LIVE_SOURCE_LABELS, {
    live: '设备桥',
    band_live: '设备桥',
    phone_relay: '手机中继',
    band_direct: '手环直连',
  });
});

/*
 * 回归：`band_direct` 曾被白名单漏掉。
 *
 * App 内「手环直连」写的 source 就是 `band_direct`，
 * 而 `health_sample` 里当前唯一活跃的采集端也是它（实测 2026-11-04：
 * band_direct 632 条最新 / band_live 停在 10-16 / mifitness 停在 09-28）。
 * 漏掉它的后果不是"少显示一个来源标签"，而是**整条心率读不出来** ——
 * 界面写「还没连上手环」，下面「今日数据」却有 913 步，自相矛盾。
 */
test('band_direct 能作为当前心率被采纳（回归）', () => {
  const pick = pickLiveHeartRate(
    { server: { hr: 52, ts: minutesAgo(2), source: 'band_direct', deviceId: 'band7-ee' } },
    { now: NOW },
  );
  assert.ok(pick, 'band_direct 不应被当成未知来源丢弃');
  assert.equal(pick.origin, 'band_direct');
  assert.equal(pick.hr, 52);
  assert.equal(pick.label, '手环直连');
});

test('formatRelativeTime：刚刚 / 分钟 / 小时 / 昨天 / 天 / 日期 / 跨年 / 非法输入', () => {
  assert.equal(formatRelativeTime(NOW - 30_000, NOW), '刚刚');
  assert.equal(formatRelativeTime(NOW, NOW), '刚刚');
  assert.equal(formatRelativeTime(NOW + 60_000, NOW), '刚刚', '时钟漂移导致的"未来"值也说刚刚');
  assert.equal(formatRelativeTime(minutesAgo(1), NOW), '1 分钟前');
  assert.equal(formatRelativeTime(minutesAgo(59), NOW), '59 分钟前');
  assert.equal(formatRelativeTime(minutesAgo(90), NOW), '1 小时前');
  assert.equal(formatRelativeTime(minutesAgo(25 * 60), NOW), '昨天');
  assert.equal(formatRelativeTime(minutesAgo(3 * 24 * 60), NOW), '3 天前');

  // 超过 7 天：同一年给"月日"，跨年补年份（本地时区下日期稳定取到）
  assert.equal(formatRelativeTime(Date.UTC(2026, 9, 1, 4, 0, 0), NOW), '10月1日');
  assert.equal(formatRelativeTime(Date.UTC(2025, 5, 1, 4, 0, 0), NOW), '2025年6月1日');

  assert.equal(formatRelativeTime(null, NOW), '');
  assert.equal(formatRelativeTime('not-a-date', NOW), '');
  assert.equal(formatRelativeTime(NOW, 'not-a-date'), '');
});
