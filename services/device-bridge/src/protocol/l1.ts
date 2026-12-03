/**
 * L1 帧（传输层）—— 实现已抽到零 Node 依赖的共享包 `@ash/band-protocol`（packages/band-protocol/src/l1.ts）。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径 `../protocol/l1.ts` 不变。
 * 序号 / Ack 超时 / 在途窗口等会话状态仍在本目录的 session.ts，不在共享包里。
 */
export * from '@ash/band-protocol';
