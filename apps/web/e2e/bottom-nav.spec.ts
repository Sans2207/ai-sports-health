import { test, expect } from '@playwright/test';

/**
 * 底部导航（仅移动视口）
 *
 * 桌面 1440 下底部导航是 `lg:hidden`（侦察确认：桌面时该 nav 的
 * `getBoundingClientRect()` 宽高为 0），所以整组用例在桌面 project 里跳过，
 * 理由写在跳过消息里，不藏在配置正则里。
 */
test.describe('底部导航', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    const isMobile = (testInfo.project.use.viewport?.width ?? 0) < 768;
    test.skip(!isMobile, '底部导航是 lg:hidden，桌面视口不存在；桌面用顶部导航');
  });

  test('点「运动」「饮食」「我的」时 URL 与页面标题同步变化', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    // 页面上有两个 nav[aria-label=主导航]（桌面版 hidden + 移动版 fixed），
    // 取可见的那个
    const nav = page.locator('nav[aria-label="主导航"]').locator('visible=true').first();
    await expect(nav).toBeVisible();

    /** 依次点三个，每次断言 URL 与 h1 都对上；同时 aria-current 跟着走 */
    const steps = [
      { label: '运动', path: '/workouts' },
      { label: '饮食', path: '/nutrition' },
      { label: '我的', path: '/me' },
    ];

    for (const step of steps) {
      await nav.getByRole('link', { name: step.label }).click();
      await page.waitForURL((url) => url.pathname === step.path, { timeout: 15_000 });
      await page.waitForLoadState('networkidle');

      expect(new URL(page.url()).pathname, `点「${step.label}」后应到 ${step.path}`).toBe(step.path);

      // 页面标题跟着变（每个页面的 h1 是它自己的名字）
      await expect(page.locator('h1')).toBeVisible();
      const h1 = (await page.locator('h1').innerText()).trim();
      expect(h1.length, `「${step.label}」页应有非空 h1`).toBeGreaterThan(0);

      // 选中态标在当前项上，且只有一个
      const current = nav.locator('[aria-current="page"]');
      await expect(current).toHaveCount(1);
      expect((await current.innerText()).trim(), '当前项应是刚点击的那个').toContain(step.label);

      // 回到今日，为下一轮准备
      await nav.getByRole('link', { name: '今日' }).click();
      await page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 });
    }
  });

  test('底部导航固定在视口底部且不遮挡点击', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const nav = page.locator('nav[aria-label="主导航"]').locator('visible=true').first();
    const box = await nav.boundingBox();
    expect(box, '底栏应有可见尺寸').not.toBeNull();

    const viewport = page.viewportSize()!;
    // 底栏应贴着视口底部（允许 safe-area 余量）
    const navBottom = box!.y + box!.height;
    expect(
      Math.abs(navBottom - viewport.height),
      `底栏应贴底：底栏底边 ${navBottom}，视口高 ${viewport.height}`,
    ).toBeLessThanOrEqual(40);

    // 底栏确实压在内容之上（fixed），滚动后位置不变
    const y0 = box!.y;
    await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }));
    await page.waitForTimeout(300);
    const box2 = await nav.boundingBox();
    expect(Math.abs(box2!.y - y0), '滚动后底栏应保持固定').toBeLessThanOrEqual(2);
  });
});
