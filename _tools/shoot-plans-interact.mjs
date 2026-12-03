import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/redesign-after';
mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:3500';

const b = await chromium.launch();
const ctx = await b.newContext({
  viewport: { width: 394, height: 875 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await p.goto(BASE + '/workouts/plans', { waitUntil: 'networkidle' });
await p.waitForTimeout(600);

// 1) 打开动作抽屉
await p.getByRole('button', { name: '给周二加一个动作' }).click();
await p.waitForTimeout(400);
await p.screenshot({ path: `${OUT}/m-plans-picker.png` });

// 2) 搜索
await p.getByPlaceholder('搜索动作…').fill('卧推');
await p.waitForTimeout(300);
await p.screenshot({ path: `${OUT}/m-plans-picker-search.png` });

// 3) 选中第一个动作
await p.locator('div[role="dialog"] li button').first().click();
await p.waitForTimeout(500);
await p.screenshot({ path: `${OUT}/m-plans-slot-open.png` });

// 4) 再加两个动作到周一、周三
for (const [label, term] of [['给周一加一个动作', '硬拉'], ['给周三加一个动作', '深蹲']]) {
  await p.getByRole('button', { name: label }).click();
  await p.waitForTimeout(300);
  await p.getByPlaceholder('搜索动作…').fill(term);
  await p.waitForTimeout(250);
  const item = p.locator('div[role="dialog"] li button').first();
  if (await item.count()) await item.click();
  await p.waitForTimeout(350);
}

// 5) 收起展开项 → 全页（含浮动保存胶囊）
await p.keyboard.press('Escape');
await p.waitForTimeout(200);
await p.evaluate(() => window.scrollTo(0, 0));
await p.waitForTimeout(500);
await p.screenshot({ path: `${OUT}/m-plans-filled.png`, fullPage: true });

const state = await p.evaluate(() => ({
  dirtyBarVisible: !!document.querySelector('.fixed.bottom-24'),
  slots: [...document.querySelectorAll('main button[aria-expanded]')].map((b) => b.innerText.replace(/\s+/g, ' ')),
  rowHeights: [...document.querySelectorAll('main li')]
    .filter((li) => li.querySelector('input[aria-label$="训练主题"]'))
    .map((li) => Math.round(li.getBoundingClientRect().height)),
  overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}));
console.log(JSON.stringify(state, null, 2));
console.log(errors.length ? 'ERRORS ' + JSON.stringify(errors) : 'no console errors');
await b.close();