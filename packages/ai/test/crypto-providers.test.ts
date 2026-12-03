/**
 * API Key 加密 / 服务商配置 / Prompt / RAG 测试（规格 §8.5 / §8.6 / §8.1）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  decryptSecret,
  encryptSecret,
  generateEncryptionKey,
  getEncryptionKey,
  maskSecret,
  safeEqual,
} from '../src/crypto.ts';
import {
  PROVIDER_PRESETS,
  applyPreset,
  pickProviderFor,
  validateProviderConfig,
  type AiProviderConfig,
} from '../src/providers.ts';
import { buildSystemPrompt, formatMemory, truncateToBudget } from '../src/prompts.ts';
import { buildFoodEmbeddingText, buildRecipeEmbeddingText, cosineSimilarity, hybridScore, mergeAndRank } from '../src/rag.ts';
import { createContext } from './fake-repo.ts';

/* ------------------------- crypto ------------------------- */

const TEST_KEY = Buffer.alloc(32, 7);

test('AES-256-GCM 加解密往返', () => {
  const secret = 'sk-abcdef1234567890abcdef1234567890';
  const payload = encryptSecret(secret, TEST_KEY);

  assert.match(payload, /^v1:/);
  assert.equal(payload.split(':').length, 4);
  assert.equal(decryptSecret(payload, TEST_KEY), secret);
});

test('同一明文两次加密结果不同（随机 IV）', () => {
  const a = encryptSecret('sk-same-key', TEST_KEY);
  const b = encryptSecret('sk-same-key', TEST_KEY);
  assert.notEqual(a, b);
  assert.equal(decryptSecret(a, TEST_KEY), decryptSecret(b, TEST_KEY));
});

test('密文被篡改会解密失败（GCM 认证）', () => {
  const payload = encryptSecret('sk-tamper-me', TEST_KEY);
  const parts = payload.split(':');
  // 改动密文最后一位
  const cipher = Buffer.from(parts[3]!, 'base64');
  cipher[cipher.length - 1] = cipher[cipher.length - 1]! ^ 0xff;
  const tampered = [parts[0], parts[1], parts[2], cipher.toString('base64')].join(':');

  assert.throws(() => decryptSecret(tampered, TEST_KEY));
});

test('错误主密钥无法解密', () => {
  const payload = encryptSecret('sk-secret', TEST_KEY);
  assert.throws(() => decryptSecret(payload, Buffer.alloc(32, 9)));
});

test('主密钥格式校验', () => {
  const hex = generateEncryptionKey();
  assert.match(hex, /^[0-9a-f]{64}$/);
  assert.equal(getEncryptionKey({ APP_ENCRYPTION_KEY: hex } as NodeJS.ProcessEnv).length, 32);

  assert.throws(() => getEncryptionKey({} as NodeJS.ProcessEnv), /APP_ENCRYPTION_KEY/);
  assert.throws(
    () => getEncryptionKey({ APP_ENCRYPTION_KEY: 'tooshort' } as NodeJS.ProcessEnv),
    /长度不合法/,
  );
});

test('前端只拿到掩码（规格 §8.6：保存后只显示后四位）', () => {
  assert.equal(maskSecret('sk-1234567890abcdef'), 'sk-****cdef');
  assert.equal(maskSecret('short'), '****');
  assert.equal(maskSecret(null), '');
});

test('常量时间比较', () => {
  assert.equal(safeEqual('sk-abc', 'sk-abc'), true);
  assert.equal(safeEqual('sk-abc', 'sk-abd'), false);
  assert.equal(safeEqual('sk-abc', 'sk-abc-longer'), false);
});

/* ------------------------- providers ------------------------- */

function cfg(overrides: Partial<AiProviderConfig>): AiProviderConfig {
  return {
    purpose: 'chat',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-x',
    model: 'deepseek-chat',
    temperature: 0.7,
    maxTokens: 4096,
    isDefault: false,
    enabled: true,
    ...overrides,
  };
}

test('预设覆盖规格要求的所有服务商', () => {
  const ids = Object.keys(PROVIDER_PRESETS);
  for (const id of ['openai', 'anthropic', 'deepseek', 'qwen', 'zhipu', 'moonshot', 'ollama', 'custom']) {
    assert.ok(ids.includes(id), `缺少服务商预设：${id}`);
  }
  assert.equal(PROVIDER_PRESETS.ollama.requiresApiKey, false, '本地 Ollama 不需要 Key');
  assert.match(PROVIDER_PRESETS.deepseek.baseUrl, /^https:/);
});

test('applyPreset 用预设补全 baseUrl 与模型名', () => {
  const filled = applyPreset({ provider: 'qwen', purpose: 'vision', apiKey: 'sk-1' });
  assert.equal(filled.baseUrl, PROVIDER_PRESETS.qwen.baseUrl);
  assert.equal(filled.model, 'qwen-vl-max');
  assert.equal(filled.purpose, 'vision');
});

