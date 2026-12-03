'use client';

/**
 * AI 接入配置（总纲 §6 模板 B/D）
 *
 * 已配置 = 行式列表（用途 · 服务商 · 模型 · 删除）；添加 = 紧凑表单 + 测试连接。
 * 不在代码里硬编码任何 Key：字段由用户自填，Key 加密存库、页面只显示后四位。
 */

import * as React from 'react';
import { KeyRound, Loader2, Save, Trash2, Zap } from 'lucide-react';
import { AI_PURPOSE_LABELS, PROVIDER_PRESETS, type AiPurpose, type AiProviderId } from '@ash/ai';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Field,
  InlineNote,
  Input,
  NumberInput,
  toast,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { SELECT_CLASS, SettingsGroup, SettingsStaticRow } from '@/features/settings/setting-list';

interface ConfigRow {
  id: number;
  purpose: string;
  provider: string;
  baseUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  isDefault: boolean;
  enabled: boolean;
  apiKeyMasked: string;
}

interface ConfigPayload {
  configured: boolean;
  presets: Array<{
    id: string;
    label: string;
    baseUrl: string;
    requiresApiKey: boolean;
    suggestedModels: Record<string, string>;
  }>;
  purposes: Array<{ value: string; label: string }>;
  configs: ConfigRow[];
  notice?: string;
}

