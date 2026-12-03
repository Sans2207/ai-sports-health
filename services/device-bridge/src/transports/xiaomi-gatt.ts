/**
 * 小米私有 GATT 的"按关键字挑特征"—— 实现已搬进零 Node 依赖的共享包
 * `@ash/band-protocol`（packages/band-protocol/src/gatt.ts），
 * 因为手机 App（Capacitor WebView）与 PC 设备桥必须挑同一对特征，逻辑只留一份。
 *
 * 这里只做薄 re-export：保持 device-bridge 内部既有导入路径
 * `../transports/xiaomi-gatt.ts` 不变（既有单测 xiaomi-gatt.test.ts 也从这里导）。
 * 搬运无损由共享包的 test/gatt.test.ts 钉住。
 */
export * from '@ash/band-protocol';
