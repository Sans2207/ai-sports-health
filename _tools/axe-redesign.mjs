import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('D:/baiduwangpandl/personalWork/软件/ai-sports-health/package.json');
const axePath = require.resolve('axe-core/axe.min.js');
const axeSource = readFileSync(axePath, 'utf8');

const BASE = 'http://127.0.0.1:3500';
const PAGES = ['/workouts/all', '/workouts/all?period=all', '/workouts/plans'];

const b = await chromium.launch();
for (const [w, h, label] of [
  [394, 875, 'mobile'],
  [1440, 1000, 'desktop'],
]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  for (const url of PAGES) {
    await p.goto(BASE + url, { waitUntil: 'networkidle' });
    await p.waitForTimeout(700);
    await p.addScriptTag({ content: axeSource });
    const res = await p.evaluate(async () => {
      // eslint-disable-next-line no-undef
      const r = await axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      });
      return r.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' | ' + (n.failureSummary || '').split('\n')[1]),
      }));
    });
    console.log(`\n=== ${label} ${url} ===`);
    if (res.length === 0) console.log('no violations');
    for (const v of res) console.log(`${v.impact} ${v.id}: ${v.nodes.join(' ;; ')}`);
  }
  await ctx.close();
}
await b.close();