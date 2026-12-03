import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const OUT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health/_shots/redesign-v2';
mkdirSync(OUT, { recursive: true });
const FILE = 'file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/_redesign/redesign-v2.html';

const b = await chromium.launch();
const p = await b.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 2 }).then((c) => c.newPage());
const errs = [];
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

await p.goto(FILE, { waitUntil: 'load' });
await p.waitForTimeout(600);

const info = await p.evaluate(() => {
  const devs = [...document.querySelectorAll('.device')];
  return {
    frames: devs.length,
    bodyScrollW: document.body.scrollWidth,
    bodyScrollH: document.body.scrollHeight,
    // 有没有内容溢出手机框（雅高度量）
    screenOverflow: [...document.querySelectorAll('.screen')].map((s) => ({
      w: s.scrollWidth, h: s.scrollHeight, cw: s.clientWidth, ch: s.clientHeight,
    })),
    // 每个 body 内容是否被裁掉
    bodyClip: [...document.querySelectorAll('.body')].map((s) => s.scrollHeight - s.clientHeight),
  };
});
console.log(JSON.stringify(info, null, 2));
console.log(errs.length ? errs.join('\n') : 'no console errors');

await p.screenshot({ path: `${OUT}/full.png`, fullPage: true });

// 逐帧单独出图，方便放大看
const devs = await p.locator('.device').all();
for (let i = 0; i < devs.length; i++) {
  await devs[i].locator('.screen').screenshot({ path: `${OUT}/frame-${i + 1}.png` });
}
console.log('shots ok');
await b.close();