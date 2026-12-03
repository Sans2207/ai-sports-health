import { chromium } from "playwright";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(e.message.slice(0, 160)));
await p.goto("http://localhost:4173/#/", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(4000);
const read = () => p.evaluate(() => ({ hash: location.hash, text: (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60) }));

console.log("  起始:", JSON.stringify(await read()));

// 底栏点「运动」
await p.evaluate(() => {
  const a = [...document.querySelectorAll("a")].find((x) => (x.getAttribute("href") || "").includes("#/workouts") && !x.getAttribute("href").includes("/workouts/"));
  a?.click();
});
await p.waitForTimeout(2500);
console.log("  点底栏运动后:", JSON.stringify(await read()));

// 点页面内 next/link（二级导航「记录」或第一条记录）
const clicked = await p.evaluate(() => {
  const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href") || "");
  const target = links.find((h) => h.includes("#/workouts/all"));
  if (!target) return null;
  [...document.querySelectorAll("a")].find((a) => (a.getAttribute("href") || "") === target)?.click();
  return target;
});
await p.waitForTimeout(2500);
console.log(`  点二级导航 ${clicked} 后:`, JSON.stringify(await read()));

// 再点一条记录进详情
const det = await p.evaluate(() => {
  const a = [...document.querySelectorAll("a")].find((x) => /#\/workouts\/\d+$/.test(x.getAttribute("href") || ""));
  if (!a) return null;
  const h = a.getAttribute("href");
  a.click();
  return h;
});
await p.waitForTimeout(2500);
console.log(`  点记录 ${det} 后:`, JSON.stringify(await read()));

// 浏览器返回
await p.goBack();
await p.waitForTimeout(2000);
console.log("  浏览器返回后:", JSON.stringify(await read()));
console.log(`  报错 ${errs.length} 条`);
for (const e of errs.slice(0, 3)) console.log("    " + e);
await b.close();
