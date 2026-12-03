/**
 * AI 接入配置（`/settings/ai`）。
 *
 * 产品页就一行：渲染 `<AiSettingsForm />`。表单自己读写 `/api/ai/config`，
 * 不需要任何初始数据 —— 所以本地页连取数都不用，原样渲染即可。
 */

import { AiSettingsForm } from '@/features/settings/ai-settings-form';

export function SettingsAiPage() {
  return <AiSettingsForm />;
}