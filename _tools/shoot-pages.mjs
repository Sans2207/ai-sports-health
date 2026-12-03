import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

/**
 * 运动模块各页的移动端截图（394×875，与原型同尺寸）。
 * 用法：node _tools/shoot-pages.mjs [路由名...]
 */
const BASE = 'http://localhost:3500';
const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/pages';

const ROUTES = {
  workouts: '/workouts',
  band: '/band',
  all: '/workouts/all',
  detail: '/workouts/531',
  plans: '/workouts/plans',
  stats: '/stats',
  map: '/map',
  new: '/workouts/new',
  import: '/workouts/import',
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
  if (m.type() === 'error') problems.push(`[console] ${m.text().slice(0, 220)}`);
});

for (const key of list) {
  const path = ROUTES[key];
  if (!path) {
    console.log(`skip unknown route ${key}`);
    continue;
  }
  problems.length = 0;
  await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 90000 });
  await page.waitForTimeout(2200);

  const metrics = await page.evaluate(() => {
    const main = document.querySelector('main');
    const h1 = [...document.querySelectorAll('h1')].map((n) => n.textContent.trim()).filter(Boolean);
    return {
      hasMain: !!main,
      h1Count: h1.length,
      h1: h1[0] ?? null,
      textLen: main ? main.innerText.trim().length : 0,
      scrollH: document.documentElement.scrollHeight,
      clientW: document.documentElement.clientWidth,
      scrollW: document.documentElement.scrollWidth,
    };
  });

  await page.screenshot({ path: `${OUT}/${key}.png`, fullPage: false });
  await page.screenshot({ path: `${OUT}/${key}-full.png`, fullPage: true });

  const flags = [];
  if (!metrics.hasMain) flags.push('NO <main>');
  if (metrics.h1Count !== 1) flags.push(`h1=${metrics.h1Count}`);
  if (metrics.textLen <= 100) flags.push(`textLen=${metrics.textLen}`);
  if (metrics.scrollW > metrics.clientW + 1) flags.push(`横向溢出 ${metrics.scrollW}>${metrics.clientW}`);
  if (problems.length > 0) flags.push(`${problems.length} 个控制台错误`);

  console.log(
    JSON.stringify({ key, path, h1: metrics.h1, textLen: metrics.textLen, scrollH: metrics.scrollH, flags }),
  );
  for (const p of problems.slice(0, 4)) console.log('    ' + p);
}

await browser.close();
