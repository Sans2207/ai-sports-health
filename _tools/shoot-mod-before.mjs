import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/mod-before';
mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:3500';

const ROUTES = [
  ['w-overview', '/workouts'],
  ['w-stats', '/stats'],
  ['w-map', '/map'],
  ['w-import', '/workouts/import'],
  ['w-new', '/workouts/new'],
];

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 394, height: 875 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error' && !/8790|ERR_CONNECTION_REFUSED/.test(m.text())) errs.push('console: ' + m.text()); });

for (const [name, url] of ROUTES) {
  await p.goto(BASE + url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  await p.screenshot({ path: `${OUT}/${name}.png` });
  const meta = await p.evaluate(() => ({
    h1: document.querySelector('h1')?.innerText?.trim(),
    textLen: (document.querySelector('main')?.innerText ?? '').replace(/\s+/g, ' ').length,
    docH: document.documentElement.scrollHeight,
  }));
  console.log(name, JSON.stringify(meta));
}

// 记录详情：先拿一条真实 id
await p.goto(BASE + '/workouts/all?period=all', { waitUntil: 'networkidle' });
await p.waitForTimeout(800);
const href = await p.evaluate(() => {
  const rows = [...document.querySelectorAll('main a[href^="/workouts/"]')];
  const hit = rows.map((a) => a.getAttribute('href')).find((h) => /^\/workouts\/\d+/.test(h ?? ''));
  return hit ?? null;
});
console.log('detail href =', href);
if (href) {
  await p.goto(BASE + href, { waitUntil: 'networkidle' });
  await p.waitForTimeout(900);
  await p.screenshot({ path: `${OUT}/w-detail.png` });
  console.log('w-detail ok', href);
}

console.log(errs.length ? 'ERRORS ' + JSON.stringify(errs.slice(0, 5)) : 'no console errors');
await b.close();