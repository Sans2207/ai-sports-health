/**
 * `node:zlib` 的浏览器占位实现。
 *
 * 为什么需要它：复用的 UI 链路会 import `@ash/core` 的 index，而 index 里带着
 * KMZ/ZIP 读取器（`geo/zip.ts`），后者 `import { inflateRawSync } from 'node:zlib'`。
 * 本 App 不使用 ZIP/KMZ 功能，但 Rollup 打包时需要这个具名导出存在。
 *
 * 行为：**不解压，直接抛人话**——万一以后真的调用到，错误可读而不是 `undefined is not a function`。
 */
export function inflateRawSync(_input: Uint8Array): Uint8Array {
  throw new Error('本地 App 不支持 ZIP/KMZ 解压（node:zlib 在浏览器环境不可用）');
}
