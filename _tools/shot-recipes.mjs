/**
 * 菜谱列表页 v2 截图（一次性调试脚本，不属于交付物）
 *
 * 用法：
 *   node _tools/shot-recipes.mjs
 * 产物：_shots/r2/*.png
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'http://127.0.0.1:3500';
const OUT = '_shots/r2';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();

/**
 * 去掉 Next dev 的错误浮层。
 * 别的 agent 正在改详情页，仓库里出现的语法错误会让 dev overlay 盖满视口、
 * 并拦截所有点击（截图/交互都会失败）—— 那是别人的文件，不是本页的问题。
 */
async function hideDevOverlay(page) {
  await page.evaluate(() => {
    document.querySelectorAll('nextjs-portal').forEach((el) => el.remove());
  });
}

async function shot(name, { width, height, path = '/recipes', dark = false, before, fullPage = false }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme: dark ? 'dark' : 'light',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') errors.push(`${msg.type()}: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await hideDevOverlay(page);
  if (dark) {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(300);
  }
  if (before) await before(page);
  await page.waitForTimeout(400);
  await hideDevOverlay(page);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  console.log(`${name}: ${page.url()}`);
  if (errors.length) console.log('  CONSOLE:', errors.filter((e) => !e.includes('recipe-detail')).slice(0, 4).join('\n  '));
  await context.close();
}

await shot('desktop-1440', { width: 1440, height: 1000 });
await shot('mobile-390', { width: 390, height: 844 });
await shot('desktop-1440-dark', { width: 1440, height: 1000, dark: true });
await shot('mobile-390-dark', { width: 390, height: 844, dark: true });
await shot('mobile-filter-open', {
  width: 390,
  height: 844,
  before: async (page) => {
    await page.getByRole('button', { name: /筛选/ }).first().click();
    await page.waitForTimeout(400);
  },
});
await shot('mobile-filter-expanded', {
  width: 390,
  height: 844,
  path: '/recipes?flavor=%E8%BE%A3',
  before: async (page) => {
    await page.getByRole('button', { name: /筛选/ }).first().click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /^菜型/ }).click();
    await page.waitForTimeout(400);
  },
});
await shot('mobile-zero', {
  width: 390,
  height: 844,
  path: '/recipes?flavor=%E8%BE%A3&equipment=%E6%B6%B2%E6%B0%AE%E7%BD%90',
});
await shot('mobile-zero-count', {
  width: 390,
  height: 844,
  path: '/recipes?form=%E6%B1%A4%2F%E7%BE%B9',
  before: async (page) => {
    await page.getByRole('button', { name: /筛选/ }).first().click();
    await page.waitForTimeout(300);
    // 菜型默认展开（有选中）；再展开菜系，滚到它，看 0 计数项是不是"置灰但还在"
    await page.getByRole('dialog').locator('button[aria-expanded]').filter({ hasText: '菜系' }).first().click();
    await page.waitForTimeout(300);
    await page.getByRole('dialog').locator('div.overflow-y-auto').first().evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(300);
  },
});
await shot('mobile-drawer-dark', {
  width: 390,
  height: 844,
  dark: true,
  before: async (page) => {
    await page.getByRole('button', { name: /筛选/ }).first().click();
    await page.waitForTimeout(400);
  },
});
await shot('desktop-filtered', {
  width: 1440,
  height: 1000,
  path: '/recipes?flavor=%E8%BE%A3&kcal=350%E2%80%93500+%E5%8D%83%E5%8D%A1',
});
await shot('desktop-soup', {
  width: 1440,
  height: 1100,
  path: '/recipes?form=%E6%B1%A4%2F%E7%BE%B9',
});
await shot('desktop-sauce', {
  width: 1440,
  height: 1100,
  path: '/recipes?form=%E9%85%B1%E6%B1%81%2F%E8%B0%83%E5%91%B3%E6%B1%81',
});

await browser.close();