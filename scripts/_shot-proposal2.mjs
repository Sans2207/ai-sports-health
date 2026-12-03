import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
const FILE='D:/baiduwangpandl/personalWork/软件/_mock/菜谱界面提案-v2.html';
const OUT='D:/baiduwangpandl/personalWork/软件/_shots/proposal2/';
mkdirSync(OUT,{recursive:true});
const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1320,height:1000},deviceScaleFactor:2});
const errs=[];
p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text())});
p.on('pageerror',e=>errs.push('pageerror: '+e.message));
await p.goto(pathToFileURL(FILE).href,{waitUntil:'load'});
await p.waitForTimeout(600);

const facts=await p.evaluate(()=>({
  cards:document.querySelectorAll('#listBody .card').length,
  feature:document.querySelectorAll('#listBody .card.feature').length,
  groups:document.querySelectorAll('#sheetMount .group').length,
  opts:document.querySelectorAll('#sheetMount .opt').length,
  steps:document.querySelectorAll('#stepsBody .step').length,
  ings:document.querySelectorAll('#detailBody .ing').length,
  rail:document.querySelectorAll('#rail .f').length,
  deskCards:document.querySelectorAll('#deskCards .card').length,
  count:document.querySelector('#listBody .masthead .cnt')?.textContent,
}));

// 交互：开抽屉、选一个、看计数变化、关掉
await p.click('#listBody [data-open]');
await p.waitForTimeout(250);
const sheetOpen=await p.evaluate(()=>document.querySelectorAll('#sheetMountList .group').length);
await p.click('#sheetMountList .opt[data-pick="dishForm"]');
await p.waitForTimeout(300);
const after=await p.evaluate(()=>({count:document.querySelector('#listBody .masthead .cnt')?.textContent,apply:document.querySelector('#sheetMountList .apply')?.textContent?.trim()}));
await p.click('#sheetMountList .sheet-head .x');
await p.waitForTimeout(250);

const tabs=[['p-mobile','mobile'],['p-sheet','sheet'],['p-detail','detail'],['p-cook','cook'],['p-desktop','desktop'],['p-color','color'],['p-diff','diff']];
for(const [id,n] of tabs){
  await p.reload({waitUntil:'load'}); await p.waitForTimeout(280);
  await p.click(`.tabs button[data-p="${id}"]`); await p.waitForTimeout(320);
  await p.screenshot({path:OUT+'v2-'+n+'.png',fullPage:true});
}
// 单独一张：手机列表开抽屉
await p.reload({waitUntil:'load'}); await p.waitForTimeout(280);
await p.click('#listBody [data-open]'); await p.waitForTimeout(320);
await p.screenshot({path:OUT+'v2-mobile-sheet.png',fullPage:true});
console.log(JSON.stringify({facts,sheetOpen,after,errs},null,2));
await b.close();