export function AiSettingsForm() {
  const [payload, setPayload] = React.useState<ConfigPayload | null>(null);
  const [purpose, setPurpose] = React.useState<AiPurpose>('chat');
  const [provider, setProvider] = React.useState<AiProviderId>('deepseek');

  const [baseUrl, setBaseUrl] = React.useState(PROVIDER_PRESETS.deepseek.baseUrl);
  const [apiKey, setApiKey] = React.useState('');
  const [model, setModel] = React.useState(PROVIDER_PRESETS.deepseek.suggestedModels.chat ?? '');
  const [temperature, setTemperature] = React.useState(0.7);
  const [maxTokens, setMaxTokens] = React.useState(4096);

  const [busy, setBusy] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  // 只留错误（InlineNote 只允许 warning/danger；成功态走 toast）
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    void (async () => {
      const result = await fetchJson<{ data: ConfigPayload }>('/api/ai/config');
      if ('error' in result) {
        setError(result.error.message);
        return;
      }
      setPayload(result.data);
    })();
  }, []);

  /** 换服务商 / 用途时带出预设端点与推荐模型 */
  function applyProvider(next: AiProviderId) {
    setProvider(next);
    const preset = PROVIDER_PRESETS[next];
    setBaseUrl(preset.baseUrl);
    setModel(preset.suggestedModels[purpose] ?? '');
  }

  function applyPurpose(next: AiPurpose) {
    setPurpose(next);
    setModel(PROVIDER_PRESETS[provider].suggestedModels[next] ?? '');
  }

  /* 用当前表单值直接测一次（不必先保存）；失败按原因分类展示 */
  async function testConnection() {
    setTesting(true);
    setError(null);

    const result = await fetchJson<{
      data: { ok: boolean; latencyMs?: number; model?: string; reply?: string; code?: string; message: string };
    }>('/api/ai/config/test', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ provider, purpose, baseUrl, apiKey, model, temperature, maxTokens }),
    });

    setTesting(false);

    if ('error' in result) {
      setError(result.error.message);
      return;
    }

    const data = result.data;
    if (data.ok) toast.success(`连接成功 ${data.latencyMs ?? '--'} ms`);
    else setError(`连接失败：${data.message}`);
  }

  async function save() {
    setBusy(true);
    setError(null);

    const result = await fetchJson<{ data: { id: number; apiKeyMasked: string; message: string } }>(
      '/api/ai/config',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({
          purpose,
          provider,
          baseUrl,
          apiKey,
          model,
          temperature,
          maxTokens,
          isDefault: true,
          enabled: true,
        }),
      },
    );

    if ('error' in result) {
      setError(result.error.message);
    } else {
      toast.success(result.data.message);
      setApiKey('');
      const refreshed = await fetchJson<{ data: ConfigPayload }>('/api/ai/config');
      if (!('error' in refreshed)) setPayload(refreshed.data);
    }
    setBusy(false);
  }

  async function remove(id: number) {
    const result = await fetchJson<{ data: { message: string } }>(`/api/ai/config?id=${id}`, {
      method: 'DELETE',
    });
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    setPayload((prev) => (prev ? { ...prev, configs: prev.configs.filter((c) => c.id !== id) } : prev));
    toast.info(result.data.message);
  }

  const activePreset = PROVIDER_PRESETS[provider];
  const configs = payload?.configs ?? [];
  // 服务端 notice 的第二句是部署指令（教程性），只留状态句
  const notice = payload?.notice ? payload.notice.split('。')[0] : null;

  return (
    <div className="space-y-3 lg:space-y-4">
      {notice ? <InlineNote tone="warning">{notice}</InlineNote> : null}

      {/* 已配置：行式 */}
      {configs.length === 0 ? (
        <SettingsGroup title="已配置">
          <SettingsStaticRow label="还没有配置" />
        </SettingsGroup>
      ) : (
        <SettingsGroup title={`已配置 · ${configs.length}`}>
          {configs.map((config) => (
            <li key={config.id} className="flex min-h-[56px] items-center gap-3 px-4">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-200 text-ink">
                  {AI_PURPOSE_LABELS[config.purpose as AiPurpose] ?? config.purpose}
                  <Badge tone="neutral">{config.provider}</Badge>
                </span>
                <span className="block truncate text-100 text-ink-3">
                  {config.model} · {config.apiKeyMasked || '无需 Key'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void remove(config.id)}
                aria-label={`删除 ${AI_PURPOSE_LABELS[config.purpose as AiPurpose] ?? config.purpose} 配置`}
                className="flex min-h-tap items-center gap-1 text-100 text-danger"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                删除
              </button>
            </li>
          ))}
        </SettingsGroup>
      )}

      {/* 添加：紧凑表单 */}
      <Card>
        <CardHeader title="添加配置" />

        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="用途">
              <select
                value={purpose}
                onChange={(event) => applyPurpose(event.target.value as AiPurpose)}
                className={SELECT_CLASS}
              >
                {(Object.keys(AI_PURPOSE_LABELS) as AiPurpose[]).map((item) => (
                  <option key={item} value={item}>
                    {AI_PURPOSE_LABELS[item]}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="服务商">
              <select
                value={provider}
                onChange={(event) => applyProvider(event.target.value as AiProviderId)}
                className={SELECT_CLASS}
              >
                {Object.values(PROVIDER_PRESETS).map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label="Base URL">
            <Input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              autoComplete="off"
            />
          </Field>

          <Field label="API Key">
            <span className="flex h-11 items-center gap-2 rounded-md bg-canvas px-3 shadow-[inset_0_0_0_1px_var(--c-line)]">
              <KeyRound className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                disabled={!activePreset.requiresApiKey}
                autoComplete="off"
                aria-label="API Key"
                className="h-full w-full bg-transparent text-200 text-ink outline-none placeholder:text-ink-3 disabled:opacity-50"
              />
            </span>
          </Field>

          <Field label="模型名">
            <Input
              value={model}
              onChange={(event) => setModel(event.target.value)}
              autoComplete="off"
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="温度">
              <NumberInput
                value={temperature}
                min={0}
                aria-label="温度"
                onChange={(event) => setTemperature(Number(event.target.value))}
              />
            </Field>
            <Field label="最大 token">
              <NumberInput
                value={maxTokens}
                min={0}
                aria-label="最大 token"
                onChange={(event) => setMaxTokens(Number(event.target.value))}
              />
            </Field>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
              保存
            </Button>
            <Button variant="outline" disabled={busy || testing} onClick={() => void testConnection()}>
              {testing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Zap className="h-4 w-4" aria-hidden />}
              测试连接
            </Button>
          </div>

          {error ? <InlineNote tone="danger">{error}</InlineNote> : null}
        </div>
      </Card>
    </div>
  );
}