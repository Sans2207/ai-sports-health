/**
 * `node:crypto` 的打包期替身（只在浏览器/APK 里生效）。
 *
 * ## 为什么会有这个东西
 *
 * `@ash/ai`（packages/ai）的 `index.ts` 里 `export * from './crypto.ts'`，
 * 而 `crypto.ts` 是**服务端专用**的：它用 AES-256-GCM 加解密大模型 API Key，
 * 主密钥来自环境变量 `APP_ENCRYPTION_KEY`，**密钥永远不进客户端**。
 *
 * 但产品里「设置 → AI 接入」的表单组件要从 `@ash/ai` 取 `PROVIDER_PRESETS`
 * 与 `AI_PURPOSE_LABELS` 这两个**纯常量**。ESM 的 `export *` 会让打包器
 * 把 crypto 模块一起拉进依赖图 → 解析不到 `node:crypto` → 构建失败。
 *
 * ## 为什么是"一调用就抛"
 *
 * 因为客户端**绝不应该**做这件事。如果哪天有人真的在浏览器里调了
 * `encryptSecret()`，那说明密钥泄漏路径被打开了，**抛错是唯一正确的反应**，
 * 绝不能默默降级成"用一把弱密钥加密"或者"不加密"。错误信息里直接写明原因，
 * 让读日志的人一眼知道该拦哪一行。
 */

const WHY =
  '加密/解密大模型 API Key 只能在服务端进行（主密钥来自服务端环境变量 APP_ENCRYPTION_KEY），' +
  '客户端调用属于安全问题，已主动拒绝。';

function refuse(name: string): never {
  throw new Error(`[ash] ${name}() 在客户端不可用：${WHY}`);
}

export function createCipheriv(): never {
  return refuse('createCipheriv');
}

export function createDecipheriv(): never {
  return refuse('createDecipheriv');
}

export function randomBytes(): never {
  return refuse('randomBytes');
}

export function timingSafeEqual(): never {
  return refuse('timingSafeEqual');
}

export function createHash(): never {
  return refuse('createHash');
}

export function createHmac(): never {
  return refuse('createHmac');
}

/* 默认导出：个别调用点会 `import crypto from 'node:crypto'` */
export default {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
  createHash,
  createHmac,
};