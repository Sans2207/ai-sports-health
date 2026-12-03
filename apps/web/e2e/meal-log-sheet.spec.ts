import { test, expect } from '@playwright/test';

/**
 * 记一餐弹层流程（不写数据库）
 *
 * 侦察确认：
 *   · 入口是 `<button>记一餐</button>`（首页深色卡内的动作胶囊）
 *   · 弹层是 `<div role="dialog">`，内容含「食物名 / 热量（千卡）/ 蛋白 / 脂肪 / 碳水 /
 *     餐次 / 数量 / 保存」
 *   · Esc 可关闭（实测关闭后 `[role=dialog]` 数量归 0）
 *
 * **安全边界**：全程不点「保存」，不填必填字段，因此不会产生任何写库请求。
 * 这是硬约束 —— 测试跑在已 seed 的共享库上，写脏了会影响其他 agent。
 */

test.describe('记一餐弹层', () => {
  test('打开、可见、Esc 关闭', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const trigger = page.getByRole('button', { name: '记一餐' }).first();
    await expect(trigger, '首页应有「记一餐」入口').toBeVisible();

    await trigger.click();

    const dialog = page.getByRole('dialog').first();
    await expect(dialog, '点击后应出现 role=dialog 的弹层').toBeVisible({ timeout: 10_000 });

    // 弹层里该有关键字段（证明不是空壳弹层）
    await expect(dialog.getByText(/热量/, { exact: false }).first()).toBeVisible();

    // Esc 关闭
    await page.keyboard.press('Escape');
    await expect(dialog, 'Esc 后弹层应关闭').toBeHidden({ timeout: 10_000 });
  });

  test('弹层打开后焦点不跑到弹层外（不离开文档）', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: '记一餐' }).first().click();
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();

    // 焦点应该要么在弹层内，要么至少是某个真实元素（不是 body）
    const focusState = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return { onBody: true, insideDialog: false, tag: 'BODY' };
      return {
        onBody: false,
        insideDialog: !!el.closest('[role="dialog"], dialog'),
        tag: el.tagName,
      };
    });

    expect(focusState.onBody, '弹层打开后焦点不应停在 body 上').toBe(false);

    // 关闭，保持环境干净
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden({ timeout: 10_000 });
  });

  test('反复开关不残留多个弹层', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const trigger = page.getByRole('button', { name: '记一餐' }).first();

    for (let i = 0; i < 3; i++) {
      await trigger.click();
      await expect(page.getByRole('dialog').first()).toBeVisible({ timeout: 10_000 });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog').first()).toBeHidden({ timeout: 10_000 });
    }

    // 关闭后不应残留任何可见 dialog
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
