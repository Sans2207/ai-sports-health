'use client';

/**
 * GSAP 接入基座（本项目唯一入口）
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────
 * 直接 import `gsap` 到哪个组件里，那个组件就**静态吃下 67 KB gzip**（实测
 * index.js + gsap-core.js + CSSPlugin.js = 231.9 KB raw / **66.9 KB gzip**）。
 * 首屏预算只有 262 KB，当前已用 167.2 KB，余量 94.8 KB —— 一次性吃掉 67 KB
 * 等于把余量花掉七成，而且没有任何页面真的"首屏就需要 GSAP 才能读"。
 *
 * 所以本项目的规矩是：
 *   ① 一律 `import { getGsap } from '@/lib/motion/gsap'`（**异步拿**），
 *      不静态 import 'gsap'。`getGsap()` 内部是动态 import，Next 会把它切到
 *      独立 chunk，首屏不下这个 chunk。
 *   ② 动画只在 `useGSAP()` 里跑（见 `use-anim.tsx`），保证只在客户端。
 *   ③ reduced-motion / 低端机 → `motionEnabled()` 返回 false，**连 gsap 都不下载**，
 *      组件走静态构图（"少的是动效，不是信息"——与 packages/three 的 calm 档同一条原则）。
 *
 * ── 为什么不用 framer-motion / motion ───────────────────────────────
 * 仓库依赖里有 `motion` 但**全仓零引用**（docs/effects-manifest.md §2 记录过），
 * 且它的 layout 动画会读 getBoundingClientRect（强制同步布局）。GSAP 这边
 * 只动 transform/opacity，且 timeline 可以精确到"收敛后停帧"，与本项目
 * "不许常驻 rAF"的纪律一致。
 */

/** 触发动画的下限：这台机器/这个用户愿意看动效吗 */
export interface MotionPrefs {
  /** 用户是否要求减少动效（prefers-reduced-motion: reduce） */
  reduced: boolean;
  /** 是否触屏/粗指针（触屏上大面积位移会晕，且更费电） */
  coarsePointer: boolean;
  /** 是否省流量（navigator.connection.saveData） */
  saveData: boolean;
  /** 是否低端设备（deviceMemory ≤ 2 或 hardwareConcurrency ≤ 2） */
  lowEnd: boolean;
  /** 最终裁决：要不要跑动效 */
  enabled: boolean;
}

const DEFAULT_PREFS: MotionPrefs = {
  reduced: false,
  coarsePointer: false,
  saveData: false,
  lowEnd: false,
  enabled: true,
};

/**
 * 读一次动效偏好。
 *
 * ⚠️ 只在浏览器里调用（SSR 阶段返回"允许"，因为 SSR 不下发任何 gsap 代码，
 *    真正的判断发生在客户端挂载时）。
 *
 * 为什么返 enabled 而不是让调用方自己拼条件：
 *   五个条件散落在 20 个组件里，早晚会有一个漏判 —— 这就是"降级不统一"的来源。
 */
export function readMotionPrefs(): MotionPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;

  const mq = (q: string) => {
    try {
      return typeof window.matchMedia === 'function' && window.matchMedia(q).matches === true;
    } catch {
      return false;
    }
  };

  const reduced = mq('(prefers-reduced-motion: reduce)');
  const coarsePointer = mq('(pointer: coarse)');

  // saveData / deviceMemory 不在标准 lib.d.ts 里，用窄化读取而不是 any
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean };
    deviceMemory?: number;
  };
  const saveData = nav.connection?.saveData === true;
  const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 8;
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 8;
  const lowEnd = mem <= 2 || cores <= 2;

  return { reduced, coarsePointer, saveData, lowEnd, enabled: !(reduced || saveData || lowEnd) };
}

/* ------------------------------------------------------------------ */
/* gsap 本体：异步、单例                                                */
/* ------------------------------------------------------------------ */

type GsapModule = typeof import('gsap');
type GsapInstance = GsapModule['gsap'];

let cached: GsapInstance | null = null;
let pending: Promise<GsapInstance> | null = null;

/**
 * 异步拿 gsap 实例（单例）。
 *
 * 语义与 vanilla import 的区别只有一个：**要先 await**。
 * 这样 Next 会把它切成独立 chunk，首屏不下载（实测 66.9 KB gzip）。
 *
 * 并发调用会复用同一个 Promise —— 不要在组件里各写一份 dynamic import，
 * 否则同一份 chunk 会被请求多次（虽然浏览器有缓存，但会让 chunk 图更碎）。
 */
export async function getGsap(): Promise<GsapInstance> {
  if (cached) return cached;
  if (pending) return pending;

  pending = import('gsap').then((mod) => {
    cached = mod.gsap;
    // 项目级默认值：与设计令牌对齐（--d-med 240ms / --ease-out）
    // 注意这里只是"没写时用这个"，不是全局覆盖；局部仍可显式覆盖。
    cached.defaults({ duration: 0.42, ease: 'power2.out' });
    return cached;
  });

  return pending;
}

/* ------------------------------------------------------------------ */
/* 缓动与时长：直接用 GSAP 内置名，不复制设计令牌                        */
/* ------------------------------------------------------------------ */

/**
 * 这里**刻意不导出** `EASE` / `DUR` 常量表。
 *
 * 原因：GSAP 的 ease 名（`power2.out` / `power2.inOut`）与设计令牌的
 * cubic-bezier（`--ease-out` = `cubic-bezier(0.22,1,0.36,1)`）**本来就是同一族曲线**，
 * 再抄一份数字进 TS 只会产生"两处定义、一处漂移"的风险 ——
 * 而且没人调用的常量表就是死代码（本项目 `packages/ui/src/motion.tsx`
 * 同样以"不留没用的抽象"为原则）。
 *
 * 现行做法：动画里直接写 GSAP 的 ease 名（`power2.out` / `power2.inOut` /
 * `back.out(1.7)`），它们的观感与令牌一致；需要精确对齐某个令牌时，
 * 在那个动画旁边写一行注释说明对应关系，而不是维护一张全局表。
 */

/* ------------------------------------------------------------------ */
/* 关于 ScrollTrigger：本项目刻意**不提供**封装                          */
/* ------------------------------------------------------------------ */
/**
 * 本项目**不引入 ScrollTrigger**（`gsap-scrolltrigger` skill 读完后的一致结论）。
 *
 * 理由（`docs/GSAP技能包-学习与落地手册.md` §2.3 有完整论证）：
 *   ① 本项目的滚动效果已经用 **CSS Scroll-Driven Animations**
 *      （`globals.css` 的 `animation-timeline: scroll(root)` + `@supports` 包裹）实现 ——
 *      浏览器合成线程驱动，**零 JS、零监听、零常驻 rAF**，
 *      不支持时由 `@supports` 天然降级为静态。这比 ScrollTrigger 更便宜也更稳。
 *   ② ScrollTrigger 是 **+17.2 KB gzip**（实测），且会挂一整套全局
 *      scroll/resize/touch 监听、ticker 常驻 —— 与本项目"动效收敛即停帧"的纪律冲突。
 *   ③ 它独有的能力（pin / snap / 程序化 seek）目前**没有真实需求**。
 *
 * 所以这里不导出 `getScrollTrigger()`：留一个没人调的封装只会让下一个人
 * 以为"本项目在用 ScrollTrigger"，然后照着它写出第二套滚动方案。
 *
 * 如果将来真出现了 pin / snap 的明确需求，再按 `getGsap()` 的同一模式
 * （动态 import + 单例 + `gsap.registerPlugin`）单独加一个函数，
 * 并同步更新上面那份手册 §2.3。
 */