/**
 * `@ash/ai` 在**客户端**（本 App）的可见面。
 *
 * ## 为什么不能直接 `import from '@ash/ai'`
 *
 * `packages/ai/src/index.ts` 是 `export *` 全家桶，其中包含：
 *   · `crypto.ts` —— 用 `node:crypto` 做 AES-256-GCM 加解密**大模型 API Key**
 *     主密钥来自服务端环境变量 `APP_ENCRYPTION_KEY`，密钥永远不进客户端；
 *   · `tools/index.ts` —— 24 个 Function Calling 工具的实现（服务端执行）；
 *   · `prompts.ts` / `rag.ts` —— 系统提示词与向量检索（服务端）。
 *
 * 而客户端真正需要的只有两样：
 *   · 纯类型（`PreviewField`、`ToolPreview`、`WorkoutSnapshot`、`RecordSnapshot` …）
 *   · 纯常量（`PROVIDER_PRESETS`、`AI_PURPOSE_LABELS`，供「设置 → AI 接入」表单渲染）
 *
 * 直接把服务端代码拉进浏览器包有两个后果：**打包器解析不到 `node:crypto` 会构建失败**，
 * 以及万一构建工具换个行为，**服务端加解密就会被打进 APK** —— 那是安全问题，不是体积问题。
 *
 * 所以这里显式列出客户端可见面。以后产品里新增的 AI 能力如果要在手机上用，
 * 需要在这里显式加一行 —— 这个"必须显式"本身就是一道防线。
 */

/* 纯类型：编译后全部擦除，不产生任何运行时代码 */
export type * from '../../../../packages/ai/src/tools/types.ts';

/* 服务商预设与用途标签：设置页要用，是纯常量，无副作用 */
export * from '../../../../packages/ai/src/providers.ts';

/* 护栏结果类型（AiToolResult 之类）：纯常量 + 类型 */
export * from '../../../../packages/ai/src/result.ts';