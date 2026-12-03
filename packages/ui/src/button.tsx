'use client';

/**
 * Button（规格 §11.3 法则 #10：按钮层级固定，一屏一个主按钮）
 *
 * 层级：
 *  primary  主 = 深色大胶囊（48~52 高）
 *  outline  次 = 白底描边
 *  ghost    标签 = 浅色胶囊/纯文字
 *  danger   危险操作
 *
 * 触控目标 ≥ 44×44（规格 §11.4 / §11.8 禁令 #12）
 *
 * ── 2026-10-19 视觉重构 ────────────────────────────────────────────
 * ① 主按钮换成**品牌渐变**（不是纯墨黑）：一屏只有一个主按钮，
 *    它就应该是全站最好看的那颗按钮。深色主题下渐变自动换成亮色版。
 * ② 修掉一个真实的无障碍问题：`primary` 原先写死 `text-white`，
 *    而深色主题下 `--c-ink` 是近白色 → "近白底 + 白字" 实测 1.14:1。
 *    现在文字色跟着主题走（深色主题用深字）。
 * ③ 新增 `glow` 变体的一层外发光（只给主按钮，hover 时出现）。
 */

import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from './lib/cn.ts';
import { usePress } from './press.tsx';

const buttonVariants = cva(
  // 基础：最小触控高度、焦点环保留（由全局 :focus-visible 提供）、禁用态统一
  //
  // ── 2026-10-30 · 方案 v3.4（批次 C / E54）──────────────────────────────
  // 加了 `relative` + `fx-pressable`：按压实感（scale .97 + translateY 1px +
  // 以按压点为圆心的光环）统一由 `styles/controls.css` 的 `.fx-pressable` 提供，
  // 全站每一颗 <Button> 自动获得，不需要逐个页面挂 hook。
  // 同时**去掉**了原来的 `active:scale-[0.98]`：两套缩放会相乘（.98×.97≈.95），
  // 按下去会比设计值深一档；现在只剩一条通路，数值由 E54 唯一规定。
  // ⚠️ size="sm" 的 `h-9 min-h-tap` 是既有特殊配置（36px 视觉 / 44px 命中区），
  //    本次一个字符都没动。
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-pill font-medium ' +
    'relative fx-pressable ' +
    'transition-[background-color,color,box-shadow] duration-fast ease-out ' +
    'disabled:pointer-events-none disabled:opacity-[0.55]',
  {
    variants: {
      variant: {
        /**
         * 主按钮：浅色主题「深墨底 + 白字」；深色主题改为**液态玻璃墨底 + 亮字**。
         *
         * ⚠️ 文字色必须按主题分开：深色主题下 `--c-ink` 是近白色，
         *    若写死 `text-white` 会变成"近白底 + 白字"（实测 1.14:1，不可读）。
         *
         * 2026-10-22：深色主题原先用「蓝→青品牌渐变 + 深字」，
         * 按反馈"蓝紫色太丑"换成**中性墨色液态玻璃**：
         *   · `bg-ink` 在深色主题下是近白 —— 改用 `bg-ink text-canvas` 这条线不通，
         *     因为深色主题的主按钮必须是"亮底深字"，所以显式指定中性灰阶。
         *   · 换成中性层后，重音色只留给真正需要强调的数据（图表、徽标）。
         */
        primary:
          'bg-ink text-white hover:bg-ink/90 ' +
          'dark:bg-[linear-gradient(168deg,#4a5263_0%,#333a48_52%,#262c37_100%)] dark:text-[#f2f5fa] ' +
          'dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),inset_0_-1px_0_rgba(0,0,0,0.45)] dark:hover:brightness-110',
        outline: 'bg-card text-ink shadow-1 hover:bg-canvas',
        ghost: 'bg-transparent text-ink-2 hover:bg-canvas',
        subtle: 'bg-canvas text-ink-2 hover:bg-line',
        danger: 'bg-danger text-white hover:opacity-90',
      },
      size: {
        /** 主按钮：48 高（一屏只出现一个） */
        lg: 'h-12 px-6 text-300',
        /** 默认：44 高，满足最小触控目标 */
        md: 'h-11 px-5 text-200',
        /** 保持紧凑观感，但 min-h-tap 兜住 44px 触控红线（§11.4 / §18.6 判据 7） */
        sm: 'h-9 min-h-tap px-4 text-100',
        icon: 'h-11 w-11 p-0',
      },
      block: {
        true: 'w-full',
      },
      /** 主按钮的外发光（只建议给 primary 用；hover 时才亮） */
      glow: {
        true: 'hover:shadow-[0_8px_28px_-8px_var(--c-brand-1)]',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** 以子元素渲染（例如包一层 <Link>），保持样式不变 */
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      block,
      glow,
      asChild = false,
      disabled,
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      ...props
    },
    ref,
  ) => {
    // 「被按到了」的实感由 usePress 补两件 CSS 做不到的事（E54 / E83）：
    //   ① 记录按压点 → 光环以指尖为圆心，而不是永远从中心扩散；
    //   ② 可选触觉（E84，未传就不震）。
    // 视觉本体仍在 controls.css 的 `.fx-pressable`，所以**即使 JS 没水合**，
    // `:active` 也给了 scale .97 + 中心光环 —— 这是渐进增强，不是依赖。
    const press = usePress({ disabled });
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        // 方案 §4B.4 / §9.7：disabled 必须 α ≥ .55 **且**有 aria-disabled，
        // 不能只靠 opacity。原生 disabled 会同时丢掉 tab 焦点，所以 aria 这一半必须显式给。
        disabled={asChild ? undefined : disabled}
        aria-disabled={props['aria-disabled'] ?? (disabled || undefined)}
        className={cn(buttonVariants({ variant, size, block, glow }), className)}
        // 调用方自己的处理器照常执行（不覆盖，只串联）
        onPointerDown={(event) => {
          press.onPointerDown(event);
          onPointerDown?.(event);
        }}
        onPointerUp={(event) => {
          press.onPointerUp(event);
          onPointerUp?.(event);
        }}
        onPointerCancel={(event) => {
          press.onPointerCancel(event);
          onPointerCancel?.(event);
        }}
        onPointerLeave={(event) => {
          press.onPointerLeave(event);
          onPointerLeave?.(event);
        }}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { buttonVariants };
