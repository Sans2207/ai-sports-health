'use client';

/**
 * BeadSegmented —— 带「会滑过去的珠」的分段控件（E51 / E59 / E53 / E76 的载体）
 *
 * 为什么需要它：项目里原先有三套互不相干的分段实现
 * （`/foods` 的 pill 组、`charts.tsx` 的 `SegmentedControl`、各处手写 tablist），
 * 每一套的"选中"都是**换底色**——方案 §4B.1 的关键判据与 §12#13 都明确说：
 *   选中是瞬移（换颜色）就是廉价感的来源，**必须滑过去**。
 *
 * 这个组件只做三件事：
 *   ① 把 `BeadTrack` / `BeadSlot` 接到真实页面上（珠 + 拖尾的物理在 packages/ui）；
 *   ② 保持键盘/读屏语义（`group`+`aria-pressed` 或 `tablist`+`aria-selected`）；
 *   ③ 给「链接型分段」（食材库/冰箱库存这种换路由的）与「状态型分段」
 *      （7/30/90/365 天、中国标准/WHO）**同一个外观**，只是元素不同。
 *
 * ⚠️ 关于 `fit`：标签宽度不等的轨道（`7 天` 与 `365 天`）必须让轨道实测像素位置，
 *    否则珠宽 = 轨道宽/个数，会与槽位对不齐、切换时"跑偏"。等宽轨道（flex 均分）
 *    不要开 —— 那条通路纯 CSS，零布局读取。
 *
 * ⚠️ 不做珠的挤压/抖动（E52 撤回）：用户 2026-10-30 明确否决，珠只做位移。
 */

import * as React from 'react';
import Link from 'next/link';
import { BeadSlot, BeadTrack, cn } from '@ash/ui';

/** 图标：只要能吃 className / strokeWidth 的组件即可（lucide 的都对得上） */
export type BeadSegmentedIcon = React.ComponentType<{
  className?: string;
  strokeWidth?: number;
  'aria-hidden'?: boolean | 'true' | 'false';
}>;

export interface BeadSegmentedOption<T extends string | number> {
  value: T;
  label: string;
  icon?: BeadSegmentedIcon;
  /** 给了 href 就不是"切换状态"，而是"换页面"（渲染成 <Link>） */
  href?: string;
  disabled?: boolean;
}

export interface BeadSegmentedProps<T extends string | number> {
  options: ReadonlyArray<BeadSegmentedOption<T>>;
  value: T;
  onChange?: (value: T) => void;
  ariaLabel?: string;
  /**
   * group     → 槽位 `aria-pressed`（一组开关 / 分段筛选）
   * tablist   → 槽位 `role=tab` + `aria-selected`（视图切换）
   * radiogroup→ 槽位 `role=radio` + `aria-checked`（设置里的互斥选项，如主题三态）
   */
  role?: 'group' | 'tablist' | 'radiogroup';
  /** full = 等宽均分（默认）；fit = 贴合内容（放进 CardHeader action 时用） */
  width?: 'full' | 'fit';
  /** 关掉黏性拖尾（段数很多、或轨道很窄时避免糊成一片） */
  noEcho?: boolean;
  /** 整组禁用（比逐项传 disabled 省事；仍然可聚焦，靠 aria-disabled 说明） */
  disabled?: boolean;
  className?: string;
  /** 珠的水平/垂直内缩，默认与底栏同一档（3 / 6 → 珠视觉高 32px） */
  insetX?: number;
  insetY?: number;
}

/**
 * 文字交叉层。**类名即契约**：`.fx-bead-label*` 定义在
 * `apps/web/src/styles/controls.css`，`packages/ui/src/bead.tsx` 的 `BeadSlot`
 * 用的是同一套（链接型槽位不能直接复用 `<button>`，只能复用类名）。
 */
function SegLabel({ active, children }: { active: boolean; children: React.ReactNode }) {
  return (
    <span className="fx-bead-label" data-active={active ? '' : undefined}>
      <span className="fx-bead-label__off">{children}</span>
      <span className="fx-bead-label__on" aria-hidden="true">
        {children}
      </span>
    </span>
  );
}

