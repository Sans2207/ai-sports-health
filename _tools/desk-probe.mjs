/**
 * 桌面 Chromium 里按 **360×740**（= 手机 CSS 视口）跑同一份构建产物。
 *
 * ## 为什么要有这条路（回答"为什么一直过手机看"）
 *
 * 手机那条路（CDP over ADB）是**唯一真机**，但它慢：改一行 → 重新打 APK（6 分钟）
 * → 装机 → 重启 App → 截图。只为了看"这个卡片会不会挤"完全不值得。
 *
 * 而 APK 里的界面就是 `dist/` 里的静态文件。同一份文件用 Chromium 按同样的
 * CSS 视口（360 宽、dpr 3）打开，**布局、CSS、DOM、控制台**和手机上是同一套引擎
 * 家族（都是 Chromium/Blink），差异只剩：
 *   · 真实 WebView 的合成差异（比如毛玻璃/固定层的合成 bug）—— 这类必须过手机
 *   · 触摸、safe-area、蓝牙、WebView 版本差异 —— 必须过手机
 *
 * 所以分工是：**布局/样式/交互逻辑用这里快速迭代，真机只做终验**。
 *
 * 用法：
 *   node _tools/desk-probe.mjs                 # 走查全部路由
 *   node _tools/desk-probe.mjs /ai /stats      # 只看指定几页
 */

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.APP_URL || 'http://localhost:4173';
const OUT = 'D:\\baiduwangpandl\\personalWork\\软件\\_shots\\desk';
mkdirSync(OUT, { recursive: true });

/** 与手机一致的 CSS 视口：360 宽；DPR 3（vivo X300 Pro 是 1260/3.5≈360） */
const VIEWPORT = { width: 360, height: 740 };
const DPR = 3;

const ALL_ROUTES = [
  ['/', 'today'],
  ['/workouts', 'workouts'],
  ['/nutrition', 'nutrition'],
  ['/me', 'me'],
  ['/band', 'band'],
  ['/workouts/all', 'workouts-all'],
  ['/workouts/new', 'workouts-new'],
  ['/workouts/plans', 'workouts-plans'],
  ['/workouts/import', 'workouts-import'],
  ['/stats', 'stats'],
  ['/map', 'map'],
  ['/nutrition/diary', 'nutrition-diary'],
  ['/nutrition/targets', 'nutrition-targets'],
  ['/recipes', 'recipes'],
  ['/recipes/new', 'recipes-new'],
  ['/foods', 'foods'],
  ['/pantry', 'pantry'],
  ['/shopping', 'shopping'],
  ['/mealplan', 'mealplan'],
  ['/dishes', 'dishes'],
  ['/body', 'body'],
  ['/cycle', 'cycle'],
  ['/tools', 'tools'],
  ['/settings', 'settings'],
  ['/ai', 'ai'],
];

const args = process.argv.slice(2);
const targets = args.length
  ? ALL_ROUTES.filter(([r]) => args.some((a) => r === a || r.includes(a)))
  : ALL_ROUTES;

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: VIEWPORT,
  deviceScaleFactor: DPR,
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
});
const page = await ctx.newPage();

const errors = [];
page.on('pageerror', (e) => errors.push(`PAGEERROR ${e.message.slice(0, 200)}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`CONSOLE ${m.text().slice(0, 200)}`);
});

let bad = 0;
for (const [route, slug] of targets) {
  errors.length = 0;
  await page.goto(`${BASE}/#${route}`, { waitUntil: 'domcontentloaded' });
  /* 等首屏数据（本地 API 探测 + 一次 fetch），固定 2.4s 与真机走查同口径 */
  await page.waitForTimeout(Number(process.env.WAIT_MS || 2400));

  const info = await page.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const text = (main.innerText || '').replace(/\s+/g, ' ').trim();
    const de = document.documentElement;
    /* 找出所有横向溢出容器的元素，便于定位 */
    /*
     * 只报「真溢出」：`overflow-x` 是 auto/scroll/hidden 的容器（横向滚动的筛选条、
     * 全出血图表）本来就该比可视区宽，不算问题。上一版把这类也报出来，噪声很大。
     */
    const wide = [...document.querySelectorAll('main *')]
      .filter((e) => {
        if (e.clientWidth <= 0 || e.scrollWidth - e.clientWidth <= 2) return false;
        const ox = getComputedStyle(e).overflowX;
        return ox !== 'auto' && ox !== 'scroll' && ox !== 'hidden';
      })
      .slice(0, 4)
      .map((e) => `${e.tagName.toLowerCase()}.${(e.className || '').toString().split(' ')[0]}+${e.scrollWidth - e.clientWidth}px`);
    return {
      len: text.length,
      notFound: text.includes('这个页面还没接进来'),
      overflow: de.scrollWidth - de.clientWidth,
      wide,
      text: text.slice(0, 150),
      routeEnter: !!document.querySelector('.route-enter'),
    };
  });

  await page.screenshot({ path: join(OUT, `${slug}.png`), fullPage: false });

  const flags = [
    info.notFound ? '未接' : '',
    info.len < 6 ? '空' : '',
    info.overflow > 1 ? `溢出${info.overflow}px` : '',
    info.routeEnter ? '' : '无进场动画',
    errors.length ? `报错${errors.length}` : '',
  ].filter(Boolean);

  if (flags.length) bad++;
  console.log(
    `  ${route.padEnd(22)} ${String(info.len).padStart(4)}字  ${flags.length ? '⚠ ' + flags.join(' ') : 'OK'}  ${info.text.slice(0, 32)}`,
  );
  if (info.wide.length) console.log(`      内部横向溢出: ${info.wide.join(', ')}`);
  for (const e of errors.slice(0, 2)) console.log(`      ${e}`);
}

console.log(bad === 0 ? `\n  ✅ ${targets.length} 页：有内容、无报错、无横向溢出、有进场动画` : `\n  共 ${bad} 页需处理`);
await browser.close();