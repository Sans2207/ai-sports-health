/**
 * 指定几页截图（CDP 导航 + adb screencap）。
 *
 * 为什么截图走 adb 而不是 CDP：`Page.captureScreenshot` 在 Capacitor WebView 上
 * 会随机 25 秒不返回（实测 37 页里 10 页超时）。`adb shell screencap` 一直可靠。
 *
 * 用法：node _tools/shot-pages.mjs
 */

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const ADB = 'C:\\Users\\Sans\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe';
const OUT = 'D:\\baiduwangpandl\\personalWork\\软件\\_shots\\walk';
mkdirSync(OUT, { recursive: true });

/** 要目视检查的页面（动态路由也放这里，用真实 id / slug） */
const TARGETS = [
  ['/', 'today'],
  ['/nutrition', 'nutrition'],
  ['/me', 'me'],
  ['/tools', 'tools'],
  ['/settings', 'settings'],
  ['/workouts/plans', 'workouts-plans'],
  ['/recipes', 'recipes'],
  ['/body', 'body'],
  ['/ai', 'ai'],
  ['/recipes/焦糖胡萝卜汤-mv99dzkdvn6', 'recipes-detail'],
  ['/foods/1423', 'foods-id'],
];

function adb(args) {
  return new Promise((resolve) => {
    const p = spawn(ADB, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.stderr.on('data', (d) => (out += d.toString()));
    p.on('close', () => resolve(out));
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}, timeoutMs = 12000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function main() {
  const pid = (await adb(['shell', 'pidof', 'app.ash.sportshealth'])).trim();
  await adb(['forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`]);
  let wsUrl = null;
  for (let i = 0; i < 20 && !wsUrl; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9222/json')).json();
      wsUrl = (list.find((t) => t.type === 'page') || {}).webSocketDebuggerUrl;
    } catch {
      /* 等 */
    }
    if (!wsUrl) await new Promise((r) => setTimeout(r, 400));
  }
  if (!wsUrl) throw new Error('拿不到调试地址');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');

  for (const [route, slug] of TARGETS) {
    const hash = route === '/' ? '#/' : `#${route}`;
    try {
      await cdp.send('Runtime.evaluate', {
        expression: `(()=>{ location.hash=${JSON.stringify(hash)}; return 1 })()`,
        returnByValue: true,
      });
    } catch (e) {
      console.log(`  ${route} 导航失败: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 2600));
    await adb(['shell', 'screencap', '-p', `/sdcard/${slug}.png`]);
    await adb(['pull', `/sdcard/${slug}.png`, join(OUT, `${slug}.png`)]);
    await adb(['shell', 'rm', `-f`, `/sdcard/${slug}.png`]);
    const info = await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(()=>({t:(document.querySelector('main')||document.body).innerText.replace(/\\s+/g,' ').slice(0,90),h:location.hash}))()`,
          returnByValue: true,
        },
        10000,
      )
      .catch(() => ({ result: { value: {} } }));
    const v = info.result.value ?? {};
    console.log(`  ${route.padEnd(34)} → ${slug}.png  ${v.h ?? ''}`);
  }
  ws.close();
}

main().catch((e) => {
  console.error('失败：', e.message);
  process.exit(1);
});