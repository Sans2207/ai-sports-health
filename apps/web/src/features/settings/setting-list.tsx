/**
 * 设置式分组列表（总纲 §4.1 行式列表 / §6 模板 B 的行语法）
 *
 * 一组 = 一张 Card + divide-y 行；行高 56、px-4。
 * 纯展示组件、不含 hooks —— 服务端组件与客户端组件都能直接引用。
 */

import * as React from 'react';
import Link from 'next/link';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { Card, cn } from '@ash/ui';

/** 行基线：56 高、左右 16、图标 + 文本 + 右侧量（总纲 §4.1） */
const ROW = 'flex min-h-[56px] w-full items-center gap-3 px-4 text-left';

const ICON = 'h-4 w-4 shrink-0 text-ink-3';

/** 原生下拉的统一写法（settings / household 两页共用） */
export const SELECT_CLASS =
  'h-11 w-full rounded-md bg-canvas px-3 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none';

/** 分组外壳：小标题 + 一张装所有行的卡 */
export function SettingsGroup({
  title,
  children,
  className,
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('space-y-2', className)}>
      {title ? <h2 className="px-1 text-100 font-semibold tracking-title text-ink-3">{title}</h2> : null}
      {/* 行分隔线用 `.fx-sep`（材质层 E07 的行式版本）而不是 `divide-line-soft`：
          --c-line-soft(#e8e8e6) 是**硬线**，在"一张卡里装 4~6 行"的场景会读出
          "表格框"；发丝线（α.055）只做"在哪儿断行"的暗示，卡读起来更像一整块材质。
          ⚠️ 这里换的是**行与行之间**（纯分隔），不是控件的唯一边界，
          所以不违反 WCAG 1.4.11（见 material.css 里 .fx-sep 的注）。 */}
      <Card className="overflow-hidden p-0">
        <ul className="divide-y fx-sep">{children}</ul>
      </Card>
    </section>
  );
}

interface RowParts {
  icon?: LucideIcon;
  label: React.ReactNode;
  /** 右侧的量（数值 / 状态），次要色 */
  value?: React.ReactNode;
  className?: string;
}

function RowContent({ icon: Icon, label, value }: RowParts) {
  return (
    <>
      {Icon ? <Icon className={ICON} strokeWidth={1.5} aria-hidden /> : null}
      <span className="min-w-0 flex-1 truncate text-200 text-ink">{label}</span>
      {value != null ? <span className="shrink-0 text-100 tnum text-ink-3">{value}</span> : null}
      <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
    </>
  );
}

/** 路由行：站内跳转 */
export function SettingsLinkRow({ href, ...parts }: RowParts & { href: string }) {
  return (
    <li>
      <Link href={href} className={cn(ROW, 'transition-colors duration-fast hover:bg-canvas', parts.className)}>
        <RowContent {...parts} />
      </Link>
    </li>
  );
}

/** 下载行：文件流（/api/**）必须走原生 <a>，不能被 Link 接管 */
export function SettingsDownloadRow({ href, ...parts }: RowParts & { href: string }) {
  return (
    <li>
      <a href={href} download className={cn(ROW, 'transition-colors duration-fast hover:bg-canvas', parts.className)}>
        <RowContent {...parts} />
      </a>
    </li>
  );
}

/** 只读行：账号、版本这类不需要点击的信息 */
export function SettingsStaticRow({ icon, label, value, className }: RowParts) {
  return (
    <li className={cn(ROW, className)}>
      {icon ? React.createElement(icon, { className: ICON, strokeWidth: 1.5, 'aria-hidden': true }) : null}
      <span className="min-w-0 flex-1 truncate text-200 text-ink">{label}</span>
      {value != null ? <span className="shrink-0 text-100 text-ink-3">{value}</span> : null}
    </li>
  );
}

/** 控件行：label 左 32%、控件右 68%（总纲 §6 模板 D） */
export function SettingsControlRow({
  icon,
  label,
  children,
  className,
}: {
  icon?: LucideIcon;
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <li className={cn('flex min-h-[56px] items-center gap-3 px-4', className)}>
      {icon ? React.createElement(icon, { className: ICON, strokeWidth: 1.5, 'aria-hidden': true }) : null}
      <span className="w-1/3 shrink-0 text-200 text-ink">{label}</span>
      <div className="flex min-w-0 flex-1 justify-end">{children}</div>
    </li>
  );
}

/** 动作行：点一下执行（同步、全部已读这类） */
export function SettingsActionRow({
  icon: Icon,
  label,
  value,
  action = <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />,
  disabled,
  onClick,
}: RowParts & { action?: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={cn(ROW, 'transition-colors duration-fast hover:bg-canvas disabled:opacity-45')}
      >
        {Icon ? <Icon className={ICON} strokeWidth={1.5} aria-hidden /> : null}
        <span className="min-w-0 flex-1 truncate text-200 text-ink">{label}</span>
        {value != null ? <span className="shrink-0 text-100 tnum text-ink-3">{value}</span> : null}
        {action}
      </button>
    </li>
  );
}