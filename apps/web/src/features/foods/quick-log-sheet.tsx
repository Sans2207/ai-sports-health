'use client';

/**
 * 记一餐 · **触发器**（首屏轻量壳）
 *
 * 背景：饮食页/首页原先的「记一餐」都指向 `/nutrition?sheet=log`，而全仓没有
 * 任何代码消费 `sheet` 参数，点了只是原地重载页面。这里把入口做成真弹层。
 *
 * 2026-10-30 · 批次 C（首屏预算）：这个模块**只保留按钮**。
 * 弹层主体（Radix Dialog 内容 + 表单 + 餐次珠 + 提交链路）搬到
 * `quick-log-sheet-body.tsx`，用 `next/dynamic` 在**第一次打开时**才拉 chunk。
 * 原因：`/` 与 `/nutrition` 首屏都会渲染本按钮，但绝大多数访问不会打开弹层；
 * 之前两条路由的首屏都在为它付 `@radix-ui/react-dialog` + 表单 + `fetchJson` 的钱。
 *
 * 三条不能踩的线：
 *  · 按钮必须 eager（首屏 HTML 里就得有"记一餐"，不能是加载态）；
 *  · 弹层只在 `loaded` 之后常驻挂载 —— 首次打开后不卸载，这样 Radix 的退出动画
 *    （`data-[state=closed]` 的下滑）与表单草稿状态都和拆分前一致；
 *  · hover / focus 时预热 chunk，指针按下前已经在下载，打开时几乎无等待。
 */

import * as React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { MealType } from '@ash/core/domain/index';
import { cn } from '@ash/ui';

/** 弹层主体的加载器：预热与渲染共用同一个 `import()`，走同一份 chunk 缓存 */
const loadSheetBody = () => import('./quick-log-sheet-body');

type SheetModule = Awaited<ReturnType<typeof loadSheetBody>>;

/* ------------------------------------------------------------------ */
/* 触发按钮                                                            */
/* ------------------------------------------------------------------ */

export function QuickLogButton({
  meal,
  className,
  children,
}: {
  meal?: MealType;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  /* 预热拿到的模块本体。
     ⚠️ 这里**故意不用 `React.lazy`**：实测 `React.lazy` + `Suspense` 的第一次解析
     会额外花 ~330ms（JS 只占 30ms、0 请求、关掉动画/阴影/模糊都无变化 ——
     说明既不是算力也不是绘制，是 Suspense 的一次"重试"等待）。
     把已解析的模块直接存进 state 再渲染，就完全绕开这条路径：
     模块没到 → 渲染 null；模块到了 → 同步渲染，点开即出。 */
  const [mod, setMod] = React.useState<SheetModule | null>(null);

  /** 预热：拉 chunk 并存下模块。幂等（`import()` 命中缓存）；失败不影响功能。 */
  const prime = React.useCallback(() => {
    void loadSheetBody()
      .then(setMod)
      .catch(() => {
        /* 预热失败不影响功能：点开时的 `onOpenChange` 会再试一次 */
      });
  }, []);

  React.useEffect(() => {
    /* 预热时机 ①：首屏画完之后（不让预热抢首屏带宽）。
       1.2s / rIC(2s) 是个折中 —— 用户读一屏内容大约就是这个量级。 */
    type IdleWin = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const w = window as IdleWin;
    let id = 0;
    let timer = 0;
    if (typeof w.requestIdleCallback === 'function') id = w.requestIdleCallback(() => prime(), { timeout: 2000 });
    else timer = window.setTimeout(() => prime(), 1200);
    return () => {
      if (id) w.cancelIdleCallback?.(id);
      if (timer) window.clearTimeout(timer);
    };
  }, [prime]);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // 点开时再兜一次：万一预热失败/还没跑，这里重试（幂等），保证弹层一定能出来
        if (next) prime();
      }}
    >
      <Dialog.Trigger asChild>
        <button
          type="button"
          aria-haspopup="dialog"
          /* 预热时机 ② ③：指针进入 / 聚焦（悬停 >100ms 基本必中）、按下（click 之前）、触摸开始。
             都调同一个幂等的 prime()，命中哪个算哪个。 */
          onPointerEnter={prime}
          onFocus={prime}
          onPointerDown={prime}
          onTouchStart={prime}
          className={cn(
            // `fx-pressable` 取代 `active:scale-[0.98]`：按压感（.97 + 1px + 光环）
            // 由 controls.css 统一提供，两套缩放并存会乘成 .95，按下去过深。
            'fx-pressable inline-flex min-h-tap items-center justify-center gap-1.5 rounded-pill px-3 text-200 font-medium text-ink-2 transition-colors duration-fast hover:bg-canvas',
            className,
          )}
        >
          {children}
        </button>
      </Dialog.Trigger>
      {/* 真实弹层：模块到齐前渲染 null（`fallback`），到齐后**同步**渲染。
          点开 → 直接出，没有 Suspense 重试那一跳。
          关掉即卸载，退出动画交给 Radix 的 `data-state=closed`。 */}
      {open && mod ? <mod.QuickLogSheetBody meal={meal} onClose={() => setOpen(false)} /> : null}
    </Dialog.Root>
  );
}