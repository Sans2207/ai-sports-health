import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/package.json');
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const BASE = 'http://127.0.0.1:3500';

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 394, height: 875 }, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

// ① 路由级断言（对齐 e2e/routes.spec.ts 的口径：唯一 h1 + main 文本量）
for (const url of ['/workouts/all', '/workouts/plans', '/workouts']) {
  await p.goto(BASE + url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(600);
  const info = await p.evaluate(() => ({
    h1Count: document.querySelectorAll('h1').length,
    h1: document.querySelector('h1')?.innerText?.trim() ?? '',
    mainText: (document.querySelector('main')?.innerText ?? '').replace(/\s+/g, ' ').trim().length,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  console.log(url, JSON.stringify(info));
}

// ② 抽屉打开态的无障碍
await p.goto(BASE + '/workouts/plans', { waitUntil: 'networkidle' });
await p.waitForTimeout(500);
await p.getByRole('button', { name: '给周二加一个动作' }).click();
await p.waitForTimeout(400);
await p.addScriptTag({ content: axeSource });
const dlg = await p.evaluate(async () => {
  const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
  return {
    violations: r.violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' ;; ')}`),
    dialogRole: document.querySelector('[role="dialog"]')?.getAttribute('aria-modal'),
    title: document.querySelector('[role="dialog"] h2, [role="dialog"] [id$="-title"]')?.textContent,
  };
});
console.log('dialog', JSON.stringify(dlg, null, 2));

// ③ 弹层里的触控目标尺寸（< 24px 会被 WCAG 2.2 AA 判违规，这里看着更严的 32px）
const small = await p.evaluate(() => {
  const nodes = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] input')];
  return nodes
    .map((n) => ({ tag: n.tagName, text: (n.textContent || n.getAttribute('aria-label') || '').slice(0, 16), h: Math.round(n.getBoundingClientRect().height) }))
    .filter((x) => x.h < 32);
});
console.log('smallTargets', JSON.stringify(small));

// ④ Escape 能关掉弹层
await p.keyboard.press('Escape');
await p.waitForTimeout(400);
console.log('dialogClosed', (await p.locator('[role="dialog"]').count()) === 0);

console.log(errors.length ? 'ERRORS ' + JSON.stringify(errors) : 'no console errors');
await b.close();