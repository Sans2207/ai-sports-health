/**
 * `server-base.ts` 单测（`pnpm --filter @ash/web test` 会带上）。
 *
 * 这个文件是「方案 B：界面打包进 APK + 后端自托管」的地基：网页端没有 base 时
 * `apiUrl()` 必须返回相对路径（同源 /api 照旧工作），本地 App 没有后端时
 * `hasServer()===false` 让上层走离线降级。`node --test` 里没有 `window`，
 * 所以分两组测：**无 window 的安全降级** 与 **桩一个 window 后的 set/get 往返**。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  apiUrl,
  getServerBase,
  hasServer,
  normalizeServerBase,
  setServerBase,
} from '../server-base.ts';

const KEY = 'ash.server.base';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 桩一个最小 window.localStorage（server-base 只用到这三个方法） */
function installWindow(seed: Record<string, string> = {}): Map<string, string> {
  const map = new Map(Object.entries(seed));
  const storage: StorageLike = {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  return map;
}

function clearWindow(): void {
  delete (globalThis as { window?: unknown }).window;
}

/* ------------------------------------------------------------------ */
/* 纯函数：归一化                                                      */
/* ------------------------------------------------------------------ */

test('normalizeServerBase：去空白与末尾斜杠、只收 http(s)、空/非法=离线', () => {
  assert.equal(normalizeServerBase('http://192.168.1.5:3100/'), 'http://192.168.1.5:3100');
  assert.equal(normalizeServerBase('  https://health.example.com///  '), 'https://health.example.com');
  assert.equal(normalizeServerBase('http://host:3100/base/'), 'http://host:3100/base');

  // 非法协议/裸域名/空串一律视为离线（空串）
  assert.equal(normalizeServerBase('example.com'), '');
  assert.equal(normalizeServerBase('ftp://192.168.1.5:21'), '');
  assert.equal(normalizeServerBase('ws://host'), '');
  assert.equal(normalizeServerBase('http://'), '');
  assert.equal(normalizeServerBase(''), '');
  assert.equal(normalizeServerBase('   '), '');
  assert.equal(normalizeServerBase(null), '');
  assert.equal(normalizeServerBase(123), '');
  assert.equal(normalizeServerBase(undefined), '');
});

/* ------------------------------------------------------------------ */
/* 无 window（Node / SSR）：安全降级                                    */
/* ------------------------------------------------------------------ */

test('无 window（Node/SSR）：读=离线、不抛、apiUrl 回相对路径', () => {
  clearWindow();
  assert.equal(getServerBase(), '');
  assert.equal(hasServer(), false);
  assert.equal(apiUrl('/api/health/stream'), '/api/health/stream');
  // 不带前导斜杠也补上
  assert.equal(apiUrl('api/health/live'), '/api/health/live');
  // set 不抛，返回归一化值但记不住
  assert.equal(setServerBase('http://192.168.1.5:3100/'), 'http://192.168.1.5:3100');
  assert.equal(getServerBase(), '');
  assert.equal(setServerBase(''), '');
});

/* ------------------------------------------------------------------ */
/* 有 window：set/get 往返 + apiUrl                                     */
/* ------------------------------------------------------------------ */

test('有 window：set/get 往返、hasServer、apiUrl 拼绝对地址', () => {
  const map = installWindow();
  try {
    assert.equal(getServerBase(), '');
    assert.equal(hasServer(), false);
    assert.equal(apiUrl('/api/x'), '/api/x', '网页端没 base 时保持同源相对路径');

    assert.equal(setServerBase('http://192.168.1.3:3100/'), 'http://192.168.1.3:3100');
    assert.equal(map.get(KEY), 'http://192.168.1.3:3100');
    assert.equal(getServerBase(), 'http://192.168.1.3:3100');
    assert.equal(hasServer(), true);
    assert.equal(apiUrl('/api/health/stream'), 'http://192.168.1.3:3100/api/health/stream');
    assert.equal(apiUrl('api/health/live'), 'http://192.168.1.3:3100/api/health/live');

    // 空串 = 切回离线模式：键要删掉，apiUrl 回到相对路径
    assert.equal(setServerBase(''), '');
    assert.equal(map.has(KEY), false);
    assert.equal(getServerBase(), '');
    assert.equal(hasServer(), false);
    assert.equal(apiUrl('/api/x'), '/api/x');

    // 非法值同样 = 离线，不落盘
    assert.equal(setServerBase('ftp://nope'), '');
    assert.equal(map.has(KEY), false);
  } finally {
    clearWindow();
  }
});

test('window.localStorage 读/写抛异常（隐私模式）：安全回离线，不抛', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError: localStorage disabled');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  (globalThis as { window?: unknown }).window = { localStorage: throwingStorage };
  try {
    assert.equal(getServerBase(), '');
    assert.equal(hasServer(), false);
    assert.equal(apiUrl('/api/x'), '/api/x');
    // 写失败仍返回归一化值（本次可用，只是记不住）
    assert.equal(setServerBase('http://host:3100/'), 'http://host:3100');
  } finally {
    clearWindow();
  }
});

test('已有的非法历史值（手工改 localStorage）：读出来按离线处理', () => {
  installWindow({ [KEY]: 'not-a-url' });
  try {
    assert.equal(getServerBase(), '');
    assert.equal(hasServer(), false);
  } finally {
    clearWindow();
  }
});
