import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
const FILE='D:/baiduwangpandl/personalWork/软件/_mock/菜谱界面改版提案.html';
const OUT='D:/baiduwangpandl/personalWork/软件/_shots/proposal/';
const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1280,height:980},deviceScaleFactor:2});
await p.goto(pathToFileURL(FILE).href,{waitUntil:'load'});
await p.waitForTimeout(400);
await p.click('.tabs button[data-p="p-detail"]');
await p.waitForTimeout(300);
// 滚到「做法」，并勾掉两步、勾掉两样料，展示勾选态
await p.evaluate(()=>{ document.getElementById('sec-steps').scrollIntoView({block:'start'}); });
await p.waitForTimeout(400);
await p.evaluate(()=>{
  const steps=[...document.querySelectorAll('#detailBody .step')];
  steps.slice(0,2).forEach(s=>s.classList.add('done'));
});
await p.waitForTimeout(200);
const phone=await p.$('#detailPhone');
await phone.screenshot({path:OUT+'detail-steps.png'});
// 再滚到营养
await p.evaluate(()=>{ document.getElementById('sec-nut').scrollIntoView({block:'start'}); });
await p.waitForTimeout(400);
await phone.screenshot({path:OUT+'detail-nutrition.png'});
console.log('ok');
await b.close();
