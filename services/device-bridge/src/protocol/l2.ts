/**
 * L2（应用层 + 会话 AES-128-CTR）—— 实现已抽到零 Node 依赖的共享包
 * `@ash/band-protocol`（packages/band-protocol/src/l2.ts）。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径 `../protocol/l2.ts` 不变。
 * 注意 `CtrCipher` 的两种 IV 模式（'key' / 'nonce-counter'）与「每个包重启密钥流」
 * 的语义都在共享包里，真机联调时用 `BRIDGE_CTR_IV=nonce-counter` 翻面即可。
 */
export * from '@ash/band-protocol';
