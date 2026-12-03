/**
 * @ash/ai —— AI 编排层
 *
 * 对外导出：
 *  - 24 个 Function Calling 工具（读 10 / 写 11 / 生成 3）
 *  - 安全护栏（预览确认、撤销上一步、写工具禁止直执）
 *  - 大模型服务商预设与配置校验（不硬编码 Key）
 *  - API Key 加解密（AES-256-GCM）
 *  - 系统提示词与个性化记忆注入
 *  - RAG（向量检索端口 + 混合打分）
 */

export * from './tools/index.ts';
export * from './guardrail.ts';
export * from './result.ts';
export * from './crypto.ts';
export * from './providers.ts';
export * from './prompts.ts';
export * from './rag.ts';
