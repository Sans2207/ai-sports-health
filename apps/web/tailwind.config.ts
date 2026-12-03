import type { Config } from 'tailwindcss';

/**
 * Tailwind 配置
 *
 * 原则（规格 §11.2 禁令）：只允许用设计令牌，禁止裸写 px / 颜色 / 阴影。
 * 因此这里把令牌映射成 Tailwind 语义类，业务代码写 `text-ink-2` 而不是 `text-[#4A5568]`。
 *
 * 2026-10-19 视觉重构 v2：令牌层扩容后，这里同步补上对应映射。
 * ⚠️ 新增映射**只加不改**——旧的类名含义一个都不能变，
 *    否则全站 200+ 个 tsx 的观感会一起漂移（这是"重构"变"翻车"的典型路径）。
 */
const config: Config = {
  darkMode: ['class', '[data-theme="dark"]'],
  content: [
    './src/**/*.{ts,tsx}',
    '../../packages/ui/src/**/*.{ts,tsx}',
    // ⚠️ 必须包含 @ash/three：它的组件（配重视图、肌肉热力图）也在用 Tailwind 类。
    //    漏扫的后果是这些类**根本不会生成**——比如 -z-10 变成 z-index:auto，
    //    首屏会被一个绝对定位的背景层整个盖住（深色主题下就是"黑屏"）。
    '../../packages/three/src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--c-canvas)',
        'canvas-2': 'var(--c-canvas-2)',
        card: 'var(--c-card)',
        'card-2': 'var(--c-card-2)',
        ink: {
          DEFAULT: 'var(--c-ink)',
          2: 'var(--c-ink-2)',
          3: 'var(--c-ink-3)',
        },
        accent: {
          DEFAULT: 'var(--c-accent)',
          2: 'var(--c-accent-2)',
        },
        brand: {
          1: 'var(--c-brand-1)',
          2: 'var(--c-brand-2)',
          3: 'var(--c-brand-3)',
        },
        intake: 'var(--c-intake)',
        burn: 'var(--c-burn)',
        key: 'var(--c-key)',
        kcal: 'var(--c-kcal)',
        danger: 'var(--c-danger)',
        line: {
          DEFAULT: 'var(--c-line)',
          soft: 'var(--c-line-soft)',
        },
        deep: {
          DEFAULT: 'var(--c-surface-deep)',
          2: 'var(--c-surface-deep-2)',
          3: 'var(--c-surface-deep-3)',
        },
        hairline: 'var(--c-hairline)',
        glass: 'var(--c-glass)',
      },
      borderRadius: {
        xs: 'var(--r-xs)',
        sm: 'var(--r-sm)',
        md: 'var(--r-md)',
        lg: 'var(--r-lg)',
        xl: 'var(--r-xl)',
        '2xl': 'var(--r-2xl)',
        pill: 'var(--r-pill)',
      },
      spacing: {
        1: 'var(--sp-1)',
        2: 'var(--sp-2)',
        3: 'var(--sp-3)',
        4: 'var(--sp-4)',
        5: 'var(--sp-5)',
        6: 'var(--sp-6)',
        7: 'var(--sp-7)',
        8: 'var(--sp-8)',
        9: 'var(--sp-9)',
        tap: 'var(--tap-min)',
      },
      /**
       * ⚠️ 必须保留：上面的 spacing 用设计令牌覆盖了数字键 5–9（那是"区块间距"，
       *    一路排到 --sp-9 = 112px）。而 Tailwind 的 height / width / minHeight / minWidth
       *    默认是**从 spacing 取值**的，于是 `h-9` 解析成 112px ——
       *    结果：Button 的 size="sm"（`h-9`）、所有 `h-9` 输入框、`h-9 w-9` 圆钮
       *    全被撑成 112px 高（PC 控制台右栏就是被这一条撑烂的）。
       *
       *    这里只把 **9 号键的"尺寸类"** 钉回 Tailwind 标准值（2.25rem = 36px）；
       *    间距类（p-9 / gap-9 / m-9 / space-y-9）不受影响，仍是 112px 的区块间距。
       *
       *    5–8 号键故意不动：--sp-5..8 = 24/32/48/72 已被现有页面当作
       *    图标/EmptyState 尺寸在用（观感一致），改动会波及全站排版。
       */
      height: { 9: '2.25rem' },
      minHeight: { 9: '2.25rem' },
      width: { 9: '2.25rem' },
      minWidth: { 9: '2.25rem' },
      maxWidth: {
        content: 'var(--content-max)',
      },
      boxShadow: {
        1: 'var(--sh-1)',
        2: 'var(--sh-2)',
        3: 'var(--sh-3)',
        4: 'var(--sh-4)',
        glow: 'var(--sh-glow)',
        float: 'var(--sh-float)',
        inset: 'var(--sh-inset)',
        'inner-light': 'var(--sh-inner-light)',
      },
      backgroundImage: {
        brand: 'var(--grad-brand)',
        'brand-3': 'var(--grad-brand-3)',
        sheen: 'var(--grad-sheen)',
      },
      fontSize: {
        nano: 'var(--fs-nano)',
        '75': 'var(--fs-75)',
        '100': 'var(--fs-100)',
        '200': 'var(--fs-200)',
        '300': 'var(--fs-300)',
        '400': 'var(--fs-400)',
        // v3.4：18→24 之间补 20px 中档（中文长标题），见 docs/css-ownership.md §5
        '450': 'var(--fs-450)',
        '500': 'var(--fs-500)',
        num: 'var(--fs-num)',
        hero: 'var(--fs-hero)',
        display: 'var(--fs-display)',
      },
      lineHeight: {
        tight: 'var(--lh-tight)',
        snug: 'var(--lh-snug)',
      },
      letterSpacing: {
        display: 'var(--ls-display)',
        hero: 'var(--ls-hero)',
        title: 'var(--ls-title)',
        label: 'var(--ls-label)',
      },
      transitionDuration: {
        fast: 'var(--d-fast)',
        // v3.4：六档时长家族补齐 T2/T4（原有 4 档 → 6 档），见方案 §3.1
        quick: 'var(--d-quick)',
        med: 'var(--d-med)',
        lay: 'var(--d-lay)',
        slow: 'var(--d-slow)',
        cinema: 'var(--d-cinema)',
      },
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        spring: 'var(--ease-spring)',
        cinema: 'var(--ease-cinema)',
        inout: 'var(--ease-inout)',
      },
      zIndex: {
        base: 'var(--z-base)',
        sticky: 'var(--z-sticky)',
        drawer: 'var(--z-drawer)',
        modal: 'var(--z-modal)',
        toast: 'var(--z-toast)',
      },
      keyframes: {
        'enter-up': {
          from: { opacity: '0', transform: 'translateY(12px)' },
          to: { opacity: '1', transform: 'none' },
        },
        'enter-scale': {
          from: { opacity: '0', transform: 'scale(0.96)' },
          to: { opacity: '1', transform: 'none' },
        },
        'pulse-ring': {
          '0%': { opacity: '0.5', transform: 'scale(0.9)' },
          '70%': { opacity: '0', transform: 'scale(1.5)' },
          '100%': { opacity: '0', transform: 'scale(1.5)' },
        },
      },
      animation: {
        'enter-up': 'enter-up var(--d-slow) var(--ease-cinema) both',
        'enter-scale': 'enter-scale var(--d-med) var(--ease-spring) both',
        'pulse-ring': 'pulse-ring 2.6s var(--ease-out) infinite',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};

export default config;
