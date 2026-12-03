import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/redesign-after';
mkdirSync(OUT, { recursive: true });

const BASE = 'http://127.0.0.1:3500';

const b = await chromium.launch();

async function shoot(name, url, { w = 394, h = 875, dark = false, full = false, scrollY = 0, scale = 2 } = {}) {
  const ctx = await b.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: scale,
    colorScheme: dark ? 'dark' : 'light',
    isMobile: w < 700,
    hasTouch: w < 700,
  });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  if (dark) {
    await p.addInitScript(() => {
      try { localStorage.setItem('theme', 'dark'); } catch {}
    });
  }
  await p.goto(BASE + url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(700);
  if (scrollY) {
    await p.evaluate((y) => window.scrollTo(0, y), scrollY);
    await p.waitForTimeout(500);
  }
  await p.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
  const info = await p.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    docH: document.documentElement.scrollHeight,
    theme: document.documentElement.getAttribute('data-theme'),
  }));
  console.log(name, JSON.stringify(info), errors.length ? 'ERRORS:' + JSON.stringify(errors) : 'ok');
  await ctx.close();
}

await shoot('m-all-empty', '/workouts/all', { full: true });
await shoot('m-all-all-top', '/workouts/all?period=all');
await shoot('m-all-all-scrolled', '/workouts/all?period=all', { scrollY: 900 });
await shoot('m-plans', '/workouts/plans', { full: true });
await shoot('d-all', '/workouts/all?period=all', { w: 1440, h: 1000 });
await shoot('d-plans', '/workouts/plans', { w: 1440, h: 1000 });
await shoot('m-all-dark', '/workouts/all?period=all', { dark: true, full: false });
await shoot('m-plans-dark', '/workouts/plans', { dark: true, full: true });

await b.close();