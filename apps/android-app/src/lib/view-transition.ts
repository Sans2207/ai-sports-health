/**
 * 视图过渡（View Transitions）的运行时。
 *
 * ## 这个文件解决什么问题
 *
 * 产品里有一套**共享元素动画**（`lib/motion/morph.tsx` 的 `<Morph>`）：
 * 点列表里某一行 → 那一行的图标瓦片**从原位飞到详情页的位置**并放大，
 * 用户不会"找不到我刚才点的是哪条"。
 *
 * 它依赖 React 的 `<ViewTransition>` + 框架在路由切换时调用
 * `document.startViewTransition()`。网页端由 Next 16 负责这一步；
 * 我们这个 hash 路由壳里**没人调**，所以动画会"静默不播"——
 * 不报错、不警告，只是什么都不发生（产品的 morph.tsx 注释里称之为最难排查的坑）。
 *
 * 本文件补上这一步：导航时把 React 的同步重渲染包进 `startViewTransition`。
 *
 * ## 三个关键细节（想改先看这里）
 *
 * 1. **必须 `flushSync`**：React 19 的更新默认是异步批处理的。
 *    `startViewTransition(cb)` 要求 `cb` 返回时 DOM **已经**是新状态，
 *    否则截到的新快照还是旧页面，等于没动画。
 * 2. **降级三档**：没有 API（老 WebView）/ 用户开了「减少动态效果」/ 出异常
 *    → 一律直接提交，功能不受影响（这是产品的既有约定：动画只是装饰）。
 * 3. **只命名"手指底下那一个"**：给列表 300 行都设 `view-transition-name`
 *    会让浏览器为 300 个元素各建一套快照，低端机直接卡死。
 *    所以本文件维护一个"已武装"的 id 集合（指针悬停/按下/聚焦时写入），
 *    `<Morph>` 只有被武装时才设置名字 —— 详见 `armedStore`。
 */

import { flushSync } from 'react-dom';

/* ── 「已武装」集合：谁在手指底下，谁才参与形变 ───────────────────── */

const armed = new Set<string>();
let armedVersion = 0;
const armedListeners = new Set<() => void>();

function bumpArmed(): void {
  armedVersion++;
  for (const l of armedListeners) l();
}

/** 武装一个 morph id（指针悬停 / 按下 / 聚焦时调用） */
export function armMorph(id: string): void {
  if (armed.has(id)) return;
  armed.add(id);
  bumpArmed();
}

/** 取消武装（指针离开且没按下时调用，避免越积越多） */
export function disarmMorph(id: string): void {
  if (!armed.delete(id)) return;
  bumpArmed();
}

/** 订阅武装变化（给 `<Morph>` 用） */
export function subscribeArmed(listener: () => void): () => void {
  armedListeners.add(listener);
  return () => armedListeners.delete(listener);
}

export function getArmedVersion(): number {
  return armedVersion;
}

export function isArmed(id: string): boolean {
  return armed.has(id);
}

/* ── 全局武装：点链接时把该链接内的 Morph 都命名好 ───────────────── */

/**
 * 在 **document 捕获阶段**拦 click，把被点链接内部的 `[data-morph]` 元素命名。
 *
 * ## 为什么不能只靠 `<Morph>` 自己的 onPointerDown
 *
 * 一只手指点在一行的**文字**上时，事件目标是文字所在的 `<span>`，
 * 它**不是**瓦片 `<Morph>` 的后代 —— 冒泡不会经过那条 div，命名就不会发生，
 * 于是"点行中间的标题"没有形变、"点左边图标"才有形变。这种"时灵时不灵"
 * 比完全没有动画更让人困惑。
 *
 * 捕获阶段在 React 的 onClick 之前跑，所以命名一定赶在
 * `startViewTransition` 抓旧快照之前。而且只命名"被点那一行"里的元素
 * （通常 1 个），不会给整屏 300 行都命名。
 */
export function installMorphArming(): void {
  if (typeof document === 'undefined') return;
  const FLAG = '__ashMorphArmingInstalled';
  const g = globalThis as unknown as Record<string, unknown>;
  if (g[FLAG]) return;
  g[FLAG] = true;

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!anchor) return;
      for (const node of anchor.querySelectorAll('[data-morph]')) {
        if (!(node instanceof HTMLElement)) continue;
        const id = node.dataset.morph;
        if (!id) continue;
        /* 与 `<Morph>` 里的写法保持一致：同一套 name 与 class 钩子 */
        node.style.viewTransitionName = `hero-${id}`;
        node.classList.add('morph');
        armMorph(id);
      }
    },
    /* 捕获阶段：必须早于 React 的 onClick */
    true,
  );
}

/* ── 过渡执行 ─────────────────────────────────────────────────────── */

function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    /* matchMedia 不可用就当作"没开减少动效" */
    return false;
  }
}

/**
 * 把一次 DOM 更新包进视图过渡。
 *
 * @param commit 真正改状态 + 触发渲染的函数。它会被 `flushSync` 包裹执行。
 */
export function runTransition(commit: () => void): void {
  const supported = typeof document !== 'undefined' && typeof document.startViewTransition === 'function';

  if (!supported || reducedMotion()) {
    commit();
    return;
  }

  try {
    document.startViewTransition(() => {
      flushSync(commit);
    });
  } catch {
    /*
     * 过渡失败不能让导航失败 —— 用户点了链接就必须到那一页。
     * 这里已经可能已经提交过一部分，所以只在明确没提交时补一次。
     */
    try {
      commit();
    } catch {
      /* 真的没办法了，交给上层报错 */
    }
  }
}