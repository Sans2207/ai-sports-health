'use client';

/**
 * 液态玻璃 v3 · 层的装配与指针光斑
 *
 * 这一版把"玻璃"从一组**画上去的颜色**（v2 的做法：内阴影 + 渐变）改成
 * **一层随背景采样的材料**。CSS 部分见 `globals.css` 末尾「液态玻璃 v3」一节，
 * 这里只负责两件 DOM/JS 上的事：
 *
 *   ① 把六个层挂到容器里（层本身在 CSS 里定义，DOM 只负责"存在"）；
 *   ② 给 hover 设备挂一个**指针光斑**（一次 rAF 合并写 CSS 变量，不触发 React 重渲染）。
 *
 * ⚠️ 为什么层要写成真实子元素，而不是都用 `::before` / `::after`：
 *    一个元素只有两个伪元素，而这套玻璃需要五个独立层（透镜环 / 镜面 / 指针 /
 *    描边 / 颗粒）。用伪元素硬凑的结果是**必须把两层压进同一个伪元素**，
 *    于是改一个参数就会牵连另一个 —— 这套东西以后一定要反复调，
 *    拆开是唯一的可维护解。
 *
 * ⚠️ 代价：每个 `.lg` 多 5 个空 `<span>`。它们全部 `aria-hidden` +
 *    `pointer-events:none` + 绝对定位，不参与布局、不进无障碍树。
 *    全站只有两处用它（顶栏、底栏），总共 10 个节点 —— 可以忽略。
 */

import * as React from 'react';

/**
 * 玻璃的装饰层（顺序 = 绘制顺序，后面的压在前面上）。
 *
 * 这个顺序是调出来的，不是随便排的：
 *   · `lens` 必须最底 —— 它是"背景的重采样"，任何画在上面的颜料都会盖住它
 *   · `spec` 紧跟 lens —— 方向光是**在玻璃体内**折出来的，应该压在采样层之上、
 *     但仍在所有"表面颜料"之下（2026-10-30 新增，见 globals.css ②b）
 *   · `gloss` 压住 lens 的上沿 —— 镜面反光本来就应该盖住边缘光
 *   · `sheen` 在 gloss 之上 —— 鼠标光斑是"最表层的反光"
 *   · `rim` 在倒数第二 —— 1px 描边必须压在所有面层之上，否则会被高光糊掉
 *   · `grain` 最顶 —— 颗粒是**材料本身**的属性，应该盖住一切
 */
export function GlassLayers({ withSheen = true }: { withSheen?: boolean }) {
  return (
    <>
      <span aria-hidden className="lg__lens" />
      <span aria-hidden className="lg__spec" />
      <span aria-hidden className="lg__gloss" />
      {withSheen ? <span aria-hidden className="lg__sheen" /> : null}
      <span aria-hidden className="lg__rim" />
      <span aria-hidden className="lg__grain" />
    </>
  );
}

/**
 * 指针光斑 + 光源方位角：把指针在元素内的位置写进 `--lg-mx` / `--lg-my`，
 * 同时把指针相对元素中心的方位角写进 `--lg-light-angle`（驱动 `.lg__spec` 那圈
 * 方向性边缘高光）。
 *
 * 为什么角度也放这里而不是单独的 hook（2026-10-30 踩过）：
 *   `.lg--layer` 是 `pointer-events: none` 的（它只负责画，不接事件），
 *   所以监听必须挂在**外层包装元素**上 —— 而这里已经在挂了，再挂一个只是浪费。
 *   自定义属性会继承下去，玻璃层在子节点里读得到。
 *
 * 三个刻意的取舍：
 *   ① **不挂到手机上**：`(hover: hover) and (pointer: fine)` 不成立就直接返回 ——
 *      手机上根本不会触发，挂了监听只是白占内存（还会和滚动手势抢事件）。
 *   ② **不进 React state**：指针移动频率最高能到 240Hz，setState 会把整个
 *      导航栏重渲染 240 次/秒。这里只写 CSS 变量，浏览器只重绘一个合成层。
 *   ③ **一次 rAF 合并**：指针事件比屏幕刷新快时，多余的合并成一次。
 *
 * 返回值直接挂到 `.lg` 容器上：`<header ref={useGlassSheen()}>`。
 */
export function useGlassSheen<T extends HTMLElement = HTMLElement>() {
  const ref = React.useRef<T | null>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!fine.matches || calm.matches) return;

    let raf = 0;
    let lastAngle = 60;

    const write = (x: number, y: number, angle: number) => {
      el.style.setProperty('--lg-mx', `${x}%`);
      el.style.setProperty('--lg-my', `${y}%`);
      /* 角度变化小于 3° 不重写：指针微动时避免无意义的重绘。
         方位角约定 0°=右、90°=下、180°=左、270°=上（atan2 的自然取向）。 */
      if (Math.abs(angle - lastAngle) >= 3) {
        lastAngle = angle;
        el.style.setProperty('--lg-light-angle', `${angle.toFixed(1)}deg`);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const dx = e.clientX - (rect.left + rect.width / 2);
        const dy = e.clientY - (rect.top + rect.height / 2);
        const angle = (((Math.atan2(dy, dx) * 180) / Math.PI) % 360 + 360) % 360;
        write(((e.clientX - rect.left) / rect.width) * 100, ((e.clientY - rect.top) / rect.height) * 100, angle);
      });
    };

    /*
      亮度用 `--lg-sheen` 而不是 `:hover`：玻璃层是 `pointer-events:none` 的
      兄弟节点，它收不到 hover（`.lg__sheen` 的注释里有完整说明）。
      写在**包装元素**上也正好 —— 自定义属性会继承下去，玻璃层在子节点里读到。
    */
    const onEnter = () => el.style.setProperty('--lg-sheen', '1');
    const onLeave = () => {
      el.style.removeProperty('--lg-sheen');
      // 移除自定义属性 → CSS 里的 `var(--lg-mx, 50%)` 回落到默认值，
      // 光斑回到设定位置并淡出（透明度由 --lg-sheen 控制）
      el.style.removeProperty('--lg-mx');
      el.style.removeProperty('--lg-my');
      // 光源回到默认的 60°（CSS 侧也有 fallback，这里只是让它平滑归位）
      el.style.removeProperty('--lg-light-angle');
      lastAngle = 60;
    };

    el.addEventListener('pointermove', onMove, { passive: true });
    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerleave', onLeave);

    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerleave', onLeave);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  return ref;
}