test('pickProviderFor 按用途取默认配置', () => {
  const configs = [
    cfg({ purpose: 'chat', provider: 'deepseek', model: 'deepseek-chat', isDefault: true }),
    cfg({ purpose: 'vision', provider: 'qwen', model: 'qwen-vl-max', isDefault: true }),
    cfg({ purpose: 'chat', provider: 'openai', model: 'gpt-4o-mini', isDefault: false }),
  ];
  const picked = pickProviderFor(configs, 'chat');
  assert.equal(picked?.provider, 'deepseek');
  assert.equal(pickProviderFor(configs, 'vision')?.provider, 'qwen');
  assert.equal(pickProviderFor(configs, 'stt'), null);
});

test('pickProviderFor 跳过被禁用的配置', () => {
  const configs = [
    cfg({ purpose: 'chat', isDefault: true, enabled: false }),
    cfg({ purpose: 'chat', provider: 'zhipu', model: 'glm-4-plus', enabled: true }),
  ];
  assert.equal(pickProviderFor(configs, 'chat')?.provider, 'zhipu');
});

test('配置校验给出人话错误', () => {
  assert.equal(validateProviderConfig(cfg({})), null);
  assert.match(validateProviderConfig(cfg({ apiKey: '' }))!, /API Key/);
  assert.match(validateProviderConfig(cfg({ model: '' }))!, /模型名/);
  assert.match(validateProviderConfig(cfg({ baseUrl: 'not a url' }))!, /Base URL/);
  assert.match(validateProviderConfig(cfg({ temperature: 5 }))!, /温度/);
  // 本地 Ollama 可以没有 Key
  assert.equal(
    validateProviderConfig(cfg({ provider: 'ollama', apiKey: '', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' })),
    null,
  );
});

/* ------------------------- prompts ------------------------- */

test('系统提示词注入权限规则与个性化记忆', () => {
  const ctx = createContext();
  const prompt = buildSystemPrompt({
    userName: '我',
    today: '2026-10-14',
    now: '19:30',
    timezoneLabel: 'UTC+8',
    partnerName: '她',
    partnerVisibility: ctx.partnerVisibility,
    providerConfigured: true,
    profile: {
      name: '我',
      gender: 'male',
      heightCm: 175,
      weightKg: 70,
      bodyFatPct: 18,
      ageYears: 30,
      activityLevel: 'moderate',
      goalType: 'cut',
      targetWeightKg: 68,
      aiMemory: { taste: ['清淡'], avoid: ['香菜'] },
    },
    dailyContext: { targetKcal: 2045, intakeKcal: 1500, remainingKcal: 545, steps: 8123, sleepMin: 462 },
  });

  assert.match(prompt, /2026-10-14/);
  assert.match(prompt, /口味偏好：清淡/);
  assert.match(prompt, /忌口 \/ 过敏：香菜/);
  assert.match(prompt, /写操作两步走/);
  assert.match(prompt, /经期记录/);
  assert.match(prompt, /不构成医疗建议/);
  assert.match(prompt, /剩余 545 kcal/);
  // 对方 workout/cycle 为 private，必须出现在"读不到"清单里
  assert.match(prompt, /运动记录/);
});

test('formatMemory 处理空值与数组', () => {
  assert.equal(formatMemory({}), '');
  assert.equal(formatMemory({ taste: [], habit: null }), '');
  assert.match(formatMemory({ habit: '晚上训练' }), /生活习惯：晚上训练/);
});

test('truncateToBudget 按 token 预算截断', () => {
  const long = 'x'.repeat(1000);
  assert.equal(truncateToBudget(long, 100).length < 400, true);
  assert.equal(truncateToBudget('短文本', 100), '短文本');
});

/* ------------------------- rag ------------------------- */

test('余弦相似度', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
});

test('混合打分与合并排序', () => {
  const score = hybridScore({ structuredScore: 0.8, semanticScore: 0.6 });
  assert.equal(score, 0.72); // 0.6×0.8 + 0.4×0.6

  const merged = mergeAndRank(
    [
      { ownerType: 'recipe', ownerId: 1, score: 0.5 },
      { ownerType: 'recipe', ownerId: 1, score: 0.9 },
      { ownerType: 'recipe', ownerId: 2, score: 0.7 },
    ],
    5,
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0]!.ownerId, 1);
});

test('embedding 文本构造包含关键语义', () => {
  const recipeText = buildRecipeEmbeddingText({
    name: '番茄炒蛋',
    aliases: ['西红柿炒鸡蛋'],
    cuisine: '家常菜',
    tasteTags: ['清淡'],
    categories: ['快手菜'],
    ingredientNames: ['鸡蛋', '番茄'],
    description: '最经典的快手家常菜',
  });
  assert.match(recipeText, /菜名：番茄炒蛋/);
  assert.match(recipeText, /别名：西红柿炒鸡蛋/);
  assert.match(recipeText, /食材：鸡蛋、番茄/);

  assert.match(buildFoodEmbeddingText({ name: '番茄', aliases: ['西红柿'] }), /别名：西红柿/);
});
