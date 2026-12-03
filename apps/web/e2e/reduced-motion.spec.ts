import { test, expect } from '@playwright/test';

/**
 * prefers-reduced-motion 降级
 *
 * 判据（对应方案的硬约束「编排失效但信息不丢」）：
 *   reduce 下页面上**不应存在无限循环动画**，且内容必须直接落到终态。
 *
 * ── 侦察结论（决定断言怎么写）──────────────────────────────────────────
 * 全局门在 `globals.css:401`：`@media (prefers-reduced-motion: reduce)` 把
 * `animation-duration` / `transition-duration` 压到 `0.01ms`，
 * `animation-iteration-count` 压到 `1`；另有 `.aura-drift-* { animation: none }`。
 * 实测 `/`、`/stats`、`/body` 在 reduce 下 `getAnimations()` 里
 * **iterations === Infinity 的数量为 0**，且 `animation-iteration-count: infinite`
 * 的运行中样式数量为 0 —— 两处实现吻合，判据通过。
 *
 * ── 一个被我删掉的错误断言（写下来防止有人再加回去）────────────────────
 * 最初我加了一条「main 内不应有元素停在 opacity:0」，实测 `/` 有 5 个、`/body` 有 9 个。
 * 查下去发现它们**全是正常设计**，不是编排缺陷：
 *
 *   · `SPAN.fx-bead-label__on` / `__off` —— 分段控件的「选中/未选中」两份标签，
 *     靠 opacity 交叉淡入淡出，**设计上就永远有一份是 0**。
 *   · `<g>` 内联 `style="opacity:0; transition:opacity 400ms ease 720ms"` ——
 *     首页三环里的装饰性数字重影，本来就不该显示。
 *
 * 所以「有没有 opacity:0」根本不是判据。真正该守的是：
 * ① 没有无限动画；② 内容可见（不是空屏）。
 * 一个按元素统计透明度的断言，只会把设计意图误判成 bug。
 */

test.describe('reduced-motion 降级', () => {
  test.use({ reducedMotion: 'reduce' });

  const PAGES = [
    { path: '/', name: '今日' },
    { path: '/stats', name: '统计' },
    { path: '/body', name: '身体' },
  ];

  for (const p of PAGES) {
    test(`${p.path} (${p.name}) 在 reduce 下没有无限动画`, async ({ page }) => {
      await page.goto(p.path, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1_200);

      const result = await page.evaluate(() => {
        // ① getAnimations 里没有 infinite
        const anims = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
        const infinite = anims
          .filter((a) => {
            const t = (a.effect as KeyframeEffect | null)?.getTiming?.();
            return t?.iterations === Infinity;
          })
          .map((a) => (a as CSSAnimation).animationName || a.constructor.name);

        // ② 没有运行中的 infinite 样式（防"paused 但 iteration 仍 infinite"的假停）
        const runningInfinite: string[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
          const cs = getComputedStyle(el);
          if (cs.animationIterationCount !== 'infinite') continue;
          if (cs.animationName === 'none') continue;
          if (cs.animationPlayState === 'paused') continue;
          runningInfinite.push(
            `${el.tagName}.${String(el.className).slice(0, 24)} :: ${cs.animationName}`,
          );
          if (runningInfinite.length >= 5) break;
        }

        // ③ 内容可见（编排失效但不丢信息）
        const main = document.querySelector('main');
        const textLen = main ? (main as HTMLElement).innerText.replace(/\s+/g, ' ').trim().length : 0;

        // ④ 没有整体被隐藏的容器（父级 opacity:0 / display:none 才是"信息丢了"）
        let hiddenContainers = 0;
        if (main) {
          for (const el of Array.from(main.children) as HTMLElement[]) {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (r.height < 20) continue;
            if (cs.display === 'none' || parseFloat(cs.opacity) === 0) hiddenContainers++;
          }
        }

        return { totalAnims: anims.length, infinite, runningInfinite, textLen, hiddenContainers };
      });

      expect(result.infinite, `${p.path} 在 reduce 下不应有 iterations:Infinity 的动画`).toEqual([]);
      expect(
        result.runningInfinite,
        `${p.path} 在 reduce 下不应有运行中的 animation-iteration-count:infinite`,
      ).toEqual([]);
      expect(result.textLen, `${p.path} 在 reduce 下仍应有可见内容`).toBeGreaterThan(50);
      // 整块区块不应被藏起来 —— 这才是"信息丢了"的信号
      expect(result.hiddenContainers, `${p.path} 在 reduce 下不应有整块内容被隐藏`).toBe(0);
    });
  }

  test('对照：默认（no-preference）下极光动画确实在跑', async ({ browser }) => {
    // 反向验证：若 reduce 与默认都测不出差异，上面的断言可能测的是空气。
    // ⚠️ launchOptions 属于 `use`（test 级配置），不能塞进 newContext()，会 TS 报错。
    //    浏览器实例直接用 fixture 提供的 `browser`。
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
      reducedMotion: 'no-preference',
      baseURL: 'http://127.0.0.1:4200',
    });
    const p2 = await ctx.newPage();
    await p2.goto('/', { waitUntil: 'domcontentloaded' });
    await p2.waitForLoadState('networkidle');
    await p2.waitForTimeout(1_000);

    const infiniteCount = await p2.evaluate(() => {
      const anims = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
      return anims.filter((a) => {
        const t = (a.effect as KeyframeEffect | null)?.getTiming?.();
        return t?.iterations === Infinity;
      }).length;
    });

    expect(
      infiniteCount,
      '默认偏好下应至少有一条无限动画（否则 reduce 断言无意义）',
    ).toBeGreaterThan(0);

    await ctx.close();
  });
});
