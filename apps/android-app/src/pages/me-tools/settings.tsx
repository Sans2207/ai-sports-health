/**
 * 设置（`/settings`）—— **产品 `app/(app)/settings/page.tsx` 的逐行照抄**。
 *
 * ## 与产品页的差异只有三处，且都不是界面结构
 *
 * 1. **取数**：产品的 `describeAuthMode()`（服务端环境变量）与
 *    `getCurrentUser()`（会话 Cookie）在浏览器里读不到，
 *    所以改调 `GET /api/mobile/me-tools` —— 那个接口跑的就是这两个函数。
 *
 * 2. **不渲染 `OfflineRegister`**：它是 Service Worker 注册器，APK 里界面本来就
 *    打包在本地、没有 SW；在 Capacitor 的 `https://localhost` 下注册只会失败并刷红字。
 *    它渲染的是 `null`，所以对像素零影响。
 *    `OfflineBanner` **保留**（产品同款：在线时返回 null，断网时顶部一条）。
 *
 * 3. **没有「控制台」入口**（产品页最后一行有 `/console`）。
 *    `/console` 是 PC 专用后台：内含手机模拟器 + h-dvh 双栏布局，
 *    在手机上打开是挤坏的页面。Lead 明确要求保持删掉的状态 —— 这是**故意**的差异，
 *    不是漏搬；它也很小，位于 360×740 首屏之外（像素对照只看首屏）。
 *
 * 其余分组顺序（外观 → 账号 → 通知 → 数据 → 关于 → 免责）与组件用法一字不差，
 * 所以「主题：浅色/深色/跟随」那颗开关点的就是产品同一个 `next-themes`，
 * 切到深色后顶栏/底栏/卡片会跟着变（`main.tsx` 已挂 Provider）。
 */

import { FileJson, FileSpreadsheet, LogIn, UserRound } from 'lucide-react';
import { MEDICAL_DISCLAIMER } from '@ash/core/domain/index';
import { OfflineBanner } from '@/components/offline-banner';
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
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

/**
 * `GET /api/mobile/me-tools` 的返回形状（配方 §2.3：自己写，不 import web 侧类型）。
 * 页面只用到 `user.name` / `user.email` / `authMode.label`。
 */
interface MeToolsPayload {
  authMode: { mode: string; label: string; description: string };
  user: { name: string; email: string } | null;
}

export function SettingsPage() {
  const { data, loading, error, reload } = useApi<MeToolsPayload>(
    () => apiGet<MeToolsPayload>('/api/mobile/me-tools'),
    [],
  );

  /* 加载 / 错误态：产品由服务端渲染承担，本地必须自己补（骨架带 animate-pulse） */
  if (loading && !data) return <PageState loading what="设置信息" />;
  if (error && !data) return <PageState error={error} reload={reload} what="设置信息" />;

  const { authMode, user: sessionUser } = data as MeToolsPayload;

  /* ↓↓↓ 以下与产品 page.tsx L33-83 逐行一致（少 OfflineRegister 与 /console）↓↓↓ */
  return (
    <>
      {/* 离线顶部条：在线时返回 null，不占位 */}
      <OfflineBanner />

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

        {/*
          产品页在这里还有一行「控制台 →」（`<Link href="/console">` + ChevronRight）。
          APK 里刻意不给入口：`/console` 是 PC 专用后台（内含手机模拟器 + h-dvh 双栏），
          手机宽度下会挤成一列乱掉。见文件头第 3 条 —— 这是**故意删的**，不要加回来。
          它位于 360×740 首屏之下，所以对像素对照没有影响。
        */}
      </div>
    </>
  );
}