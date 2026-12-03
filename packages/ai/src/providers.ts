/**
 * 大模型服务商配置（规格 §8.6）
 *
 * 关键决策：**不在代码里硬编码任何 API Key**。
 * 这里只提供"预设"（baseUrl + 常用模型名），真正的 Key / baseUrl / 模型
 * 由用户在 /settings/ai 页面自填，加密存入 ai_provider_config 表。
 */

export type AiPurpose = 'chat' | 'vision' | 'stt' | 'embedding';

export const AI_PURPOSE_LABELS: Record<AiPurpose, string> = {
  chat: '对话',
  vision: '视觉识别',
  stt: '语音转写',
  embedding: '文本嵌入',
};

export type AiProviderId =
  | 'openai'
  | 'anthropic'
  | 'deepseek'
  | 'qwen'
  | 'zhipu'
  | 'moonshot'
  | 'ollama'
  | 'custom';

export interface ProviderPreset {
  id: AiProviderId;
  label: string;
  /** 默认 API 端点（用户可改） */
  baseUrl: string;
  /** 是否需要 API Key（本地 Ollama 不需要） */
  requiresApiKey: boolean;
  /** 各用途的推荐模型名 */
  suggestedModels: Partial<Record<AiPurpose, string>>;
  /** 是否兼容 OpenAI 的 /chat/completions 协议（AI SDK 走 openai-compatible provider） */
  openAiCompatible: boolean;
  docsUrl?: string;
}

export const PROVIDER_PRESETS: Record<AiProviderId, ProviderPreset> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'gpt-4o-mini',
      vision: 'gpt-4o',
      stt: 'whisper-1',
      embedding: 'text-embedding-3-small',
    },
    openAiCompatible: true,
    docsUrl: 'https://platform.openai.com/docs',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic（Claude）',
    baseUrl: 'https://api.anthropic.com/v1',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'claude-3-5-sonnet-latest',
      vision: 'claude-3-5-sonnet-latest',
    },
    openAiCompatible: false,
    docsUrl: 'https://docs.anthropic.com',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'deepseek-chat',
    },
    openAiCompatible: true,
    docsUrl: 'https://platform.deepseek.com',
  },
  qwen: {
    id: 'qwen',
    label: '阿里通义',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'qwen-plus',
      vision: 'qwen-vl-max',
      stt: 'qwen-audio-asr',
      embedding: 'text-embedding-v3',
    },
    openAiCompatible: true,
    docsUrl: 'https://help.aliyun.com/zh/model-studio',
  },
  zhipu: {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'glm-4-plus',
      vision: 'glm-4v-plus',
      embedding: 'embedding-3',
    },
    openAiCompatible: true,
    docsUrl: 'https://open.bigmodel.cn',
  },
  moonshot: {
    id: 'moonshot',
    label: 'Moonshot（Kimi）',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresApiKey: true,
    suggestedModels: {
      chat: 'moonshot-v1-8k',
      vision: 'moonshot-v1-8k-vision-preview',
    },
    openAiCompatible: true,
    docsUrl: 'https://platform.moonshot.cn',
  },
  ollama: {
    id: 'ollama',
    label: '本地 Ollama（完全离线）',
    baseUrl: 'http://localhost:11434/v1',
    requiresApiKey: false,
    suggestedModels: {
      chat: 'qwen2.5:7b',
      vision: 'llava:7b',
      embedding: 'nomic-embed-text',
    },
    openAiCompatible: true,
    docsUrl: 'https://ollama.com',
  },
  custom: {
    id: 'custom',
    label: '自定义（OpenAI 兼容端点）',
    baseUrl: '',
    requiresApiKey: true,
    suggestedModels: {},
    openAiCompatible: true,
  },
};

export const PROVIDER_ORDER: AiProviderId[] = [
  'deepseek',
  'qwen',
  'zhipu',
  'moonshot',
  'openai',
  'anthropic',
  'ollama',
  'custom',
];

/** 一条用户配置（对应 ai_provider_config 表，apiKey 为解密后的明文，仅存在于服务端内存） */
export interface AiProviderConfig {
  id?: bigint | number;
  purpose: AiPurpose;
  provider: AiProviderId;
  baseUrl: string;
  /** 明文 Key（解密后）；不落库、不下发前端 */
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  isDefault: boolean;
  enabled: boolean;
}

/** 未配置任何模型时的降级文案（规格 §8.6：AI 入口提示，其余功能照常可用） */
export const NO_PROVIDER_MESSAGE = '尚未配置大模型，点此前往设置';

/**
 * 从一组配置里挑出某用途要用的那一条：
 * 优先「启用 + 该用途 + 默认」，其次「启用 + 该用途」，最后 null。
 */
export function pickProviderFor(
  configs: AiProviderConfig[],
  purpose: AiPurpose,
): AiProviderConfig | null {
  const candidates = configs.filter((c) => c.enabled && c.purpose === purpose);
  if (candidates.length === 0) return null;
  return candidates.find((c) => c.isDefault) ?? candidates[0]!;
}

/** 填充预设默认值（用户只填 Key 也能用） */
export function applyPreset(input: {
  provider: AiProviderId;
  purpose: AiPurpose;
  apiKey: string;
  baseUrl?: string;
  model?: string;
}): Pick<AiProviderConfig, 'provider' | 'purpose' | 'baseUrl' | 'model' | 'apiKey' | 'temperature' | 'maxTokens' | 'isDefault' | 'enabled'> {
  const preset = PROVIDER_PRESETS[input.provider];
  const model = input.model ?? preset.suggestedModels[input.purpose] ?? '';

  return {
    provider: input.provider,
    purpose: input.purpose,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl ?? preset.baseUrl,
    model,
    temperature: input.purpose === 'chat' ? 0.7 : 0.2,
    maxTokens: input.purpose === 'embedding' ? 0 : 4096,
    isDefault: true,
    enabled: true,
  };
}

/** 校验配置完整性，返回人话错误信息 */
export function validateProviderConfig(config: AiProviderConfig): string | null {
  const preset = PROVIDER_PRESETS[config.provider];

  if (!config.baseUrl.trim()) return '请填写 Base URL';
  if (preset.requiresApiKey && !config.apiKey.trim()) return '请填写 API Key';
  if (!config.model.trim()) return `请填写${AI_PURPOSE_LABELS[config.purpose]}用的模型名`;

  try {
    const url = new URL(config.baseUrl);
    if (config.provider !== 'ollama' && url.protocol !== 'https:') {
      // 本地/内网端点允许 http，公网建议 https
      if (!/^https?:$/.test(url.protocol)) return 'Base URL 协议不合法';
    }
  } catch {
    return 'Base URL 不是合法的地址';
  }

  if (config.temperature < 0 || config.temperature > 2) return '温度应在 0~2 之间';
  if (config.maxTokens < 0) return '最大 token 不能为负数';

  return null;
}
