/**
 * 小米私有协议（手机 App 直连手环）—— 统一入口。
 *
 * 面向 `/band` 的「小米私有协议」卡：store 快照/动作、类型、本机偏好、
 * 诊断包导出都在这里。协议实现全部复用零 Node 依赖的共享包
 * `@ash/band-protocol`（apps/web 与 PC 设备桥同一份代码）。
 *
 * 零 Node 依赖；`transport.ts` / `ble-scan.ts` 只在函数内部动态 import
 * Capacitor BLE，桌面浏览器打开页面不会加载插件代码。
 */
export * from './types.ts';
export * from './prefs.ts';
export * from './transport.ts';
export * from './ble-scan.ts';
export * from './session.ts';
export * from './binding.ts';
export * from './diagnostics.ts';
export * from './store.ts';
