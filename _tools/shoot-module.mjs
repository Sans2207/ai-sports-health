import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/module';
mkdirSync(OUT, { recursive: true });
const FILE = 'file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/_redesign/workouts-module.html';

const b = await chromium.launch();
const p = await b.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 2 }).then((c) => c.newPage());
const errs = [];
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

await p.goto(FILE, { waitUntil: 'load' });
await p.waitForTimeout(600);

const info = await p.evaluate(() => {
  const devs = [...document.querySelectorAll('.device')];
  return devs.map((dev, i) => {
    const card = dev.querySelector('.card');
    const cardRect = card?.getBoundingClientRect();
    const tabRect = dev.querySelector('.tabbar')?.getBoundingClientRect();
    return {
      i: i + 1,
      title: dev.querySelector('.appbar h2')?.innerText,
      screenOverflow: (() => { const s = dev.querySelector('.screen'); return [s.scrollWidth - s.clientWidth, s.scrollHeight - s.clientHeight]; })(),
      bodyClip: (() => { const s = dev.querySelector('.body'); return s.scrollHeight - s.clientHeight; })(),
      tabCovered: cardRect && tabRect ? Math.round(cardRect.bottom - tabRect.top) : null,
    };
  });
});
console.log(JSON.stringify(info, null, 0).replace(/\},/g, '},\n'));
console.log(errs.length ? errs.join('\n') : 'no console errors');

await p.screenshot({ path: `${OUT}/full.png`, fullPage: true });
const devs = await p.locator('.device').all();
for (let i = 0; i < devs.length; i++) {
  await devs[i].locator('.screen').screenshot({ path: `${OUT}/f-${String(i + 1).padStart(2, '0')}.png` });
}
console.log('shots ok, frames =', devs.length);
await b.close();