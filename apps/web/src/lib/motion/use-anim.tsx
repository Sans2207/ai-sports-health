'use client';

/**
 * useAnim —— 本项目的 GSAP 动画挂载点（唯一入口）
 *
 * ── 为什么不用官方 `useGSAP()` ──────────────────────────────────────
 * `@gsap/react` 的 `useGSAP()` 是官方推荐做法，它的回调在 `useLayoutEffect`
 * 里**同步**执行。本项目用不了，原因很具体：
 *
 *   gsap 本体是**动态 import** 的（实测 66.9 KB gzip，首屏预算只剩 94.8 KB，
 *   不允许静态进首屏）。动态 import 意味着拿到 gsap 时回调早已返回，
 *   而 `useGSAP()` 无法 await。
 *
 * 官方 SKILL（gsap-react）对这种情况给了明确许可：
 *   "It's okay to use gsap.context() inside a regular useEffect() …
 *    When doing so, **always** call ctx.revert() in the effect's cleanup"
 * 本文就严格按这条走：`gsap.context(fn, scope)` + `ctx.revert()`。
 * 于是 `contextSafe` 的能力也自己补了一份（见下方 `ctxRef`）：
 * 事件回调里创建的动画用 `ctxRef.current.add(() => …)` 登记，
 * 卸载时同样被 revert —— 这正是官方 "Context-Safe Callbacks" 一节要解决的问题。
 *
 * ── 强制 scope ─────────────────────────────────────────────────────
 * 官方 "Do Not" 第一条：不要用无 scope 的选择器。这里把 scope 设为**必填**，
 * 从类型上堵死。`$()` 只在 root 内部查询。
 *
 * ── 三条降级（与 packages/three 的 calm 档同一套裁决）────────────────
 *   reduced-motion / saveData / 低端机 → 回调**不执行**，连 gsap chunk 都不下载。
 *   组件必须能在"没有动画"的情况下仍是完整可读的静态构图。
 *
 * 用法：
 * ```tsx
 * 'use client';
 * const ref = useRef<HTMLDivElement>(null);
 * useAnim((gsap, { $ }) => {
 *   gsap.from($('[data-anim]'), { y: 12, autoAlpha: 0, stagger: 0.06 });
 * }, { scope: ref });
 * return <div ref={ref}>…<li data-anim />…</div>;
 * ```
 */

import * as React from 'react';
import { getGsap, readMotionPrefs, type MotionPrefs } from './gsap';

type Gsap = Awaited<ReturnType<typeof getGsap>>;
type GsapContext = ReturnType<Gsap['context']>;

export interface AnimContext {
  /** 已确定要跑动效的偏好（enabled 恒为 true） */
  prefs: MotionPrefs;
  /** scope 根元素 */
  root: HTMLElement;
  /** 在 root 内查询（自动跳过 scope 之外的元素） */
  $: <T extends Element = HTMLElement>(selector: string) => T[];
  /**
   * 把"稍后（事件回调里）才创建"的动画登记到当前 context，
   * 卸载时会被一并 revert —— 对应官方 useGSAP 的 `contextSafe`。
   */
  ctxRef: React.RefObject<GsapContext | null>;
}

export interface UseAnimOptions {
  /** 动画作用域根元素（**必填**，防止选择器泄漏到组件外） */
  scope: React.RefObject<HTMLElement | null>;
  /** 依赖数组；缺省 = 只在挂载时跑一次 */
  deps?: React.DependencyList;
  /**
   * 强制忽略降级闸门（默认 false）。
   * 只在"动效本身承载信息"时用。正常情况下**不要用**：降级不是坏事。
   */
  force?: boolean;
  /**
   * 闸门：false 时**连 gsap chunk 都不下载**，effect 直接空转（status 保持 'idle'）。
   *
   * ── 为什么需要这个开关（2026-10-31，实测 765ms 长任务）─────────────────
   * 首页在降速 1× 的水合期出现了一个 **765ms 的长任务**，LoAF 显示其中
   * 685ms 全在 `script`（React 的提交阶段）。二分定位：把 `AnimatedNumber`
   * 换成纯文本后长任务**归零**，确定是它的开场 `gsap.from()` 干的。
   *
   * 真正的原因不是"gsap 慢"，是**时机**：
   *   `gsap.from()` 必须读元素的当前 computed style 才能算出反向起止点，
   *   这是一次**强制样式 + 布局重算**。而在水合提交阶段做这件事，
   *   等于把整页的首次样式计算硬拽进脚本里同步付掉 —— 这一页有 4 个 SVG
   *   `feDisplacementMap` 定义 + 52 处 `backdrop-filter`，首次样式计算本身就贵。
   *   本来它可以被浏览器"摊"到渲染帧里去，被 `from()` 一读，就变成长任务了。
   *
   * 所以：**开场动画不该走 gsap**（它天然要读样式），应交给 CSS keyframes
   * （纯声明式，浏览器自己排程，不产生强制重算）。gsap 只在"数值真的变了"
   * （用户交互之后）才需要 —— 那时候样式早已稳定，读一次不贵。
   */
  enabled?: boolean;
}

