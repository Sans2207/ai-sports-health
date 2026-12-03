import { chromium } from "playwright";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, locale: "zh-CN" });
const p = await ctx.newPage();
p.on("framenavigated", (f) => { if (f === p.mainFrame()) console.log("  NAV →", f.url()); });
p.on("requestfailed", (r) => console.log("  FAIL", r.url().slice(0, 100), r.failure()?.errorText));
p.on("response", (r) => { if (r.status() >= 400) console.log("  HTTP", r.status(), r.url().slice(0, 100)); });
try {
  await p.goto("http://localhost:3500/", { waitUntil: "commit", timeout: 30000 });
} catch (e) { console.log("  goto:", e.message.slice(0, 80)); }
await p.waitForTimeout(9000);
try {
  const info = await p.evaluate(() => ({
    url: location.href,
    skel: !!document.querySelector(".animate-pulse"),
    text: (document.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120),
    scrollH: document.documentElement.scrollHeight,
    innerW: innerWidth,
  }));
  console.log("  状态:", JSON.stringify(info));
} catch (e) { console.log("  evaluate 失败:", e.message.slice(0, 80)); }
await p.screenshot({ path: "D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix\\_web-today.png" });
await b.close();
