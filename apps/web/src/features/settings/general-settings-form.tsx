'use client';

/**
 * 通用设置的分组组件（总纲 §6 模板 D：每组一张 Card，组内行式控件）
 *
 * 对外三个分组，由 `app/(app)/settings/page.tsx` 按信息架构顺序拼装：
 *   1. SettingsAppearanceGroup —— 外观（主题三态 / 增强效果）+ 单位（3 个下拉）
 *   2. SettingsNotificationsGroup —— 通知（Web Push）+ 离线与同步
 *   3. SettingsAboutGroup —— 版本与服务端健康
 *
 * 全部偏好存本机（localStorage），服务端不感知；推送订阅走 /api/push/*。
 */

import * as React from 'react';
import { useTheme } from 'next-themes';
import { RefreshCw } from 'lucide-react';
import type { EnergyUnit, LengthUnit, WeightUnit } from '@ash/core/units/index';
import {
  Badge,
  cn,
  toast,
} from '@ash/ui';
import type { GraphicsCapability } from '@ash/three';
import { BeadSegmented } from '@/features/controls/bead-segmented';
import { useOfflineQueue, useOnlineStatus } from '@/lib/offline/network';
import { retryParked } from '@/lib/offline/queue';
import {
  getExistingSubscription,
  getPushCapability,
  registerForPush,
  unregisterPush,
  type PushCapability,
} from '@/lib/push/register';
import { SELECT_CLASS, SettingsActionRow, SettingsControlRow, SettingsGroup, SettingsStaticRow } from './setting-list';

/* ============================ 偏好存储 ============================ */

const UNITS_KEY = 'ash.units';

interface UnitPrefs {
  weight: WeightUnit;
  length: LengthUnit;
  energy: EnergyUnit;
}

const DEFAULT_UNITS: UnitPrefs = { weight: 'kg', length: 'cm', energy: 'kcal' };

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式下写入失败不影响使用 */
  }
}

/* ============================ 小组件 ============================ */

/** 分段选择：胶囊组，触控 ≥44px（§11.4）
 *
 * 2026-10-30 · 批次 C：改成带珠的轨道（E51/E59）——原来选中态是"换底色 + 换字重"，
 * 属于"换色"；珠滑过去才是底栏那套语言。
 * 语义保持 `radiogroup` / `role=radio` / `aria-checked`（设置项是互斥选项，
 * 不是开关也不是 tab），所以走 BeadSegmented 的 radiogroup 分支。
 * 禁用从原生 `disabled` 换成 `aria-disabled`（仍可聚焦，读屏能念出"已禁用"），
 * 视觉上 α.55 + not-allowed 由 controls.css 的 `.fx-bead-slot[aria-disabled]` 提供。
 */
function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <BeadSegmented
      ariaLabel={label}
      role="radiogroup"
      width="fit"
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={options.map((option) => ({ value: option.value, label: option.label }))}
    />
  );
}

const THEME_OPTIONS = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随' },
] as const;

const UNIT_OPTIONS = {
  weight: [
    { value: 'kg', label: 'kg' },
    { value: 'lb', label: 'lb' },
  ],
  length: [
    { value: 'cm', label: 'cm' },
    { value: 'in', label: 'in' },
  ],
  energy: [
    { value: 'kcal', label: 'kcal' },
    { value: 'kj', label: 'kJ' },
  ],
} as const;

/* ============================ 1. 外观 + 单位 ============================ */

