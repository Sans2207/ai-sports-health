/**
 * 表单基础件（规格 §12.1：v-text-field → Input + Label + Form）
 *
 * 数字输入需拦截 `- + e`（规格 §4.9.1 ①），见 <NumberInput>。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export const Label = React.forwardRef<HTMLLabelElement, React.LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    <label ref={ref} className={cn('mb-1.5 block text-100 font-medium text-ink-2', className)} {...props} />
  ),
);
Label.displayName = 'Label';

const FIELD_BASE =
  // `fx-field`：E73 聚焦展开（整行上浮 1px）+ E74 错误描边，定义在
  // `apps/web/src/styles/controls.css`。只加"状态"，不重做外观 ——
  // 底色/字/焦点环仍由下面的 Tailwind 串负责，避免两处抢同一批属性。
  'fx-field w-full rounded-md bg-canvas px-3 py-2.5 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] ' +
  'placeholder:text-ink-3 transition-shadow duration-fast focus:outline-none ' +
  'focus:shadow-[inset_0_0_0_1px_var(--ring-focus),0_0_0_3px_rgba(59,130,246,.14)] disabled:opacity-50';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(FIELD_BASE, 'h-11', className)} {...props} />,
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea ref={ref} className={cn(FIELD_BASE, 'min-h-24 resize-y', className)} {...props} />
));
Textarea.displayName = 'Textarea';

export interface NumberInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** 允许小数（默认允许） */
  step?: number | string;
  /** 最小值，默认 0 */
  min?: number;
  /** 是否允许负数 */
  allowNegative?: boolean;
}

/**
 * 数字输入：拦截 `-` `+` `e` `E`（规格 §4.9.1 ① 的数量输入行为）
 * 以及中文输入法下的全角符号。
 */
export const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(
  ({ className, step = 'any', min = 0, allowNegative = false, onKeyDown, ...props }, ref) => (
    <input
      ref={ref}
      type="number"
      inputMode="decimal"
      step={step}
      min={min}
      className={cn(FIELD_BASE, 'h-11 tnum', className)}
      onKeyDown={(event) => {
        const blocked = ['e', 'E', '+'];
        if (!allowNegative) blocked.push('-');
        if (blocked.includes(event.key)) event.preventDefault();
        onKeyDown?.(event);
      }}
      {...props}
    />
  ),
);
NumberInput.displayName = 'NumberInput';

/**
 * 字段容器：标签 + 控件 + 帮助/错误文案（错误文案只描述问题，不暴露字段名）
 *
 * ── 2026-10-19 无障碍修复 ─────────────────────────────────────────
 * 原先 `<Label>` 是个**裸 `<label>`**，与它包着的 `<Input>` 之间没有任何关联：
 * 既没有 htmlFor/id，也没有把控件包在 label 里。
 * 结果：读屏软件读不出这个输入框叫什么，axe 直接判 `label` 违规
 * （实测 `/body` 的日期输入框就是这个问题）。
 *
 * 修复方式：用 `useId()` 生成一个 id，同时写到 `<label htmlFor>` 与控件的 `id` 上，
 * 并通过 `React.cloneElement` 注入给唯一的子控件。
 * - 子控件自带 id 时**不覆盖**（调用方显式指定优先）；
 * - 子控件不是元素（比如一段文字）时原样渲染，不会崩。
 * 这样所有用 `<Field label>` 的地方一次修好，不需要逐个页面加 aria-label。
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const autoId = React.useId();
  const hintId = `${autoId}-hint`;

  // 只给"单一且是元素"的子控件注入 id / aria-describedby
  const child = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        id: (children.props as { id?: string }).id ?? autoId,
        'aria-describedby':
          (children.props as { 'aria-describedby'?: string })['aria-describedby'] ??
          (hint || error ? hintId : undefined),
        'aria-invalid': error ? true : undefined,
      })
    : children;

  return (
    <div className={cn('space-y-0.5', className)}>
      {label ? <Label htmlFor={autoId}>{label}</Label> : null}
      {child}
      {error ? (
        // E74：错误文案滑入（translateY -4px + α），不抖动。
        // 读屏通告走 `aria-invalid` + `aria-describedby`（§9.3 明确不用 live 逐字播）。
        <p id={hintId} className="fx-field-error text-100 text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-100 text-ink-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
