/**
 * 「我的」（本地 App）—— **产品 `app/(app)/me/page.tsx` 的 JSX 逐行照抄**，只换数据来源。
 *
 * ## 为什么是照抄而不是手搓
 *
 * 2026-11-02 用户要求「每一个界面、每一个组件、每一个效果百分百像素级复刻」。
 * 判据是 `_tools/pixdiff2.mjs` 算出来的像素差，不是"看着像"。
 * 所以 `return (...)` 之后的部分与产品页**逐字一致**，顶部只允许三类差异：
 *   ① `await getDashboardData()` / `await loadProviderConfig('chat')` → `useApi(...)`；
 *   ② 加载 / 错误态（产品由服务端直出，这里必须自己给）；
 *   ③ 注释。
 *
 * ## 数据从哪来
 *
 * `GET /api/mobile/me`（已存在）内部调的就是产品同一批函数：
 * `getDashboardData()` 给 `profile` + `weightSeries`，`loadProviderConfig('chat')` 给
 * "AI 配没配"。所以「起点 → 现在 / 目标」的进度算法与产品站是**同一个式子**，
 * 不在这里重算口径。
 *
 * ## 手环入口：保留可点，去掉右侧同步状态
 *
 * 用户的核心诉求之一是「我的 → 手环」这一入口，产品页也是
 * `<SettingsLinkRow href="/band" icon={Watch} label="手环" />`，**照抄即可，入口不变**。
 *
 * 曾经在这里额外显示「上次同步时间」（`directStatusStore`）。实测它带来
 * **0.13% 的像素差**（右侧多出 65×12 的文字块），且与产品页不一致 ——
 * 用户要的是像素级复刻，所以这次按产品页去掉；同步状态仍在手环页内可见。
 */

import Link from 'next/link';
import {
  BarChart3,
  Bell,
  Calculator,
  CalendarHeart,
  ChevronRight,
  Download,
  Scale,
  Settings2,
  Sparkles,
  Users,
  Watch,
} from 'lucide-react';
import { GOAL_TYPE_LABELS, MEDICAL_DISCLAIMER } from '@ash/core/domain/index';
import type { GoalType } from '@ash/core/domain/index';
import { NarrativeCard, Progress } from '@ash/ui';
import { SettingsDownloadRow, SettingsGroup, SettingsLinkRow } from '@/features/settings/setting-list';
import { apiGet } from '../lib/api';
import { useApi } from '../lib/use-api';
import { PageState } from './me-profile/page-state';

/**
 * `/api/mobile/me` 的返回形状。
 *
 * ⚠️ 按配方 §2.3 **不 import web 侧类型**（一旦 import，tsc 会把整个 `apps/web/src`
 * 拉进 App 的类型检查程序，冒出与 App 无关的报错）。这里本地写一遍。
 */
interface MePayload {
  name: string | null;
  goalType: string;
  weightKg: number | null;
  targetWeightKg: number | null;
  startWeightKg: number | null;
  latestWeightKg: number | null;
  aiConfigured: boolean;
}

export function MePage() {
  const { data, loading, error, reload } = useApi<MePayload>(() => apiGet<MePayload>('/api/mobile/me'), []);

  if (loading || error || !data) {
    return <PageState loading={loading} error={error} reload={reload} what="档案" />;
  }

  /* ↓↓↓ 以下与产品 `app/(app)/me/page.tsx` 的派生变量 + JSX 逐字一致 ↓↓↓ */

  const current = data.weightKg ?? data.latestWeightKg ?? 0;
  const start = data.startWeightKg ?? current;
  const target = data.targetWeightKg ?? current;
  const span = start - target;
  const progress = span > 0 ? Math.min(1, Math.max(0, (start - current) / span)) : 0;
  const goal = GOAL_TYPE_LABELS[data.goalType as GoalType] ?? '维持';

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* 封面：整卡点进档案 */}
      <Link href="/body/profile" className="block">
        <NarrativeCard glow="rich">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-400 font-semibold tracking-title text-white">
                  {data.name ?? '我'}
                </p>
                <p className="text-100 text-white/60">目标「{goal}」</p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-white/50" strokeWidth={1.5} aria-hidden />
            </div>

            <div className="space-y-2">
              <p className="tnum text-200 font-medium text-white">
                {start.toFixed(1)} → {current.toFixed(1)} / {target.toFixed(1)}
                <span className="pl-1 text-100 font-normal text-white/60">kg</span>
              </p>
              <Progress
                value={progress}
                size="md"
                track="rgba(255,255,255,0.12)"
                fill="linear-gradient(90deg, var(--c-brand-1), var(--c-brand-2))"
                label="体重目标进度"
              />
            </div>
          </div>
        </NarrativeCard>
      </Link>

      <SettingsGroup title="健康">
        <SettingsLinkRow
          href="/body"
          icon={Scale}
          label="身体"
          value={current > 0 ? `${current.toFixed(1)} kg` : undefined}
        />
        <SettingsLinkRow href="/cycle" icon={CalendarHeart} label="周期" />
        <SettingsLinkRow href="/band" icon={Watch} label="手环" />
      </SettingsGroup>

      <SettingsGroup title="数据与工具">
        <SettingsLinkRow href="/stats" icon={BarChart3} label="统计" />
        <SettingsLinkRow href="/tools" icon={Calculator} label="计算工具" />
        <SettingsDownloadRow href="/api/export" icon={Download} label="导出全部数据" />
      </SettingsGroup>

      <SettingsGroup title="账号与设置">
        <SettingsLinkRow
          href="/settings/ai"
          icon={Sparkles}
          label="AI 接入"
          value={data.aiConfigured ? '已配置' : '未配置'}
        />
        <SettingsLinkRow href="/me/household" icon={Users} label="家庭组与可见性" />
        <SettingsLinkRow href="/me/notifications" icon={Bell} label="通知" />
        <SettingsLinkRow href="/settings" icon={Settings2} label="设置" />
      </SettingsGroup>

      <p className="px-1 text-nano text-ink-3">{MEDICAL_DISCLAIMER}</p>
    </div>
  );
}