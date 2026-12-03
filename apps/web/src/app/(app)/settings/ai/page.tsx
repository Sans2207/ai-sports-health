/**
 * AI 接入配置（总纲 §2.3 / T-ME）
 */

import { AiSettingsForm } from '@/features/settings/ai-settings-form';

export const dynamic = 'force-dynamic';

export default function AiSettingsPage() {
  return <AiSettingsForm />;
}