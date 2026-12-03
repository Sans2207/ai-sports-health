import { test, expect } from '@playwright/test';

test.describe('404 与错误页', () => {
  test('未知路由返回 404 并显示「页面不存在」', async ({ page }) => {
    const response = await page.goto('/this-page-does-not-exist', {
      waitUntil: 'domcontentloaded',
    });

    // Next.js 的 not-found 边界应让 HTTP 状态码就是 404，而不是 200 + 客户端兜底。
    // 后者对 SEO 和监控都是错的，所以这条断言值得单独存在。
    expect(response?.status(), '未知路由的 HTTP 状态码应为 404').toBe(404);

    await expect(page.getByText('页面不存在', { exact: false })).toBeVisible();

    // 有回退入口，别让人卡死在错误页
    await expect(
      page.getByRole('link', { name: /回到今日|返回首页|回首页/ }).first(),
    ).toBeVisible();
  });

  test('404 页面的回退链接真的能回到今日页', async ({ page }) => {
    await page.goto('/this-page-does-not-exist', { waitUntil: 'domcontentloaded' });

    const back = page.getByRole('link', { name: /回到今日|返回首页|回首页/ }).first();
    await back.click();
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 });

    await expect(page.locator('main')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/');
  });
});
