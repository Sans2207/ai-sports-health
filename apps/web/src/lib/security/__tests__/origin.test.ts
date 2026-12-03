/**
 * 同源校验 · 纯逻辑自测
 *
 * 只测 `origin.ts` 的判定矩阵：Sec-Fetch-Site / Origin / 无 Origin / 非法值。
 * 全部用构造出来的 Request，不碰真实网络。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertSameOrigin, checkSameOrigin, selfOriginFromEnv } from '../origin.ts';

const SELF = 'https://app.example.com';

function makeRequest(method: string, headers: Record<string, string> = {}, url = `${SELF}/api/x`): Request {
  return new Request(url, { method, headers });
}

/* ------------------------- 安全方法直接放行 ------------------------- */

test('GET / HEAD 不做来源校验（安全方法）', () => {
  for (const method of ['GET', 'HEAD']) {
    const r = checkSameOrigin(makeRequest(method, { origin: 'https://evil.com' }), SELF);
    assert.equal(r.ok, true, `${method} 应放行`);
    assert.equal(r.reason, 'safe_method');
  }
});

test('OPTIONS（预检）不被误伤', () => {
  const r = checkSameOrigin(makeRequest('OPTIONS', { origin: 'https://evil.com' }), SELF);
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'safe_method');
});

/* ------------------------- Sec-Fetch-Site ------------------------- */

test('Sec-Fetch-Site: same-origin → 放行', () => {
  const r = checkSameOrigin(makeRequest('POST', { 'sec-fetch-site': 'same-origin' }), SELF);
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'sec_fetch_site_ok');
});

test('Sec-Fetch-Site: none → 放行（地址栏直接输入 / 服务端调用）', () => {
  const r = checkSameOrigin(makeRequest('POST', { 'sec-fetch-site': 'none' }), SELF);
  assert.equal(r.ok, true);
});

test('Sec-Fetch-Site: cross-site → 拒绝（即使带了看似合法的 Origin）', () => {
  const r = checkSameOrigin(
    makeRequest('POST', { 'sec-fetch-site': 'cross-site', origin: SELF }),
    SELF,
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'cross_site');
});

test('Sec-Fetch-Site 大小写不敏感', () => {
  const r = checkSameOrigin(makeRequest('POST', { 'sec-fetch-site': 'Cross-Site' }), SELF);
  assert.equal(r.ok, false);
});

test('Sec-Fetch-Site: same-site 且 Origin 同源 → 放行', () => {
  const r = checkSameOrigin(
    makeRequest('POST', { 'sec-fetch-site': 'same-site', origin: SELF }),
    SELF,
  );
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'same_origin');
});

test('Sec-Fetch-Site: same-site 但 Origin 跨子域 → 拒绝', () => {
  // 这正是 Cookie SameSite=Lax 挡不住的情况（same-site 但不同 origin）
  const r = checkSameOrigin(
    makeRequest('POST', { 'sec-fetch-site': 'same-site', origin: 'https://evil.example.com' }),
    SELF,
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'origin_mismatch');
});

test('Sec-Fetch-Site: same-site 且完全没有 Origin → 拒绝（可疑）', () => {
  const r = checkSameOrigin(makeRequest('POST', { 'sec-fetch-site': 'same-site' }), SELF);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'same_site_without_origin');
});

/* ----------------------------- Origin ----------------------------- */

test('Origin 与自身源一致 → 放行', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: SELF }), SELF);
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'same_origin');
});

test('Origin 不一致 → 拒绝', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: 'https://evil.com' }), SELF);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'origin_mismatch');
  assert.ok(r.message.length > 0, '拒绝时要给用户可读文案');
});

test('端口不同算不同源', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: 'https://app.example.com:8443' }), SELF);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'origin_mismatch');
});

test('协议不同算不同源（http vs https）', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: 'http://app.example.com' }), SELF);
  assert.equal(r.ok, false);
});

/* --------------------------- 无 Origin --------------------------- */

test('完全没有 Origin → 放行（curl / 服务端到服务端 / 离线队列回放）', () => {
  const r = checkSameOrigin(makeRequest('POST'), SELF);
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'no_origin');
});

/* --------------------------- 非法输入 --------------------------- */

test('Origin 是非法字符串 → 拒绝', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: 'not-a-url' }), SELF);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid_origin');
});

test('自身源解析不出来 → 拒绝（安全侧默认）', () => {
  // 真实的 Request 构造函数会拒绝非法 URL，所以这里用最小替身对象
  // 直接打那条防御性分支：checkSameOrigin 只读 method / headers.get / url
  const weird = {
    method: 'POST',
    url: 'not-an-absolute-url',
    headers: new Headers({ origin: 'https://whatever.com' }),
  } as unknown as Request;

  const r = checkSameOrigin(weird);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unknown_self_origin');
});

test('未显式传 selfOrigin 时从 request.url 推导', () => {
  const r = checkSameOrigin(makeRequest('POST', { origin: 'https://app.example.com' }));
  assert.equal(r.ok, true, '应能自己推出 https://app.example.com');
  assert.equal(r.reason, 'same_origin');
});

/* ------------------------ assertSameOrigin ------------------------ */

test('assertSameOrigin：通过时返回 null', () => {
  assert.equal(assertSameOrigin(makeRequest('POST', { origin: SELF }), SELF), null);
});

test('assertSameOrigin：拒绝时返回 403 + JSON 错误体 + 稳定标识头', async () => {
  const res = assertSameOrigin(makeRequest('POST', { origin: 'https://evil.com' }), SELF);
  assert.ok(res instanceof Response, '应返回 Response');
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('x-origin-check'), 'origin_mismatch');

  const body = (await res.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, 'forbidden_origin');
  assert.ok(body.error.message.length > 0);
});

test('assertSameOrigin：GET 带恶意 Origin 也不拦（安全方法）', () => {
  assert.equal(assertSameOrigin(makeRequest('GET', { origin: 'https://evil.com' }), SELF), null);
});

/* ------------------------ selfOriginFromEnv ------------------------ */

test('selfOriginFromEnv：未配置返回 undefined', () => {
  const saved = process.env.APP_ORIGIN;
  delete process.env.APP_ORIGIN;
  try {
    assert.equal(selfOriginFromEnv(), undefined);
  } finally {
    if (saved !== undefined) process.env.APP_ORIGIN = saved;
  }
});

test('selfOriginFromEnv：取了 origin 部分（丢掉路径）', () => {
  const saved = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = 'https://app.example.com/some/path';
  try {
    assert.equal(selfOriginFromEnv(), 'https://app.example.com');
  } finally {
    if (saved !== undefined) process.env.APP_ORIGIN = saved;
    else delete process.env.APP_ORIGIN;
  }
});

test('selfOriginFromEnv：非法值返回 undefined（不抛错）', () => {
  const saved = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = 'not a url';
  try {
    assert.equal(selfOriginFromEnv(), undefined);
  } finally {
    if (saved !== undefined) process.env.APP_ORIGIN = saved;
    else delete process.env.APP_ORIGIN;
  }
});
