/**
 * 本地界面 App 的 Tailwind 配置：**复用 apps/web 的设计令牌与主题扩展**，
 * 只把 content 换成「本 App + web + @ash/ui + @ash/three」四处，避免两套样式漂移。
 *
 * 注意：web 的 tailwind.config 里 `require('tailwindcss-animate')` 由 jiti 按
 * apps/web 的 node_modules 解析（本 App 没重复声明该依赖），这里直接 import 复用。
 */
import type { Config } from 'tailwindcss';
import webConfig from '../web/tailwind.config';

const config: Config = {
  ...webConfig,
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
    // 复用 web 的卡片组件（样式类必须被扫到，否则打包后类不生成）
    '../web/src/**/*.{ts,tsx}',
    '../../packages/ui/src/**/*.{ts,tsx}',
    /*
     * ⚠️ 必须包含 @ash/three —— 2026-11-02 抓到的真实 bug。
     *
     * 肌肉热力图 / 配重视图（`packages/three/src/**`）里用了 Tailwind 任意值类：
     *   · `MuscleMap2D.tsx`  `max-w-[230px]`（人体图 svg 的宽度上限）
     *   · `MuscleMap2D.tsx`  `min-h-[76px]`（图下方详情面板的最小高度）
     * 漏扫的后果不是报错，而是**这两个类根本不生成**，于是：
     *   · 人体图 296px 而不是 230px（卡片整体高 81px）；
     *   · 详情面板 24.8px 而不是 76px（内容挤成一条）。
     * 像素对照时它表现为"肌肉图卡差 81px、底栏玻璃后面那块不一样"。
     *
     * web 的 tailwind.config 里本来就有这一项，且写了同样的警告
     * （漏扫会让 `-z-10` 变成 `z-index:auto`，深色主题下整个首屏被背景层盖住）。
     * 这个 App 的 content 当时是手写的四项，漏了它 —— 现在补齐。
     */
    '../../packages/three/src/**/*.{ts,tsx}',
  ],
};

export default config;
