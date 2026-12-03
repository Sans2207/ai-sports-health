'use client';

/**
 * 表单行（模板 D：label 左 34%，控件右）
 *
 * 出在 features/body 是因为三个页面（档案 / BMI / 热量）都用同一套行式控件。
 * `<label htmlFor>` 与控件 id 真实关联 —— Row 内部生成 id 并注入唯一子控件，
 * 保证 axe 的 label 判据不违规。
 */

import * as React from 'react';

/** 与 @ash/ui 的 Input 同一套视觉，但用于 <select> / <input type="date"> */
export const INPUT_CLASS =
  'h-11 w-full rounded-md bg-canvas px-3 text-200 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] ' +
  'transition-shadow duration-fast focus:outline-none focus:shadow-[inset_0_0_0_1px_var(--ring-focus)]';

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  const id = React.useId();
  const control = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<{ id?: string }>, { id })
    : children;

  return (
    <div className="grid min-h-[56px] grid-cols-[34%_minmax(0,1fr)] items-center gap-3 border-b border-line-soft last:border-0">
      <label htmlFor={id} className="text-200 text-ink">
        {label}
      </label>
      <div className="min-w-0">{control}</div>
    </div>
  );
}