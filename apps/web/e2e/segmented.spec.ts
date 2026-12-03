import { test, expect } from '@playwright/test';

/**
 * 分段控件（BeadSegmented）的选中态切换
 *
 * 侦察确认的结构（`/body`、`/stats`、`/` 三页一致）：
 *
 *   <div class="fx-bead-track" role="group">
 *     <span class="fx-bead"></span>                     ← 滑动的高亮胶囊
 *     <button data-bead-slot aria-pressed="true|false"> ← 每一段
 *
 * 断言只看 `aria-pressed`（语义真值）与 `data-active`（视觉钩子），**不看像素位置**。
 *
 * ── 两个踩过的坑，写在这里避免下次再踩 ──────────────────────────────────
 * 1. `slots.locator('[aria-pressed="true"]')` 是**后代**选择器，匹配不到 slots 自身
 *    （每个 slot 是 button 自己带 aria-pressed）。必须用 `slots.and(...)` 或
 *    直接 `group.locator('button[data-bead-slot][aria-pressed="true"]')`。
 * 2. 滑块有 `transition: translate, width`。`expect.poll(...).not.toBe(x0)` 会在
 *    **过渡的第一帧**就满足（x 已经变了但还没到位），从而读到中间值。
 *    正确做法是先等过渡结束，再比较最终位置。
 */

/** 读某个 group 里 aria-pressed=true 的段数（用属性选择器直接命中） */
const pressedIn = (group: import('@playwright/test').Locator) =>
  group.locator('button[data-bead-slot][aria-pressed="true"]');

test.describe('分段控件选中态', () => {
  test('/body 的「7/30/90/365 天」能切换选中项', async ({ page }) => {
    await page.goto('/body', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    // 用 role=group + 文本定位到"时间范围"那一组，
    // 避免和下面「体脂率/胸围/腰围…」那组同类控件混淆
    const group = page.getByRole('group').filter({ hasText: '365 天' }).first();
    await expect(group).toBeVisible();

    const slots = group.locator('button[data-bead-slot]');
    await expect(slots).toHaveCount(4);

    // 组内恰好一个选中
    const pressed = pressedIn(group);
    await expect(pressed, '组内应恰有一个 aria-pressed=true').toHaveCount(1);

    const startLabel = (await pressed.innerText()).trim();
    expect(startLabel.length).toBeGreaterThan(0);

    // 点一个当前未选中的段
    const target = slots.filter({ hasNotText: startLabel }).first();
    const targetLabel = (await target.innerText()).trim();
    await target.click();

    // 选中态转移：目标变 true，且全组仍只有 1 个 true
    await expect(target, `「${targetLabel}」应变为选中`).toHaveAttribute('aria-pressed', 'true');
    await expect(pressed, '切换后组内仍应恰有一个选中').toHaveCount(1);
    expect((await pressed.innerText()).trim(), '选中的应是刚点的那个').toBe(targetLabel);
  });

  test('/stats 的「30/90/180 天」能切换选中项', async ({ page }) => {
    await page.goto('/stats', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const group = page.getByRole('group').filter({ hasText: '180 天' }).first();
    await expect(group).toBeVisible();

    const slots = group.locator('button[data-bead-slot]');
    await expect(slots).toHaveCount(3);

    const pressed = pressedIn(group);
    await expect(pressed, '组内应恰有一个 aria-pressed=true').toHaveCount(1);

    const before = (await pressed.innerText()).trim();
    const other = slots.filter({ hasNotText: before }).first();
    await other.click();

    await expect(other).toHaveAttribute('aria-pressed', 'true');
    await expect(pressed).toHaveCount(1);
  });

  test('切换分段后，滑块位置会移动（不是原地不动）', async ({ page }) => {
    // 守"珠滑动"这个视觉承诺：选中态换了但滑块没动 = 视觉与语义脱节。
    await page.goto('/body', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');

    const group = page.getByRole('group').filter({ hasText: '365 天' }).first();
    const bead = group.locator('.fx-bead');

    const x0 = await bead.evaluate((el) => el.getBoundingClientRect().x);

    // 点最后一个段（横向距离最大）
    await group.locator('button[data-bead-slot]').last().click();

    // 先等过渡真正结束，再读最终位置。
    // 否则会在第一帧就读到中间值（实测曾读到 13.56px 的中间位移而误判为失败）。
    const settled = await page.evaluate(() => {
      const el = document.querySelector('.fx-bead');
      if (!el) return 0;
      return document.getAnimations().filter((a) => {
        const target = (a.effect as KeyframeEffect | null)?.target;
        return target === el && a.playState === 'running';
      }).length;
    });
    // 若还有运行中的动画，等它跑完（最长 1s，滑块过渡实测 ~0.46s）
    if (settled > 0) {
      await page.waitForFunction(() => {
        const el = document.querySelector('.fx-bead');
        if (!el) return true;
        return document.getAnimations().every((a) => {
          const target = (a.effect as KeyframeEffect | null)?.target;
          return target !== el || a.playState !== 'running';
        });
      }, null, { timeout: 5_000 });
    }

    const x1 = await bead.evaluate((el) => el.getBoundingClientRect().x);

    expect(x1, '滑块应发生横向位移').not.toBe(x0);
    // 位移方向可能因 RTL/布局而变，但幅度应显著（4 段时最远跨度实测 >100px）
    expect(Math.abs(x1 - x0), `滑块最终位置应与起点明显不同（${x0.toFixed(1)} → ${x1.toFixed(1)}）`)
      .toBeGreaterThan(20);
  });
});
