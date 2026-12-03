import type { Page, ConsoleMessage } from '@playwright/test';

/**
 * 控制台错误收集器
 *
 * 为什么需要过滤：侦察确认了两类**与页面代码无关**的噪音，它们会让"0 console error"
 * 这条断言变成永假，从而毫无价值：
 *
 *   1. `/favicon.ico` → 404。站点没有 favicon，浏览器自动请求必然 404。
 *   2. `http://127.0.0.1:8790/status`、`/events` → ERR_CONNECTION_REFUSED。
 *      这是 dev 用的遥测/同步探针端口（`/workouts` 页会去打），4200 这个构建里没起。
 *
 * 这两类不是"页面坏了"，是"环境缺一个可选依赖"。把它们算进断言只会训练人忽略红灯。
 * 真正的 JS 异常（TypeError / 未捕获 promise）不会被过滤，仍然会让用例失败。
 */
const IGNORED_PATTERNS: RegExp[] = [
  /favicon\.ico/i,
  /127\.0\.0\.1:8790\//,
  /ERR_CONNECTION_REFUSED.*8790/i,
];

export function isNoise(text: string): boolean {
  return IGNORED_PATTERNS.some((re) => re.test(text));
}

export interface ErrorCollector {
  errors: string[];
  pageErrors: string[];
}

/**
 * 挂上收集器，返回可断言的桶。
 * console 的 `error` 级 + 未捕获异常分别收集 —— 后者更严重，单独列出来便于定位。
 */
export function collectErrors(page: Page): ErrorCollector {
  const bucket: ErrorCollector = { errors: [], pageErrors: [] };

  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (isNoise(text)) return;
    const loc = msg.location()?.url ?? '';
    if (isNoise(loc)) return;
    bucket.errors.push(`${text}${loc ? ` @ ${loc}` : ''}`);
  });

  page.on('pageerror', (err) => {
    if (isNoise(err.message)) return;
    bucket.pageErrors.push(err.message);
  });

  return bucket;
}

/** 12 条受测路由。顺序与需求给定的顺序一致，便于对照。 */
export const ROUTES = [
  { path: '/', name: '今日' },
  { path: '/workouts', name: '运动' },
  { path: '/workouts/all', name: '全部记录' },
  { path: '/nutrition', name: '饮食' },
  { path: '/body', name: '身体' },
  { path: '/stats', name: '统计' },
  { path: '/foods', name: '食材库' },
  { path: '/recipes', name: '菜谱' },
  { path: '/cycle', name: '周期' },
  { path: '/shopping', name: '购物清单' },
  { path: '/me', name: '我的' },
  { path: '/settings', name: '设置' },
] as const;

/**
 * 主要内容的可见文本长度。
 *
 * 用 `innerText` 而非 `textContent`：后者会把 `display:none` 的
 * 预渲染/骨架文本也算进去，让"页面有内容"变成永真。
 */
export async function mainTextLength(page: Page): Promise<number> {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    if (!main) return 0;
    return (main as HTMLElement).innerText.replace(/\s+/g, ' ').trim().length;
  });
}

/** 等页面稳定：网络空闲 + 字体就绪，避免动画/字体加载中的中间态断言。 */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
}
