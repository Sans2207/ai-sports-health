// 小米穿戴私有协议栈（零 Node 依赖的共享包）
//
// 产品形态是 Capacitor WebView 里的手机 App 自己连手环，所以协议栈不能依赖
// Node 内置模块（crypto / fs）。本包提供两套协议：
//
// **A. 小米 wearable v2（L1/L2/kdf_miwear）** —— 手环 8/9/10/11 等 ZeppOS 新机型
//   L1 分帧 + CRC16、L1 命令握手（L1StartReq/Rsp）、L2 通道/CTR 会话加密、
//   kdf_miwear 认证（AES-CCM 4B tag）、WearPacket(protobuf) 编解码、
//   历史数据分片累加、内存环形缓冲取证、小米私有 GATT 特征挑选（fee0/fe95，纯函数）、
//   本地绑定（Local Bind v2：ECDH P-256 + HKDF → 自己拿到 authkey，见 bind.ts）。
//
// **B. Huami 经典（手环 7 及更早）** —— `huami-*.ts`
//
// 手环 7 用**两条独立通道**，这是最容易搞错的地方（真机 2026-10-21 坐实）：
//
//   认证  → 写 00000016 / 读 00000017，chunked 2021 帧，端点 0x0082，全程明文
//           （`huami-auth.ts` + `huami-chunked.ts` + `huami-b163.ts`）
//   抓取  → 写 00000004 / 读 00000004+00000005，**明文裸包，无封装无加密**
//           （`huami-activity.ts`）
//
// 编排在 `huami-sync.ts`；原始样本 → health_sample 形状在 `huami-convert.ts`。
// 字节级正确性由 Gadgetbridge 原版 Java 实跑向量 + 真机 GB 日志原文钉住。
//
// ⚠ 曾经把两者都当 chunked（抓取用端点 0x004b），真机上抓取完全无响应。
//   原因：手环 7 不在 `mSupportedServices` 里，GB 走的是直接写 00000004 的分支。
//
// 不包含（边界见 README）：
//   SPP hello / 传输层（BLE/SPP）/ 落盘取证 —— 传输层由宿主提供
//   （`apps/web/src/lib/band/band-transport-capacitor.ts` 是 Capacitor 实现）。
//
// 相对导入统一带 `.ts` 后缀（配合 tsconfig 的 rewriteRelativeImportExtensions），
// 既能让 `node --test` 直跑源码，也能让 tsc / 打包器正常处理。
export * from './util.ts';
export * from './crypto.ts';
export * from './aes.ts';
export * from './crc.ts';
export * from './kdf.ts';
export * from './l1.ts';
export * from './l1cmd.ts';
export * from './l2.ts';
export * from './wear.ts';
export * from './fitness.ts';
export * from './capture.ts';
export * from './gatt.ts';
export * from './bind.ts';

// Huami 经典协议（手环 7 直连）
export * from './huami-b163.ts'; // ECDH B-163
export * from './huami-chunked.ts'; // chunked 2021 帧编解码 + CRC32
export * from './huami-auth.ts'; // 认证（走 chunked，明文帧）
export * from './huami-activity.ts'; // 活动抓取（明文裸包）
export * from './huami-spo2-stress.ts'; // 血氧/压力抓取（同一明文通道，换类型字节）
export * from './huami-zeppos-services.ts'; // 实时步数/心率 + 电量（ZeppOS 私有端点）
export * from './huami-sync.ts'; // 完整同步会话编排
export * from './huami-convert.ts'; // 原始样本 → health_sample
