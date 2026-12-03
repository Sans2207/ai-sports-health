import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

/**
 * 全站移动端巡检（394×875，与手环页原型同尺寸）。
 *
 * 原来只覆盖运动模块 9 页。现在扩到**全部 37 页**，用途是给"整体风格统一"
 * 提供一份可对照的基线：每一页同时收集
 *
 *   · 结构指标（有没有 <main>、h1 个数、文字量、横向溢出）
 *   · 视觉令牌指标（把页面上真实用到的字号/圆角/间距取样统计）
 *
 * 单看截图判断"不统一"太主观；把实际令牌分布列出来才知道哪几页在
 * 自己另搞一套（比如某页用 `rounded-[14px]` 而不是 `--r-md`）。
 *
 * 用法：node _tools/shoot-all-pages.mjs [路由名...]
 */
const BASE = process.env.APP_URL || 'http://localhost:3500';
const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/all';

const ROUTES = {
  today: '/',
  workouts: '/workouts',
  band: '/band',
  all: '/workouts/all',
  detail: '/workouts/531',
  plans: '/workouts/plans',
  stats: '/stats',
  map: '/map',
  new: '/workouts/new',
  import: '/workouts/import',
  body: '/body',
  profile: '/body/profile',
  cycle: '/cycle',
  dishes: '/dishes',
  foods: '/foods',
  me: '/me',
  household: '/me/household',
  notifications: '/me/notifications',
  mealplan: '/mealplan',
  nutrition: '/nutrition',
  diary: '/nutrition/diary',
  targets: '/nutrition/targets',
  pantry: '/pantry',
  recipes: '/recipes',
  recipe: '/recipes/1',
  bulk: '/recipes/import/bulk',
  photo: '/recipes/import/photo',
  url: '/recipes/import/url',
  'recipe-new': '/recipes/new',
  settings: '/settings',
  ai: '/settings/ai',
  shopping: '/shopping',
  tools: '/tools',
  bmi: '/tools/bmi-calculator',
  calcalc: '/tools/calorie-calculator',
  ai_chat: '/ai',
};

const wanted = process.argv.slice(2);
const list = wanted.length > 0 ? wanted : Object.keys(ROUTES);

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 394, height: 875 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const page = await ctx.newPage();

const problems = [];
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') problems.push(`[console] ${m.text().slice(0, 200)}`);
});

const rows = [];

for (const key of list) {
  const path = ROUTES[key];
  if (!path) {
    console.log(`skip unknown route ${key}`);
    continue;
  }
  problems.length = 0;

  try {
    await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 90000 });
  } catch {
    rows.push({ key, path, loadError: true });
    console.log(JSON.stringify({ key, path, loadError: true }));
    continue;
  }
  await page.waitForTimeout(2000);

  /*
   * 取样页面上真实生效的视觉令牌。
   *
   * 只看**可见的文本节点与其祖先的卡片/按钮**，不采全 DOM：
   * 不可见元素（隐藏面板、折叠内容）会把分布带偏。
   */
  const m = await page.evaluate(() => {
    const main = document.querySelector('main');
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const h1s = [...document.querySelectorAll('h1')].filter(visible).map((n) => n.textContent.trim());
    const fontSizeSet = new Set();
    const radiusSet = new Set();
    const cardCount = 0;
    let cardN = 0;

    for (const el of document.querySelectorAll('main *')) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      const own = (el.textContent ?? '').trim();
      /* 只收"自己直接有文字"的元素，避免父容器把子元素的字号也算进来 */
      if (own.length > 0) {
        const dir = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
        if (dir) fontSizeSet.add(cs.fontSize);
      }
      const cls = String(el.className?.baseVal ?? el.className ?? '');
      if (cs.borderRadius && cs.borderRadius !== '0px' && (cls.includes('card') || cls.includes('ash-'))) {
        radiusSet.add(cs.borderRadius);
      }
      if (cls.includes('ash-card') || cls.includes('wk-card')) cardN += 1;
    }

    // 横向溢出检查：找出真正超出的元素
    const vw = document.documentElement.clientWidth;
    const over = [];
    for (const el of document.querySelectorAll('main *')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 && r.width > 8) {
        over.push(`${el.tagName.toLowerCase()}.${String(el.className ?? '').slice(0, 40)} +${Math.round(r.right - vw)}px`);
      }
    }

    return {
      hasMain: !!main,
      h1: h1s[0] ?? null,
      h1Count: h1s.length,
      textLen: main ? main.innerText.trim().length : 0,
      scrollH: document.documentElement.scrollHeight,
      scrollW: document.documentElement.scrollWidth,
      clientW: vw,
      fontSizes: [...fontSizeSet].sort(),
      radii: [...radiusSet].sort(),
      cardN,
      over: over.slice(0, 5),
    };
  });

  await page.screenshot({ path: `${OUT}/${key}.png`, fullPage: false });
  await page.screenshot({ path: `${OUT}/${key}-full.png`, fullPage: true });

  const flags = [];
  if (!m.hasMain) flags.push('NO_MAIN');
  if (m.h1Count === 0) flags.push('NO_H1');
  if (m.h1Count > 1) flags.push(`H1_${m.h1Count}`);
  if (m.textLen <= 100) flags.push(`textLen=${m.textLen}`);
  if (m.scrollW > m.clientW + 1) flags.push(`OVERFLOW_${m.scrollW}>${m.clientW}`);
  if (m.over.length > 0) flags.push(`${m.over.length}_overflowEl`);
  if (problems.length > 0) flags.push(`${problems.length}_consoleErr`);

  rows.push({ key, path, ...m, flags, problems: problems.slice(0, 3) });

  console.log(
    JSON.stringify({
      key,
      path,
      h1: m.h1,
      textLen: m.textLen,
      scrollH: m.scrollH,
      fonts: m.fontSizes.length,
      radii: m.radii,
      cardN: m.cardN,
      flags,
    }),
  );
}

const bad = rows.filter((r) => !r.loadError && r.flags && r.flags.length > 0);
console.log('\n=== 汇总 ===');
console.log(`总页数 ${rows.length}，有问题 ${bad.length}`);
for (const b of bad) {
  console.log(`  ${b.key.padEnd(14)} ${(b.flags ?? []).join(' ')}`);
  for (const p of b.problems ?? []) console.log(`      ${p}`);
}

/* 令牌分布：找出"自己另搞一套"的页 */
console.log('\n=== 圆角取值分布（不一致的页最容易在这里露出来）===');
const byRadius = new Map();
for (const r of rows) {
  if (r.loadError || !r.radii) continue;
  for (const rad of r.radii) {
    if (!byRadius.has(rad)) byRadius.set(rad, []);
    byRadius.get(rad).push(r.key);
  }
}
for (const [rad, keys] of [...byRadius.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`  ${rad.padEnd(30)} ${keys.length} 页  ${keys.slice(0, 8).join(',')}${keys.length > 8 ? '…' : ''}`);
}

console.log('\n=== 字号取值分布 ===');
const byFont = new Map();
for (const r of rows) {
  if (r.loadError || !r.fontSizes) continue;
  for (const fs of r.fontSizes) {
    if (!byFont.has(fs)) byFont.set(fs, []);
    byFont.get(fs).push(r.key);
  }
}
for (const [fs, keys] of [...byFont.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20)) {
  console.log(`  ${fs.padEnd(12)} ${keys.length} 页`);
}

console.log(`\n截图目录：${OUT}`);

await browser.close();
