/**
 * CRC-16/ARC —— 实现已抽到零 Node 依赖的共享包 `@ash/band-protocol`（packages/band-protocol/src/crc.ts）。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径 `../protocol/crc.ts` 不变，
 * 实现、单测与真机联调都在共享包里，避免两份协议栈漂移。
 */
export * from '@ash/band-protocol';
