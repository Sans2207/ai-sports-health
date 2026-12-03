'use client';

/**
 * 「一键测试」卡（`/band` 页最顶部）—— 按一次把手机侧两条链路都跑一遍：
 * 环境检查 → 心率广播 → 私有协议（扫描/连接/认证/今日数据/历史同步）→ 自动生成诊断包。
 *
 * 为什么放在最顶上：真机第一次联调时，用户不需要理解下面每张卡各自要按哪个按钮，
 * 只需要"按一下，然后把报告发回来"。这张卡就是那个入口。
 *
 * 状态全部来自 `lib/band/one-click-test` 的 `oneClickStore`（编排、步骤推进、报告生成都在 lib）。
 * 本卡只做四件事：前置条件说清楚（authkey / 是否在 App 内）、步骤与日志如实渲染、
 * 结束后自动把报告铺出来、复制/保存两个出口都给到位。
 *
 * 硬规矩：
 * 1. **桌面浏览器不假装能用**：Capacitor BLE 不可用时三个按钮全部置灰并写明
 *    「需在 App 内，装 APK 后可用」，不是"点了没反应"。
 * 2. **不抢焦点、不自动滚动**：报告 textarea 只是渲染出来，长按/点击由用户决定；
 *    `onFocus` 的全选只在用户真的点进去以后发生。
 * 3. **不过度承诺**：结束文案是"本次采集完成"，不是"测试通过 = 产品可用"。
 * 4. 不显示 authkey 明文（报告文本由 lib 脱敏，这里不渲染任何 prefs 值）。
 *
 * 前置条件用的是既有 `xiaomi-protocol` 的 `xiaomiStore`：`capability` 判断桌面不可用，
 * `authKeySet` 判断私有协议那半能不能跑。挂载时顺手触发一次 `probeCapability()`，
 * 这样即使本卡先于下面的私有协议卡渲染，按钮状态也不会一直停在"检测中"。
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input } from '@ash/ui';
import {
  abortOneClick,
  AUTHKEY_HINT,
  copyOneClickReport,
  getOneClickSaveDir,
  ONE_CLICK_MODE_LABELS,
  ONE_CLICK_SAVE_DIR_DEFAULT,
  ONE_CLICK_TIMEOUTS,
  oneClickStore,
  runOneClick,
  saveOneClickReportToPhone,
  setOneClickSaveDir,
} from '@/lib/band/one-click-test';
import { probeCapability, xiaomiStore } from '@/lib/band/xiaomi-protocol';

type OneClickSnapshot = ReturnType<typeof oneClickStore.get>;
type XiaomiSnapshot = ReturnType<typeof xiaomiStore.get>;
type Step = OneClickSnapshot['steps'][number];
/** lib 落盘结果的结构（task-12：`report.saved` 的形状） */
interface SaveStatusLike {
  ok: boolean;
  path?: string;
  dir?: string;
  error?: string;
}

/** 状态用彩色圆点/符号表达（与同页其他卡一致） */
const DOT = {
  idle: 'var(--c-line)',
  ok: 'var(--c-intake)',
  active: 'var(--c-danger)',
  warn: 'var(--c-kcal)',
} as const;

