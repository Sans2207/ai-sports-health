/**
 * 我的（总纲 §2.3 / T-ME）
 *
 * 设置式分组列表：封面卡（全站仅两处深色叙事卡之一）+ 三组入口 + 页脚免责一行。
 * 关键指标、宏量目标、宫格、只读可见性卡、设置清单 —— 已按总纲删除（内容在其它域）。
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
import { loadProviderConfig } from '@/lib/ai/runtime';
import { getDashboardData } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function MePage() {
  const { profile, weightSeries } = await getDashboardData();
  const provider = await loadProviderConfig('chat');

  const current = profile.weightKg ?? weightSeries.at(-1)?.value ?? 0;
  const start = weightSeries[0]?.value ?? current;
  const target = profile.targetWeightKg ?? current;
  const span = start - target;
  const progress = span > 0 ? Math.min(1, Math.max(0, (start - current) / span)) : 0;
  const goal = GOAL_TYPE_LABELS[profile.goalType as GoalType] ?? '维持';

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* 封面：整卡点进档案 */}
      <Link href="/body/profile" className="block">
        <NarrativeCard glow="rich">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-400 font-semibold tracking-title text-white">
                  {profile.name ?? '我'}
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
          value={provider ? '已配置' : '未配置'}
        />
        <SettingsLinkRow href="/me/household" icon={Users} label="家庭组与可见性" />
        <SettingsLinkRow href="/me/notifications" icon={Bell} label="通知" />
        <SettingsLinkRow href="/settings" icon={Settings2} label="设置" />
      </SettingsGroup>

      <p className="px-1 text-nano text-ink-3">{MEDICAL_DISCLAIMER}</p>
    </div>
  );
}