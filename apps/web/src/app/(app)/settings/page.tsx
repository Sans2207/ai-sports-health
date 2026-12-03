/**
 * 设置（总纲 §2.3 / T-ME）
 *
 * 分组顺序：外观 → 单位 → 账号 → 通知 → 离线与同步 → 数据 → 关于 → 控制台（页脚次要行）。
 * 交互部分在 @/features/settings；账号与导出要服务端身份，留在本文件。
 */

import Link from 'next/link';
import { ChevronRight, FileJson, FileSpreadsheet, LogIn, UserRound } from 'lucide-react';
import { MEDICAL_DISCLAIMER } from '@ash/core/domain/index';
import { OfflineBanner } from '@/components/offline-banner';
import { OfflineRegister } from '@/components/offline-register';
import {
  SettingsAboutGroup,
  SettingsAppearanceGroup,
  SettingsNotificationsGroup,
} from '@/features/settings/general-settings-form';
import {
  SettingsDownloadRow,
  SettingsGroup,
  SettingsLinkRow,
  SettingsStaticRow,
} from '@/features/settings/setting-list';
import { describeAuthMode } from '@/lib/auth/mode';
import { getCurrentUser } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const authMode = describeAuthMode();
  const sessionUser = await getCurrentUser();

  return (
    <>
      {/* 离线顶部条：在线时返回 null，不占位 */}
      <OfflineBanner />
      {/* SW 注册器：不渲染任何内容 */}
      <OfflineRegister />

      <div className="space-y-3 lg:space-y-4">
        <SettingsAppearanceGroup />

        <SettingsGroup title="账号">
          <SettingsStaticRow
            icon={UserRound}
            label={sessionUser ? sessionUser.name : '未登录'}
            value={sessionUser ? sessionUser.email : authMode.label}
          />
          <SettingsLinkRow href="/login" icon={LogIn} label={sessionUser ? '切换账号' : '登录'} />
          <SettingsLinkRow href="/register" icon={UserRound} label="注册" />
        </SettingsGroup>

        <SettingsNotificationsGroup />

        <SettingsGroup title="数据">
          <SettingsDownloadRow
            href="/api/export?format=json"
            icon={FileJson}
            label="导出全部数据"
            value="JSON"
          />
          <SettingsDownloadRow
            href="/api/export?format=csv"
            icon={FileSpreadsheet}
            label="导出常用表"
            value="CSV"
          />
        </SettingsGroup>

        <SettingsAboutGroup />

        <p className="px-1 text-nano text-ink-3">{MEDICAL_DISCLAIMER}</p>

        <Link
          href="/console"
          className="flex min-h-tap items-center justify-center gap-1 px-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
        >
          控制台
          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        </Link>
      </div>
    </>
  );
}