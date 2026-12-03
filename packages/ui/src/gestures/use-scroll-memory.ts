'use client';

/**
 * 列表滚动位置记忆（方案 E82）
 *
 * ── 为什么这件小事值得单独写 ──────────────────────────────────────
 *
 * 「点进详情 → 返回 → 又回到列表顶部」是最消耗耐心的那种交互 bug：
 * 用户刚刚在第 47 张卡上做出了决定，返回后要重新滑 4000px 找回它。
 * 加了长按/左滑之后这个问题会**更严重** —— 手势操作天然发生在列表深处。
 *
 * ── 两个必须处理的细节 ───────────────────────────────────────────
 *
 * ① **恢复的瞬间必须禁用平滑滚动**。`html { scroll-behavior: smooth }` 或
 *    系统级的平滑滚动一旦生效，恢复位置会变成"页面从顶上滑下来"的特效，
 *    比不恢复还难受。这里显式写 `scroll-behavior: auto` 恢复、下一帧再还原。
 * ② **只记一层**。不做历史栈（那是浏览器的活）。返回时恢复的是"我离开这一页时
 *    的位置"，再返回一次就是上一个位置 —— 用 `sessionStorage` 按 pathname 存。
 *
 * 存 `sessionStorage` 而不是 `localStorage`：关掉 App 再打开，回到列表顶部才对。
 */

import * as React from 'react';

const PREFIX = 'ash:scroll:';

/** 存的位置（尽量只在滚动停下来时写，避免每个像素都写一次 sessionStorage） */
export function saveScroll(pathname: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(`${PREFIX}${pathname}`, String(Math.round(window.scrollY)));
  } catch {
    // 隐私模式 / 存储满：记不住就算了，不该报错
  }
}

/**
 * 把上一次的位置恢复回来。返回一个"清理函数"，用于在页面卸载时保存。
 *
 * `ready` 控制时机：列表是异步渲染的，数据没到就 scrollTo 会被后面的
 * 内容撑开顶掉。所以调用方应当在"内容已就绪"时把 `ready` 传 true。
 */
export function useScrollMemory(pathname: string, ready = true): void {
  const restoredRef = React.useRef(false);

  React.useEffect(() => {
    restoredRef.current = false;
  }, [pathname]);

  React.useEffect(() => {
    if (!ready || restoredRef.current) return;
    restoredRef.current = true;
    let raw: string | null = null;
    try {
      raw = window.sessionStorage.getItem(`${PREFIX}${pathname}`);
    } catch {
      raw = null;
    }
    if (!raw) return;
    const y = Number(raw);
    if (!Number.isFinite(y) || y <= 0) return;

    const root = document.documentElement;
    const previous = root.style.scrollBehavior;
    // ① 关掉平滑滚动，避免"从顶上滑下来"
    root.style.scrollBehavior = 'auto';
    // 内容可能还在撑开（字体加载 / 图片），所以给两帧再恢复一次
    const apply = () => window.scrollTo({ top: y, left: 0, behavior: 'auto' });
    apply();
    const raf = requestAnimationFrame(() => {
      apply();
      root.style.scrollBehavior = previous;
    });
    return () => cancelAnimationFrame(raf);
  }, [pathname, ready]);

  // 页面卸载前保存（client 导航时 Next 会卸载旧页面）
  React.useEffect(() => {
    const onLeave = () => saveScroll(pathname);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('beforeunload', onLeave);
      // 组件卸载 = 要跳走了：这正是保存时机
      saveScroll(pathname);
    };
  }, [pathname]);
}