export function BeadSegmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  role = 'group',
  width = 'full',
  noEcho = false,
  disabled = false,
  className,
  insetX = 3,
  insetY = 6,
}: BeadSegmentedProps<T>) {
  const found = options.findIndex((option) => option.value === value);
  const index = found < 0 ? 0 : found;
  // tablist → tab / radiogroup → radio / group → 无 role（用 aria-pressed）
  const slotRole = role === 'tablist' ? 'tab' : role === 'radiogroup' ? 'radio' : undefined;
  /* 只有 radiogroup 用"游走 tabIndex"（WAI-ARIA 单选组约定）：
     整组只占一个 Tab 停靠点，进组后在组内用方向键移动并**即时改变选中**。
     别的角色保持原行为（每个槽都能 Tab 到），避免改动已有的 Tab 顺序。
     没有这条，"看着像 radiogroup、行为却是三个按钮"比用按钮更糟。 */
  const roving = role === 'radiogroup';

  /**
   * 方向键 / Home / End：移动焦点 + 选中（radiogroup、tablist 都按自动激活处理）。
   * 跳过禁用项；到头回绕。
   */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (role !== 'radiogroup' && role !== 'tablist') return;
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0 && event.key !== 'Home' && event.key !== 'End') return;

    const slots = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-bead-slot]'));
    const from = slots.indexOf(document.activeElement as HTMLElement);
    if (!slots.length) return;
    if (from < 0 && event.key !== 'Home' && event.key !== 'End') return;

    const isDisabled = (el: HTMLElement | undefined) => el?.getAttribute('aria-disabled') === 'true';
    let next = event.key === 'Home' ? 0 : event.key === 'End' ? slots.length - 1 : from + step;
    // 最多绕一圈，跳过禁用项；全组禁用时原地不动
    for (let guard = 0; guard < slots.length; guard++) {
      next = (next + slots.length) % slots.length;
      if (!isDisabled(slots[next])) break;
      if (event.key === 'Home' || event.key === 'End') next += event.key === 'Home' ? -1 : 1;
      else next += step;
    }
    if (isDisabled(slots[next])) return;

    event.preventDefault();
    const nextSlot = slots[next];
    if (!nextSlot) return;
    nextSlot.focus();
    const option = options[next];
    if (option && !option.disabled) onChange?.(option.value);
  };

  return (
    <BeadTrack
      index={index}
      count={options.length}
      insetX={insetX}
      insetY={insetY}
      noEcho={noEcho}
      fit={width === 'fit'}
      role={role}
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className={cn(width === 'full' && 'w-full', className)}
    >
      {options.map((option, i) => {
        const active = i === index;
        const Icon = option.icon;
        // 游走 tabIndex：选中的那个是唯一 Tab 停靠点
        const tabIndex = roving ? (active ? 0 : -1) : undefined;
        const content = (
          <>
            {Icon ? <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
            <span>{option.label}</span>
          </>
        );
        const slotProps = {
          'data-bead-slot': '',
          'data-active': active ? '' : undefined,
          tabIndex,
        } as const;

        /* 链接型分段：换路由，所以必须是 <a>（<button> 会丢中键/Ctrl 点击、丢 SEO）。
           ⚠️ 语义：换路由的控件**不是 tablist**。tablist 承诺"箭头键在面板间切换、
           且存在 tabpanel 供 aria-labelledby 关联"；这里每一格换的是整页 URL，
           没有、也不该有 tabpanel —— 硬用 tablist 会读成"tab 2/2"却不指向任何面板
           （2026-10-30 批次 D 审计：`/foods` `/pantry` 的「食材域」就是这个半成品）。
           正确表达：外层 role=group + 当前项 `aria-current="page"`。 */
        if (option.href) {
          return (
            <Link
              key={String(option.value)}
              href={option.href}
              role={slotRole}
              aria-selected={role === 'tablist' ? active : undefined}
              aria-checked={role === 'radiogroup' ? active : undefined}
              aria-current={role === 'group' && active ? 'page' : undefined}
              aria-disabled={disabled || option.disabled || undefined}
              className="fx-bead-slot"
              {...slotProps}
            >
              <SegLabel active={active}>{content}</SegLabel>
            </Link>
          );
        }

        return (
          <BeadSlot
            key={String(option.value)}
            active={active}
            disabled={disabled || option.disabled}
            role={slotRole}
            tabIndex={tabIndex}
            onClick={onChange ? () => onChange(option.value) : undefined}
          >
            {content}
          </BeadSlot>
        );
      })}
    </BeadTrack>
  );
}