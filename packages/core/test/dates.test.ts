/**
 * 相对时间文案测试（首页「最近心率」的同步时效标注）。
 *
 * 钉死每一档口径：分钟级到"小时前"，跨过 24 小时才交给 relativeDayLabel。
 * 用例统一传固定的 `now`，不依赖真实时钟。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { relativeTimeLabel } from '../src/index.ts';

const NOW = new Date('2026-10-16T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

test('1 分钟内算「刚刚」（含时钟轻微漂移的未来值）', () => {
  assert.equal(relativeTimeLabel(ago(0), NOW), '刚刚');
  assert.equal(relativeTimeLabel(new Date(NOW.getTime() + 5_000), NOW), '刚刚');
});

test('分钟级', () => {
  assert.equal(relativeTimeLabel(ago(1), NOW), '1 分钟前');
  assert.equal(relativeTimeLabel(ago(59), NOW), '59 分钟前');
});

test('小时级', () => {
  assert.equal(relativeTimeLabel(ago(60), NOW), '1 小时前');
  assert.equal(relativeTimeLabel(ago(163), NOW), '2 小时前'); // 2h43m
  assert.equal(relativeTimeLabel(ago(23 * 60), NOW), '23 小时前');
});

test('超过 24 小时回退到日级文案', () => {
  assert.equal(relativeTimeLabel(ago(24 * 60), NOW), '昨天');
  assert.equal(relativeTimeLabel(ago(2 * 24 * 60), NOW), '前天');
});

test('非法输入返回空串', () => {
  assert.equal(relativeTimeLabel('not-a-date', NOW), '');
});
