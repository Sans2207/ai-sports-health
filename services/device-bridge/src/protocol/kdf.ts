/**
 * 小米穿戴认证密码学（kdf_miwear / AES-128-CCM 4B tag）—— 实现已抽到零 Node 依赖的
 * 共享包 `@ash/band-protocol`（packages/band-protocol/src/kdf.ts）。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径 `../protocol/kdf.ts` 不变。
 * 共享包里用纯 JS 的 HMAC-SHA256 / AES-CCM 替换了原来的 node:crypto，
 * 保证同一份协议栈能搬进 Capacitor WebView（见交接文档 §6）。
 */
export * from '@ash/band-protocol';