export type AnimStatus = 'idle' | 'skipped' | 'ran';

type AnimFn = (gsap: Gsap, ctx: AnimContext) => void | (() => void);

/**
 * 跑一段 GSAP 动画，卸载 / 依赖变化时自动 revert。
 *
 * 返回值给 DOM 用（配合 `data-anim-status`）：
 *   'idle'    还没跑（首帧 / SSR）
 *   'skipped' 被降级闸门拦了 → 组件应呈现静态终态
 *   'ran'     跑完了
 */
export function useAnim(fn: AnimFn, options: UseAnimOptions): AnimStatus {
  const { scope, deps = [], force = false, enabled = true } = options;
  const [status, setStatus] = React.useState<AnimStatus>('idle');

  // fn 每次渲染都是新函数；用 ref 存住，避免依赖抖动导致重复跑
  const fnRef = React.useRef(fn);
  fnRef.current = fn;

  /**
   * ⚠️ 依赖数组**不能**写成 `[scope, force, ...deps]`。
   * React 的硬性要求：同一个 effect 的依赖数组**长度**必须在组件生命周期内恒定。
   * 而调用方传的 `deps` 长度是可变的（各组件不一样），展开后一旦长度变化，
   * React 会把 hook 的槽位错位 —— 这类 bug 极难排查，只在特定组件组合下复现。
   *
   * 做法：把 deps **序列化成一个字符串**，作为"长度恒为 1"的依赖项。
   * 本项目实际用到的依赖都是可序列化的原始值：
   *   - `AnimatedNumber`：[value, precision, group, duration]
   *   - `ai-chat-panel`：[messages.length]
   * 序列化失败（传了函数 / DOM）时退化为每次都重跑 —— 宁可多跑一次，也不要漏跑。
   */
  let depsKey: string;
  try {
    depsKey = JSON.stringify(deps);
  } catch {
    depsKey = `unserializable:${Date.now()}:${Math.random()}`;
  }

  React.useEffect(() => {
    const root = scope.current;
    if (!root) return;

    /* 闸门：没打开就**连 gsap 都不去要**。见 UseAnimOptions.enabled 的注释。 */
    if (!enabled) {
      setStatus('idle');
      return;
    }

    const prefs = readMotionPrefs();
    if (!prefs.enabled && !force) {
      setStatus('skipped');
      return;
    }

    let disposed = false;
    let cleanup: (() => void) | null = null;
    let userCleanup: (() => void) | null = null;

    const ctxRef: React.RefObject<GsapContext | null> = { current: null };

    (async () => {
      const gsap = await getGsap();
      // ⚠️ await 期间组件可能已经卸载 —— 手写动态 import 最容易漏的一处
      if (disposed) return;

      const $ = <T extends Element = HTMLElement,>(selector: string): T[] =>
        Array.from(root.querySelectorAll<T>(selector));

      const animCtx: AnimContext = { prefs, root, $, ctxRef };

      // context 收集本次创建的所有 tween / timeline / ScrollTrigger，
      // revert 时连同 inline style 一起还原（官方要求）。
      const ctx = gsap.context(() => {
        const result = fnRef.current(gsap, animCtx);
        if (typeof result === 'function') userCleanup = result;
      }, root);
      ctxRef.current = ctx;

      cleanup = () => {
        // 先跑用户清理（移除事件监听），再 revert gsap 的
        try {
          userCleanup?.();
        } catch {
          /* 一处清理失败不应阻断其它清理 */
        }
        ctx.revert();
        ctxRef.current = null;
      };

      if (disposed) {
        // 又一次竞态：动画刚建好但组件已卸载
        cleanup();
        return;
      }
      setStatus('ran');
    })();

    return () => {
      disposed = true;
      cleanup?.();
      cleanup = null;
    };
    // depsKey 已经把所有依赖的内容折进一个字符串，长度恒为 1
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, force, depsKey, enabled]);

  return status;
}
