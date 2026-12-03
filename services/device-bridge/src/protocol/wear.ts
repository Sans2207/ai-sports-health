/**
 * WearPacket 协议子集（Protobuf）—— 已抽到零 Node 依赖的共享包
 * `@ash/band-protocol`（packages/band-protocol/src/wear.ts）。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径 `../protocol/wear.ts` 不变。
 * 字段号 / 枚举值就是线上互操作事实，单测钉在共享包里（test/wear.test.ts）。
 */
export * from '@ash/band-protocol';
