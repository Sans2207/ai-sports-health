import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/redesign-after';
mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:3500';

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 394, height: 875 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error' && !/8790|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push('console: ' + m.text()); });

await p.goto(BASE + '/workouts/plans', { waitUntil: 'networkidle' });
await p.waitForTimeout(600);

// 加三个动作（周一/周二/周三）
for (const [label, term] of [['给周一加一个动作', '硬拉'], ['给周二加一个动作', '卧推'], ['给周三加一个动作', '深蹲']]) {
  await p.getByRole('button', { name: label }).click();
  await p.waitForTimeout(300);
  await p.getByPlaceholder('搜索动作…').fill(term);
  await p.waitForTimeout(250);
  const item = p.locator('div[role="dialog"] li button').first();
  if (await item.count()) await item.click();
  await p.waitForTimeout(350);
}
// 收起最后一个展开项
await p.keyboard.press('Escape');
await p.waitForTimeout(200);

const pill = () => p.locator('div.fixed.bottom-24').count();

// ① 在页面顶部 → 浮动胶囊应出现
await p.evaluate(() => window.scrollTo(0, 0));
await p.waitForTimeout(700);
console.log('顶部时浮动胶囊可见 =', (await p.locator('div.fixed.bottom-24').isVisible().catch(() => false)));
await p.screenshot({ path: `${OUT}/m-plans-dirty-top.png` });

// ② 滚到底 → 底部按钮在视口里，浮动胶囊应消失
await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
await p.waitForTimeout(900);
const pillVisibleAtBottom = await p.locator('div.fixed.bottom-24').isVisible().catch(() => false);
console.log('底部时浮动胶囊可见 =', pillVisibleAtBottom);
await p.screenshot({ path: `${OUT}/m-plans-dirty-bottom.png` });

// ③ 真的点保存（验证 API 链路）——用 route 拦截避免真的往库里写
await p.route('**/api/plans', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { id: 1, message: '计划已保存' } }) }));
await p.getByRole('button', { name: '保存计划' }).click();
await p.waitForTimeout(1200);
const afterSave = await p.locator('div.fixed.bottom-24').count();
const body = await p.evaluate(() => document.body.innerText.includes('已是最新') || document.body.innerText.includes('有未保存的修改'));
console.log('保存后浮动胶囊数 =', afterSave, '/ 页脚文案还在 =', body);

console.log(errors.length ? 'ERRORS ' + JSON.stringify(errors) : 'no console errors');
await b.close();