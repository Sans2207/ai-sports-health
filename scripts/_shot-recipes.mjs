/**
 * 菜谱 v2 截图验证（列表 / 列表筛选 / 详情 / 烹饪模式 / 深色）
 * 用法：node scripts/_shot-recipes.mjs [slug]
 * 产物：_shots/recipes/*.png
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:3500';
const SLUG = process.argv[2] || '粤式炒饭';
const OUT = '_shots/recipes';
mkdirSync(OUT, { recursive: true });

const errs = [];
const browser = await chromium.launch();

async function shot(name, url, { width, height, dark = false, full = false, act } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: width || 1440, height: height || 900 },
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`[${name}] console: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => errs.push(`[${name}] pageerror: ${String(e).slice(0, 200)}`));
  await page.goto(BASE + url, { waitUntil: 'networkidle', timeout: 60000 });
  if (dark) {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(500);
  }
  if (act) await act(page);
  await page.waitForTimeout(400);
  const file = `${OUT}/${name}.png`;
  await page.screenshot({ path: file, fullPage: full });
  console.log(`✓ ${file}`);
  await ctx.close();
  return file;
}

const dps = { width: 1440, height: 950 };
const mb = { width: 390, height: 844 };

// 1. 列表 · 桌面
await shot('01-list-desktop', '/recipes', { ...dps });
// 2. 列表 · 手机
await shot('02-list-mobile', '/recipes', { ...mb });
// 3. 列表 · 深色
await shot('03-list-dark', '/recipes', { ...dps, dark: true });
// 4. 筛选：带 2 个条件
await shot('04-list-filtered', '/recipes?flavor=%E8%BE%9B', { ...dps });
// 5. 手机端打开筛选抽屉（点「筛选」按钮）
await shot('05-filter-sheet', '/recipes', {
  ...mb,
  act: async (page) => {
    const btn = page.locator('button:has-text("筛选"), [aria-label*="筛选"]').first();
    if (await btn.count()) {
      await btn.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
    } else {
      errs.push('[05] 找不到「筛选」按钮');
    }
  },
});
// 6. 详情 · 桌面
await shot('06-detail-desktop', `/recipes/${encodeURIComponent(SLUG)}`, { ...dps, full: true });
// 7. 详情 · 手机
await shot('07-detail-mobile', `/recipes/${encodeURIComponent(SLUG)}`, { ...mb, full: true });
// 8. 详情 · 深色
await shot('08-detail-dark', `/recipes/${encodeURIComponent(SLUG)}`, { ...dps, dark: true, full: true });
// 9. 烹饪模式
await shot('09-cook', `/recipes/${encodeURIComponent(SLUG)}?cook=1`, { ...mb });

console.log('\n' + JSON.stringify({ errs }, null, 2));
writeFileSync(`${OUT}/report.json`, JSON.stringify({ errs }, null, 2));
await browser.close();
