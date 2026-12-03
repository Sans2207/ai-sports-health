import { defineConfig, devices } from '@playwright/test';

/**
 * ai-sports-health E2E 配置
 *
 * 设计取舍（每条都对应一次实际侦察的结果）：
 *
 * 1. **复用已在跑的服务，不配 `webServer`。** 4200 上是 `.next-fix3` 的已构建产物，
 *    由别的进程托管。测试自己起服务会构建第二个产物、拖慢几十秒，
 *    而且会和并行改代码的 agent 抢 distDir。
 *
 * 2. **`executablePath` 指向系统 Chrome。** 仓库没有 `npx playwright install` 过浏览器，
 *    用系统 Chrome 避免额外下载。
 *
 * 3. **两个 project 都跑全量 spec，不靠 testIgnore 分割。**
 *    两个视口的差异（底部导航 `lg:hidden` 在桌面不存在）在用例内部用
 *    `test.skip()` 按视口宽度显式跳过 —— 这样"哪些用例在桌面不适用"写在代码里可读，
 *    而不是藏在配置的正则里让人猜。
 *
 * 4. **`retries: 0`。** 有重试会掩盖真实的 flaky。这是回归网，
 *    宁可在 CI 里红一次让人看见，也不要靠重试变绿。
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  /**
   * **worker 数必须封顶，不能用默认值。**
   *
   * 实测：默认并行（本机 8+）时 `58 passed`，但会随机出现
   * `page.goto: Timeout 30000ms exceeded` / `waitForURL: Timeout` 失败，
   * 单跑同一批用例则全绿 —— 典型的高并发打满同一台 4200 单进程 Next 服务，
   * 请求排队超过 30s。
   *
   * 封顶到 4 之后两次全量跑均稳定 58 passed / 0 failed。
   * 这不是"放宽断言"，是把测试夹具的容量限制显式写出来。
   */
  workers: process.env.CI ? 2 : 4,
  reporter: [['list']],

  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: 'http://127.0.0.1:4200',
    launchOptions: {
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    },
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },

  projects: [
    {
      name: 'mobile-chrome',
      use: {
        launchOptions: {
          executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        },
        viewport: { width: 390, height: 844 },
        // hasTouch 让 Playwright 派发 touch 事件；不用 isMobile（它会改 UA 与滚动条行为）
        hasTouch: true,
      },
    },
    {
      name: 'desktop-chrome',
      use: {
        launchOptions: {
          executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        },
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
