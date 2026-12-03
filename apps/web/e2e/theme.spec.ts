import { test, expect } from '@playwright/test';

/**
 * 主题切换与持久化
 *
 * 侦察确认的实现细节：
 *   · 主题写在 `<html data-theme="light|dark">`
 *   · 持久化在 `localStorage['theme']`
 *   · 设置页有 `浅色 / 深色 / 跟随` 三个按钮，可访问名是「浅色浅色」这种重复文本
 *     （图标 + 文字各带一份），所以用正则匹配而不是精确名，避免因图标改动而碎。
 *
 * 三段断言对应三件事：
 *   1. 点击后立刻变       —— 状态确实连上了
 *   2. reload 后仍然是      —— 持久化生效（防 SSR 把主题冲掉）
 *   3. 换页后仍然是          —— 跨路由一致（防每个页面各读各的）
 */

const themeAttr = (page: import('@playwright/test').Page) =>
  page.locator('html').getAttribute('data-theme');

test.describe('主题切换', () => {
  test('切到深色后属性变化，并跨 reload 与跨路由持久化', async ({ page }) => {
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const initial = await themeAttr(page);
    expect(['light', 'dark'], '默认主题应是 light 或 dark').toContain(initial);

    // 切到深色
    await page.getByRole('button', { name: /深色/ }).first().click();
    await expect
      .poll(() => themeAttr(page), {
        message: '点击「深色」后 html[data-theme] 应变为 dark',
      })
      .toBe('dark');

    // 持久化：reload 后仍是深色
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    expect(await themeAttr(page), 'reload 后主题应保持 dark').toBe('dark');

    // 跨路由：换一页仍是深色
    await page.goto('/body', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    expect(await themeAttr(page), '切到 /body 后主题应保持 dark').toBe('dark');

    // 复原，避免污染同 worker 里后续用例的起始状态
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /浅色/ }).first().click();
    await expect.poll(() => themeAttr(page)).toBe('light');
  });

  test('深色主题下背景确实变暗（不是只改属性）', async ({ page }) => {
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /深色/ }).first().click();
    await expect.poll(() => themeAttr(page)).toBe('dark');

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    // 解构时给默认值：tsconfig 开了 noUncheckedIndexedAccess 之类的严格索引检查，
    // `m.slice(0,3).map(Number)` 解构出来的每个分量类型是 `number | undefined`。
    const bgLum = await page.evaluate((): number | null => {
      const raw = getComputedStyle(document.body).backgroundColor;
      const m = raw.match(/[\d.]+/g);
      if (!m || m.length < 3) return null;
      const r = Number(m[0] ?? 0);
      const g = Number(m[1] ?? 0);
      const b = Number(m[2] ?? 0);
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    });

    expect(bgLum, '应能读到 body 背景色').not.toBeNull();
    // 深色主题下 body 背景必须真的暗。阈值取 0.35：
    // 实测深色约 0.12–0.20，浅色约 0.71，中间空档足够大，不会误判。
    expect(bgLum!, '深色主题下 body 背景亮度应 < 0.35').toBeLessThan(0.35);

    // 复原
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /浅色/ }).first().click();
    await expect.poll(() => themeAttr(page)).toBe('light');
  });
});
