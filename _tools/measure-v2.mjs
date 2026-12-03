import { chromium } from 'playwright';

const FILE = 'file:///D:/baiduwangpandl/personalWork/软件/ai-sports-health/_redesign/redesign-v2.html';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1200 } });
await p.goto(FILE, { waitUntil: 'load' });
await p.waitForTimeout(400);

const res = await p.evaluate(() => {
  const out = [];
  document.querySelectorAll('.device').forEach((dev, i) => {
    const rows = [...dev.querySelectorAll('.day')].map((d) => Math.round(d.getBoundingClientRect().height));
    const card = dev.querySelector('.card');
    const cardRect = card?.getBoundingClientRect();
    const tabRect = dev.querySelector('.tabbar')?.getBoundingClientRect();
    out.push({
      frame: i + 1,
      dayRows: rows,
      cardBottom: cardRect ? Math.round(cardRect.bottom) : null,
      tabTop: tabRect ? Math.round(tabRect.top) : null,
      // 卡片底部有没有被悬浮底栏压住
      covered: cardRect && tabRect ? Math.round(cardRect.bottom - tabRect.top) : null,
    });
  });
  return out;
});
console.log(JSON.stringify(res, null, 1));
await b.close();