export function SettingsAppearanceGroup() {
  /* 增强效果（3D 总闸）：探测逻辑动态 import，不进主 chunk */
  const [enable3d, setEnable3d] = React.useState(false);
  const [gfx, setGfx] = React.useState<GraphicsCapability | null>(null);

  React.useEffect(() => {
    void import('@ash/three').then((mod) => {
      setEnable3d(mod.is3dEnabled());
      setGfx(mod.detectCapability());
    });
  }, []);

  function apply3d(next: boolean) {
    setEnable3d(next);
    void import('@ash/three').then((mod) => mod.set3dEnabled(next));
  }

  /* 主题 */
  const [mounted, setMounted] = React.useState(false);
  const { theme, setTheme } = useTheme();
  React.useEffect(() => setMounted(true), []);

  const themeValue: 'light' | 'dark' | 'system' =
    mounted && (theme === 'light' || theme === 'dark' || theme === 'system') ? theme : 'system';

  /* 单位 */
  const [units, setUnits] = React.useState<UnitPrefs>(DEFAULT_UNITS);
  React.useEffect(() => setUnits(readJson(UNITS_KEY, DEFAULT_UNITS)), []);

  function updateUnits(patch: Partial<UnitPrefs>) {
    setUnits((prev) => {
      const next = { ...prev, ...patch };
      writeJson(UNITS_KEY, next);
      return next;
    });
  }

  return (
    <>
      <SettingsGroup title="外观">
        <SettingsControlRow label="主题">
          <Segmented value={themeValue} options={THEME_OPTIONS} onChange={setTheme} label="主题" />
        </SettingsControlRow>
        <SettingsControlRow label="增强效果">
          {gfx == null ? (
            <Badge tone="neutral">检测中</Badge>
          ) : gfx.canRender3D ? (
            <Segmented
              value={enable3d ? 'on' : 'off'}
              onChange={(next) => apply3d(next === 'on')}
              label="增强效果"
              options={[
                { value: 'on', label: '开' },
                { value: 'off', label: '关' },
              ]}
            />
          ) : (
            <Badge tone="neutral">二维</Badge>
          )}
        </SettingsControlRow>
      </SettingsGroup>

      <SettingsGroup title="单位">
        <SettingsControlRow label="体重">
          <select
            aria-label="体重单位"
            value={units.weight}
            onChange={(event) => updateUnits({ weight: event.target.value as WeightUnit })}
            className={SELECT_CLASS}
          >
            {UNIT_OPTIONS.weight.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </SettingsControlRow>
        <SettingsControlRow label="长度">
          <select
            aria-label="长度单位"
            value={units.length}
            onChange={(event) => updateUnits({ length: event.target.value as LengthUnit })}
            className={SELECT_CLASS}
          >
            {UNIT_OPTIONS.length.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </SettingsControlRow>
        <SettingsControlRow label="能量">
          <select
            aria-label="能量单位"
            value={units.energy}
            onChange={(event) => updateUnits({ energy: event.target.value as EnergyUnit })}
            className={SELECT_CLASS}
          >
            {UNIT_OPTIONS.energy.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </SettingsControlRow>
      </SettingsGroup>
    </>
  );
}

/* ============================ 2. 通知 + 离线 ============================ */

export function SettingsNotificationsGroup() {
  const [capability, setCapability] = React.useState<PushCapability | null>(null);
  const [subscribed, setSubscribed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    void (async () => {
      const [cap, subscription] = await Promise.all([getPushCapability(), getExistingSubscription()]);
      setCapability(cap);
      setSubscribed(Boolean(subscription));
    })();
  }, []);

  async function togglePush(enable: boolean) {
    setBusy(true);
    const result = enable ? await registerForPush() : await unregisterPush();
    setBusy(false);
    if (result.ok) setSubscribed(enable);
    if (result.ok) toast.success(result.message);
    else toast.error(result.message);
    setCapability(await getPushCapability());
  }

  const blocked = capability
    ? !capability.supported
      ? '当前环境不支持推送'
      : !capability.configured
        ? '服务端未配置推送密钥'
        : capability.permission === 'denied'
          ? '通知权限被拒绝'
          : null
    : null;

  /* 离线与同步 */
  const online = useOnlineStatus();
  const { count, syncing, flushNow } = useOfflineQueue();
  const [resetting, setResetting] = React.useState(false);

  async function syncNow() {
    const result = await flushNow();
    if (result.offline) {
      toast.error('当前离线');
      return;
    }
    toast.success(`成功 ${result.succeeded} 条 · 待重试 ${result.failed} 条`);
  }

  async function resetParked() {
    setResetting(true);
    const reset = await retryParked();
    setResetting(false);
    if (reset > 0) toast.success(`已重新加入 ${reset} 条`);
    else toast.info('没有暂存记录');
  }

  return (
    <>
      <SettingsGroup title="通知">
        {capability == null ? (
          <SettingsStaticRow label="推送" value="检测中" />
        ) : blocked ? (
          <SettingsStaticRow label="推送" value={blocked} />
        ) : (
          <SettingsControlRow label="推送">
            <Segmented
              value={subscribed ? 'on' : 'off'}
              onChange={(next) => void togglePush(next === 'on')}
              label="推送"
              disabled={busy}
              options={[
                { value: 'on', label: '开' },
                { value: 'off', label: '关' },
              ]}
            />
          </SettingsControlRow>
        )}
      </SettingsGroup>

      <SettingsGroup title="离线与同步">
        <SettingsControlRow label="待同步">
          {count === 0 ? (
            <Badge tone="intake">{online ? '已同步' : '离线'}</Badge>
          ) : (
            <span className="text-100 tnum text-ink-3">{count} 条</span>
          )}
        </SettingsControlRow>
        <SettingsActionRow
          label="立即同步"
          value={syncing ? '同步中' : undefined}
          disabled={syncing || count === 0}
          onClick={() => void syncNow()}
          action={<RefreshCw className={cn('h-4 w-4 text-ink-3', syncing && 'animate-spin')} strokeWidth={1.5} aria-hidden />}
        />
        <SettingsActionRow
          label="重置暂存项"
          value={resetting ? '处理中' : undefined}
          disabled={resetting}
          onClick={() => void resetParked()}
          action={<span className="text-100 text-ink-3">重试</span>}
        />
      </SettingsGroup>
    </>
  );
}

/* ============================ 3. 关于 ============================ */

interface HealthPayload {
  status: string;
  version: string;
  checks: Record<string, { ok: boolean }>;
}

export function SettingsAboutGroup() {
  const [health, setHealth] = React.useState<HealthPayload | null>(null);
  const appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0';

  React.useEffect(() => {
    void (async () => {
      try {
        const response = await fetch('/api/health', { cache: 'no-store' });
        setHealth((await response.json()) as HealthPayload);
      } catch {
        setHealth(null);
      }
    })();
  }, []);

  const serverValue = health
    ? `${health.version}${health.checks.database?.ok === false ? ' · 数据库不可用' : ''}`
    : '未连接';

  return (
    <SettingsGroup title="关于">
      <SettingsStaticRow label="客户端版本" value={appVersion} />
      <SettingsStaticRow label="服务端" value={serverValue} />
    </SettingsGroup>
  );
}