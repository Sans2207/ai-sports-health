'use client';

/**
 * Toast —— 自绘胶囊提示（方案 E42 / §6B.5）
 *
 * 替代 sonner，两个理由：
 *   ① **首屏 −10.5 KB gz**（预算：`/` 278 → 267.5）。这是 `/` 达标路上单项最大的一块。
 *   ② sonner 的样式是它的，我们只能"覆盖"；而 Toast 是用户唯一会"感觉到贵"的小东西，
 *      它必须和底栏胶囊是同一套材质语言。
 *
 * 规格（方案 §6B.5 已定，不要改）：
 *   · **同屏只有 1 条**：新的替换旧的，不堆叠（堆叠是廉价感的第一来源）
 *   · 4.5s 自动消失；指针进入或焦点进入时暂停计时
 *   · 成功/信息 → `role="status"`（polite）；失败/警告 → `role="alert"`（assertive）
 *   · 耗时 < 400ms 的操作**不弹**（由调用方决定，见 §6B.5）
 *   · 删除类操作给"撤销"，窗口 8s
 */

import * as React from 'react';

export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  description?: string;
  /** 撤销之类的行内动作 */
  action?: ToastAction;
  /** 覆盖默认 4500ms */
  duration?: number;
  id?: string;
}

interface ToastRecord {
  id: string;
  tone: ToastTone;
  message: string;
  description?: string;
  action?: ToastAction;
  duration: number;
}

type Listener = (record: ToastRecord | null) => void;

/* ── 极简 store：单实例、无依赖 ───────────────────────────────────────── */

let current: ToastRecord | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
const listeners = new Set<Listener>();

function emit() {
  for (const fn of listeners) fn(current);
}

function clearTimer() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function arm(record: ToastRecord) {
  clearTimer();
  if (record.duration <= 0) return;
  timer = setTimeout(() => {
    dismiss();
  }, record.duration);
}

function show(tone: ToastTone, message: string, options: ToastOptions = {}) {
  seq += 1;
  // 新的一条**替换**旧的：调用 clearTimer 而不排队，这是"同屏 1 条"的实现
  clearTimer();
  current = {
    id: options.id ?? `t${seq}`,
    tone,
    message,
    description: options.description,
    action: options.action,
    duration: options.duration ?? 4500,
  };
  emit();
  arm(current);
  return current.id;
}

export function dismiss() {
  clearTimer();
  current = null;
  emit();
}

/** 指针/焦点在胶囊里时暂停计时，离开后重新计时（读长错误信息时不会被抽走） */
export function pauseToast() {
  clearTimer();
}

export function resumeToast() {
  if (current) arm(current);
}

export const toast = {
  success: (message: string, options?: ToastOptions) => show('success', message, options),
  error: (message: string, options?: ToastOptions) => show('error', message, options),
  info: (message: string, options?: ToastOptions) => show('info', message, options),
  warning: (message: string, options?: ToastOptions) => show('warning', message, options),
  message: (message: string, options?: ToastOptions) => show('info', message, options),
  dismiss,
};

/* ── 图标：手写 16px 描边，不引图标库（首屏省一个 chunk） ─────────────── */

const ICON_PATHS: Record<ToastTone, string> = {
  success: 'M3.5 8.5l3 3 6-6.5',
  error: 'M5 5l6 6M11 5l-6 6',
  warning: 'M8 4v5M8 11.6v.4',
  info: 'M8 7.2v4.4M8 4.4v.4',
};

function ToastIcon({ tone }: { tone: ToastTone }) {
  return (
    <svg
      className="fx-toast__icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {tone === 'success' || tone === 'error' ? (
        <path d={ICON_PATHS[tone]} />
      ) : (
        <>
          <circle cx="8" cy="8" r="6" strokeWidth={1.4} />
          <path d={ICON_PATHS[tone]} />
        </>
      )}
    </svg>
  );
}

/* ── 渲染层 ───────────────────────────────────────────────────────────── */

/**
 * 挂在应用根部一次即可（`components/app-providers.tsx`）。
 * `aria-live` 容器**常驻挂载**：临时插入的 live region 不会被读屏播报。
 */
export function Toaster() {
  const [record, setRecord] = React.useState<ToastRecord | null>(current);
  const [state, setState] = React.useState<'entering' | 'shown'>('entering');

  React.useEffect(() => {
    const fn: Listener = (next) => {
      setState('entering');
      setRecord(next);
      if (!next) return;
      // 下一帧切到 shown，让 transition 从 entering 生效
      const raf = requestAnimationFrame(() => setState('shown'));
      return () => cancelAnimationFrame(raf);
    };
    listeners.add(fn);
    // 订阅时补一次当前值（可能在订阅前就有 toast 在显示）
    fn(current);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  const tone = record?.tone ?? 'info';
  const isAssertive = tone === 'error' || tone === 'warning';

  return (
    <div
      className="fx-toast-layer"
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      aria-atomic="true"
    >
      {record ? (
        <div
          className="fx-toast"
          data-state={state}
          data-tone={tone}
          onPointerEnter={pauseToast}
          onPointerLeave={resumeToast}
          onFocusCapture={pauseToast}
          onBlurCapture={resumeToast}
        >
          <ToastIcon tone={tone} />
          <span className="fx-toast__text">
            {record.description ? (
              <>
                <strong>{record.message}</strong>
                {' · '}
                {record.description}
              </>
            ) : (
              record.message
            )}
          </span>
          {record.action ? (
            <button
              type="button"
              className="fx-toast__action"
              onClick={() => {
                record.action?.onClick();
                dismiss();
              }}
            >
              {record.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}