function Dot({ color, pulse = false }: { color: string; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-pill ${pulse ? 'hr-beat' : ''}`}
      style={{ background: color }}
    />
  );
}

const MODE_LABEL = ONE_CLICK_MODE_LABELS;

function timeLabel(ts: number | null | undefined): string {
  return ts == null ? '—' : new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 每步耗时：毫秒级，小于 1 秒给 0.x 秒，别显示成 0ms 那种没信息量的东西 */
function durationLabel(startedAt?: number | null, endedAt?: number | null): string | null {
  if (startedAt == null || endedAt == null) return null;
  const ms = Math.max(0, endedAt - startedAt);
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} 秒`;
}

function totalDurationLabel(startedAt?: number | null, endedAt?: number | null): string | null {
  if (startedAt == null || endedAt == null) return null;
  return `${Math.max(0, (endedAt - startedAt) / 1_000).toFixed(1)} 秒`;
}

/** 步骤状态：灰圈待执行 / 黄点进行中 / 绿勾成功 / 红叉失败 / 灰划 skip */
function StepMark({ status }: { status: Step['status'] }) {
  if (status === 'running') return <Dot color={DOT.warn} pulse />;
  if (status === 'ok') {
    return (
      <span aria-hidden className="text-100 font-semibold text-intake">
        ✓
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span aria-hidden className="text-100 font-semibold text-danger">
        ✕
      </span>
    );
  }
  if (status === 'skip') {
    return (
      <span aria-hidden className="text-100 font-semibold text-ink-3">
        –
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="inline-block h-2 w-2 shrink-0 rounded-pill"
      style={{ background: 'transparent', boxShadow: `inset 0 0 0 1.5px ${DOT.idle}` }}
    />
  );
}

function stepRowClass(status: Step['status'], current: boolean): string {
  if (status === 'running') return 'rounded-md px-2 py-1';
  if (current) return 'rounded-md bg-canvas px-2 py-1';
  return 'px-2 py-1';
}

function stepLabelClass(status: Step['status']): string {
  if (status === 'fail') return 'text-danger';
  if (status === 'skip') return 'text-ink-3 line-through';
  if (status === 'ok') return 'text-ink';
  if (status === 'running') return 'font-medium text-ink';
  return 'text-ink-2';
}

/** `currentStep` 的类型在契约里没写死（可能是步骤 id、0-based 或 1-based 索引），三种都认 */
function isCurrentStep(currentStep: unknown, step: Step, index: number): boolean {
  if (currentStep == null) return false;
  return currentStep === step.id || currentStep === index || currentStep === index + 1;
}

/** 报告文件名：`一键测试报告-<YYYYMMDD-HHmm>.txt`（内容就是 report.text） */
function reportFileName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `一键测试报告-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`;
}

export function OneClickTestCard() {
  const snapshot = useSyncExternalStore(oneClickStore.subscribe, oneClickStore.get, oneClickStore.get);
  const xiaomi = useSyncExternalStore(xiaomiStore.subscribe, xiaomiStore.get, xiaomiStore.get);
  /** 「保存为 .txt」的结果：成功/失败都要有反馈，失败时提示改用手动复制 */
  const [saveState, setSaveState] = useState<'saved' | 'failed' | null>(null);
  /** 手动「复制诊断包」的即时反馈（不依赖 store 是否回写 report） */
  const [copyOverride, setCopyOverride] = useState<{ copied: boolean; error?: string } | null>(null);
  /** 「保存设置」折叠区（默认收起） */
  const [showSaveSettings, setShowSaveSettings] = useState(false);
  /** 保存目录输入草稿；null = 输入框跟随生效值 */
  const [saveDirDraft, setSaveDirDraft] = useState<string | null>(null);
  /** 挂载后从本机偏好读到的生效目录（不能放初始 state：SSR 首帧不一致） */
  const [saveDirEcho, setSaveDirEcho] = useState<string | null>(null);
  /** 「保存到手机 / 重试保存」的本轮即时反馈（同时也依赖 store 的 report.saved） */
  const [phoneSaving, setPhoneSaving] = useState(false);
  const [phoneSaveOverride, setPhoneSaveOverride] = useState<SaveStatusLike | null>(null);

  // 挂载后探测一次 BLE 能力（幂等）：本卡在页面最上面，可能先于私有协议卡完成渲染
  useEffect(() => {
    void probeCapability();
    // 保存目录只在挂载后读：localStorage 读取放到初始 state 会造成首帧不一致
    try {
      setSaveDirEcho(getOneClickSaveDir());
    } catch {
      /* 读不到就用默认值 */
    }
  }, []);

  const run = useCallback((mode: 'all' | 'hr' | 'private') => {
    setSaveState(null);
    setCopyOverride(null);
    setPhoneSaveOverride(null);
    // 执行错误由 lib 落到 snapshot.error/log；这里只防止未处理的 rejection
    void runOneClick(mode).catch(() => undefined);
  }, []);

  const copyReport = useCallback(() => {
    setCopyOverride(null);
    void copyOneClickReport()
      .then((result) => setCopyOverride({ copied: result.copied, ...(result.error ? { error: result.error } : {}) }))
      .catch(() => setCopyOverride({ copied: false, error: '复制失败' }));
  }, []);

  /** 失焦保存保存目录：写进本机偏好后回显归一化后的生效值 */
  const applySaveDir = useCallback(() => {
    const next = (saveDirDraft ?? '').trim();
    setSaveDirDraft(null);
    if (!next) {
      // 清空 = 恢复默认目录（lib 负责归一化并回写快照），输入框跟随生效值即可
      try {
        setSaveDirEcho(getOneClickSaveDir());
      } catch {
        /* 忽略 */
      }
      return;
    }
    // lib 的 setOneClickSaveDir 返回归一化后的生效值，同时会更新快照的 saveDir
    const normalized = setOneClickSaveDir(next);
    setSaveDirEcho(normalized);
  }, [saveDirDraft]);

  /** 手动保存到手机（报告存在时可用）：结果即时反馈，同时 lib 会更新 store.report.saved */
  const saveToPhone = useCallback(() => {
    if (phoneSaving) return;
    setPhoneSaving(true);
    setPhoneSaveOverride(null);
    void saveOneClickReportToPhone()
      .then((result) => {
        if (!result) {
          setPhoneSaveOverride({
            ok: false,
            error: '桌面不写手机文件',
          });
          return;
        }
        setPhoneSaveOverride({ ok: result.ok, ...(result.path ? { path: result.path } : {}), ...(result.dir ? { dir: result.dir } : {}), ...(result.error ? { error: result.error } : {}) });
      })
      .catch((err: unknown) => {
        setPhoneSaveOverride({ ok: false, error: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => setPhoneSaving(false));
  }, [phoneSaving]);

  const saveReport = useCallback(() => {
    const text = snapshot.report?.text;
    if (!text) {
      setSaveState('failed');
      return;
    }
    try {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = reportFileName();
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setSaveState('saved');
    } catch {
      // WebView / 隐私模式拦 Blob 时也得有出口：提示改用手动复制
      setSaveState('failed');
    }
  }, [snapshot.report?.text]);

  const running = snapshot.running === true;
  const steps: Step[] = snapshot.steps ?? [];
  const total = steps.length;
  const doneCount = steps.filter((s) => s.status === 'ok' || s.status === 'fail' || s.status === 'skip').length;
  // 「第 N/M 步」以 lib 的 steps 为准：优先用 currentStep 的 id 在清单里的下标，取不到再退回已完成数
  const currentIndex = steps.findIndex((step, index) => isCurrentStep(snapshot.currentStep, step, index));
  const currentNumber = currentIndex >= 0 ? currentIndex + 1 : Math.max(doneCount, 1);
  const summary = snapshot.summary;
  const report = snapshot.report;
  const failedStep = steps.find((s) => s.status === 'fail') ?? null;
  // 手动复制后的即时状态优先；否则用 lib 自动复制时的 report 字段
  const reportCopied = copyOverride ? copyOverride.copied : report?.copied === true;
  const reportCopyError = copyOverride ? copyOverride.error : report?.error;
  // 保存到手机的生效目录：挂载后从本机偏好读到 > store 的 saveDir > 默认
  const effectiveSaveDir = saveDirEcho || snapshot.saveDir || ONE_CLICK_SAVE_DIR_DEFAULT;
  const saveDirInputValue = saveDirDraft ?? effectiveSaveDir;
  // 手动保存结果优先，其次 lib 自动保存的 report.saved（null = 还没保存/非 App）
  const reportSaved: SaveStatusLike | null = phoneSaveOverride ?? report?.saved ?? null;
  const savedDirForHint = reportSaved?.dir ?? effectiveSaveDir;
  const savedPath = reportSaved?.path ?? `${effectiveSaveDir}/report.txt`;

  // 能力/前置条件（来自既有 xiaomi-protocol store，不重复造探测逻辑）
  const capability = xiaomi.capability;
  const available = capability === 'available';
  const unavailable = capability === 'unavailable';
  const authKeySet = xiaomi.authKeySet === true;

  const canRunPrivate = available && authKeySet && !running;
  const canRunHr = available && !running;
  const privateDisabledReason = !available ? '需在 App 内' : !authKeySet ? AUTHKEY_HINT : undefined;

  return (
    <Card className="p-4">
      <CardHeader
        title="一键测试"
        action={
          running ? (
            <Badge tone="kcal">{MODE_LABEL[snapshot.mode] ?? '测试'}中…</Badge>
          ) : report ? (
            <Badge tone={summary && summary.fail === 0 ? 'intake' : summary ? 'kcal' : 'neutral'}>
              本次采集完成
            </Badge>
          ) : null
        }
      />

      {/* 顶部状态行：能力 / 当前进度 */}
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={available ? 'intake' : unavailable ? 'danger' : 'neutral'}>
          {available ? 'BLE 可用' : unavailable ? '需在 App 内' : '检测中'}
        </Badge>
        {running ? (
          <span className="tnum text-100 font-medium text-ink-2">
            {total > 0 ? `第 ${currentNumber}/${total} 步` : `第 ${currentNumber} 步`}
          </span>
        ) : summary ? (
          <span className="tnum text-75 text-ink-3">
            开始 {timeLabel(snapshot.startedAt)} · 结束 {timeLabel(snapshot.endedAt)}
          </span>
        ) : available ? (
          <span className="text-75 text-ink-3">未开始</span>
        ) : null}
        {snapshot.error ? <span className="text-75 text-danger">{snapshot.error}</span> : null}
      </div>

      {!available && !unavailable ? <p className="mt-2 text-75 text-ink-3">检测中</p> : null}

      {/* 前置条件：没填 authkey 不阻塞心率广播，只挡住私有协议相关的按钮 */}
      {available && !authKeySet ? (
        <p className="mt-2 rounded-md bg-canvas px-3 py-2 text-75 text-kcal">未填 authkey</p>
      ) : null}

      {/* 按钮区：running 时主按钮变「中止测试」 */}
      <div className="mt-3 flex flex-wrap gap-2">
        {running ? (
          <Button variant="danger" size="sm" onClick={() => void abortOneClick()}>
            中止测试
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            onClick={() => run('all')}
            disabled={!canRunPrivate}
            title={privateDisabledReason}
          >
            {summary ? '重新测试' : '一键全测'}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => run('hr')}
          disabled={!canRunHr}
          title={!available ? '需在 App 内，装 APK 后可用' : undefined}
        >
          只测心率广播
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => run('private')}
          disabled={!canRunPrivate}
          title={privateDisabledReason}
        >
          只测私有协议
        </Button>
      </div>

      {/* 保存设置：默认收起 */}
      <div className="mt-2">
        {/*
          `min-h-tap px-1 -mx-1` 不是排版微调：这是**纯文字按钮**，
          没有背景和边框，视觉高度只有 21px，低于 24×24 最小触控目标
          （2026-10-31 全站扫描扫出来的 3 处之一，都在本页）。
          `-mx-1` 抵消 `px-1`，所以**文字位置一个像素都没动**，
          只是把可点击区域向外扩到 44px 高。
        */}
        <button
          type="button"
          onClick={() => setShowSaveSettings((v) => !v)}
          className="-mx-1 inline-flex min-h-tap items-center px-1 text-100 font-medium text-accent"
        >
          {showSaveSettings ? '收起保存设置' : '保存设置'}
        </button>
        {showSaveSettings ? (
          <div className="mt-2 rounded-md bg-canvas px-3 py-2">
            <Field label="保存目录">
              <Input
                value={saveDirInputValue}
                onChange={(e) => setSaveDirDraft(e.target.value)}
                onBlur={applySaveDir}
                disabled={!available}
                placeholder={ONE_CLICK_SAVE_DIR_DEFAULT}
                autoComplete="off"
              />
            </Field>
            <p className="mt-1 text-75 text-ink-3">
              手机存储/<span className="select-text break-all">{effectiveSaveDir}</span>
            </p>
          </div>
        ) : null}
      </div>

      {/* 步骤清单：每步状态 + 耗时 + detail，当前步高亮 */}
      {steps.length > 0 ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-100 font-semibold text-ink-2">测试步骤</p>
          </div>
          <ul className="mt-1.5 flex flex-col gap-0.5">
            {steps.map((step, index) => {
              const current = isCurrentStep(snapshot.currentStep, step, index);
              const duration = durationLabel(step.startedAt, step.endedAt);
              return (
                <li
                  key={step.id ?? index}
                  className={`flex items-start gap-1.5 text-75 ${stepRowClass(step.status, current)}`}
                  style={
                    step.status === 'running'
                      ? { background: 'color-mix(in srgb, var(--c-kcal) 12%, transparent)' }
                      : undefined
                  }
                >
                  <span className="mt-1 flex w-3 justify-center">
                    <StepMark status={step.status} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={stepLabelClass(step.status)}>{step.label}</span>
                    {current && step.status === 'running' ? (
                      <span className="ml-1.5 text-75 text-kcal">进行中…</span>
                    ) : null}
                    {step.status === 'skip' ? <span className="ml-1.5 text-75 text-ink-3">跳过</span> : null}
                    {duration ? <span className="tnum ml-1.5 text-75 text-ink-3">{duration}</span> : null}
                    {step.detail ? (
                      <span className="mt-0.5 block text-75 text-ink-3">{step.detail}</span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {/* 结束后摘要：通过/失败/跳过 + 总耗时；失败步骤一句话人话 */}
      {!running && summary ? (
        <div className="mt-3 rounded-md bg-canvas px-3 py-2">
          <p className="tnum text-100 font-semibold text-ink">
            本次采集完成：通过 {summary.ok} / 失败 {summary.fail} / 跳过 {summary.skip}
            {totalDurationLabel(snapshot.startedAt, snapshot.endedAt)
              ? ` · 总耗时 ${totalDurationLabel(snapshot.startedAt, snapshot.endedAt)}`
              : ''}
          </p>
          {failedStep ? (
            <p className="mt-1 text-75 text-danger">
              失败步骤：{failedStep.label}
              {failedStep.detail ? ` — ${failedStep.detail}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 日志：固定高度滚动 */}
      {snapshot.log.length > 0 ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-100 font-semibold text-ink-2">测试日志</p>
          </div>
          <ul className="mt-1.5 flex max-h-40 flex-col-reverse gap-1 overflow-y-auto">
            {[...snapshot.log].reverse().map((line, i) => (
              <li key={i} className="text-75 text-ink-2">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 报告区：结束/中止后只要有报告就自动展开，textarea 可长按全选；不自动滚动、不抢焦点 */}
      {report ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-100 font-semibold text-ink-2">诊断报告</p>
            <span className="flex flex-wrap items-center gap-2">
              {reportCopied ? <Dot color={DOT.ok} /> : report.method === 'none' ? <Dot color={DOT.active} /> : null}
              <Button variant="outline" size="sm" onClick={copyReport}>
                复制诊断包
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={saveToPhone}
                disabled={!available || phoneSaving}
                title={!available ? '需在 App 内' : undefined}
              >
                {phoneSaving ? '保存中…' : '保存到手机'}
              </Button>
              <Button variant="outline" size="sm" onClick={saveReport}>
                保存为 .txt
              </Button>
            </span>
          </div>

          {reportCopied ? (
            <p className="mt-1 text-75 text-intake">诊断包已复制</p>
          ) : (
            <p className="mt-1 text-75 text-danger">
              自动复制被拦
              {reportCopyError ? `（${reportCopyError}）` : ''}
            </p>
          )}

          {/* 保存状态行：成功显示路径；失败给重试；null 按 App 内/桌面分开说 */}
          <div className="mt-2">
            {reportSaved?.ok ? (
              <p className="text-75 text-intake">
                已保存到手机：<span className="select-text break-all">手机存储/{savedPath}</span>
              </p>
            ) : reportSaved ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-75 text-danger">自动保存失败：{reportSaved.error ?? '原因未知'}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={saveToPhone}
                  disabled={!available || phoneSaving}
                  title={!available ? '需在 App 内' : undefined}
                >
                  {phoneSaving ? '保存中…' : '重试保存'}
                </Button>
              </div>
            ) : available ? (
              <p className="text-75 text-ink-3">
                未保存 · 手机存储/<span className="select-text break-all">{effectiveSaveDir}</span>
              </p>
            ) : null}
          </div>

          <textarea
            readOnly
            rows={8}
            value={report.text}
            aria-label="一键测试诊断报告"
            onFocus={(e) => e.currentTarget.select()}
            className="tnum mt-1 max-h-64 w-full resize-y overflow-auto rounded-md bg-canvas px-2 py-1.5 text-75 leading-relaxed text-ink-2"
          />
          <p className="mt-1 text-75 text-ink-3">
            报告 {report.text.length} 字
            {saveState === 'saved' ? ' · 已下载 .txt' : null}
            {saveState === 'failed' ? ' · 保存失败' : null}
          </p>
        </div>
      ) : null}
    </Card>
  );
}
