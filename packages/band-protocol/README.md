# @ash/band-protocol

小米手环 11 私有协议栈（**零 Node 依赖**的共享包）。

从 `services/device-bridge`（PC 诊断台）抽出来的协议核心，目标是让**同一个产品形态**
——手机 Capacitor WebView 里的 App 自己连手环——能直接复用这份 TS 实现，
而不是在 Kotlin 里重写一遍协议。

## 为什么必须零 Node 依赖

交接文档 §3 P0 第二条 / §6 的硬约束：

- 产品必须由手机 App 自己连手环，PC 不能是运行时依赖；协议逻辑跑在 WebView 里。
- WebView 里**没有** `node:crypto`、`node:fs`、`Buffer`、`process.env`。
- WebCrypto（`crypto.subtle`）也不够用：它没有 **AES-CCM**（只有 GCM / CBC / CTR），
  而小米认证步 2 用的正是 AES-128-CCM。所以 `src/` 里带了一套纯 JS 的
  AES-128 / CTR / CCM / SHA-256 / HMAC-SHA256。
- 取证不能落盘：手机端只在内存里保留最近 N 帧，由上层显式导出。

保证手段：

1. `src/` 里**不允许**出现 `node:` 导入、`Buffer`、`process`、`fs`；
2. 包 `tsconfig.json` 显式 `"types": []`（不引 `@types/node`）+ `lib: ES2022/DOM`
   —— 一旦有人写了 `node:` 导入，`pnpm --filter @ash/band-protocol typecheck` 直接失败；
3. 定期 grep（应无输出）：
   ```bash
   rg -n "node:|Buffer|process\.|from 'fs'|from 'path'" packages/band-protocol/src
   ```

> 唯一的外部运行时依赖是 `protobufjs`（纯 JS、有浏览器构建），用来解析 WearPacket 子集。
> 测试里可以用 `node:crypto` / `Buffer` 作为对照组，`src/` 不行。

## 模块职责

| 文件 | 内容 |
| --- | --- |
| `src/crypto.ts` | 纯 JS SHA-256、HMAC-SHA256、`randomBytes`（`globalThis.crypto.getRandomValues`） |
| `src/aes.ts` | 纯 JS AES-128 分组（只实现加密方向）、AES-CTR、AES-CCM（可配标签长度） |
| `src/kdf.ts` | `authkeyToBytes` / `kdfMiwear` / `verifyDeviceSign` / `computeAppSign` / `aes128CcmEncrypt` / `aes128CcmDecrypt` / `buildCcmNonce` / `randomBytes16` / `CCM_TAG_LEN` |
| `src/l1.ts` | L1 帧编码 / 流式解码（magic / type+frx / seq / length / crc16） |
| `src/crc.ts` | CRC-16/ARC（L1 帧校验） |
| `src/l2.ts` | L2 channel+opcode 编解码、`CtrCipher`（两种 IV 模式）、`ctrDecrypt` |
| `src/wear.ts` | WearPacket(protobuf) 子集：`PACKET_TYPE`/`ACCOUNT_ID`/`FITNESS_ID`/`DEVICE_TYPE`、各 `build*`/`encode*`/`decodeWearPacket`、`protoRoot` |
| `src/fitness.ts` | 历史数据分片累加器（`FitnessFileAccumulator`）等纯逻辑；`FITNESS_ID` 定义在 wear.ts，由包入口统一 re-export |
| `src/capture.ts` | 内存环形缓冲取证 `FrameCapture`（`push(dir, ch, op, plain)`，hex/JSONL 导出，不写盘） |
| `src/util.ts` | hex 编解码、`concatBytes`、常量时间比较 `equalBytesConstantTime`、ASCII 编码 |

## 协议事实（互操作必需，**不要改**）

这些是从公开逆向资料（AstroBox-NG / Gadgetbridge）与真机行为归纳出的线上格式；
本包是独立改写（clean-room），不是移植其代码。

- **CCM 标签 = 4 字节**：`CCM(AES128, U4, U12)`。写成 16 会让
  `encrypt_companion_device` 多出 12 字节、设备认证步 2 直接失败
  （现象是「密钥对，但 confirm 永远不来」）。见 `kdf.ts` 的 `CCM_TAG_LEN`。
- **CCM nonce = 4B enc_nonce ‖ 8B 零**（`buildCcmNonce`）。
- **app_sign 用 `enc_key`**：`HMAC-SHA256(enc_key, phone_nonce ‖ watch_nonce)`；
  设备签名用 `dec_key`：`HMAC-SHA256(dec_key, watch_nonce ‖ phone_nonce)`。方向不能反。
- **kdf_miwear**：`hmac_key = HMAC(phone_nonce‖watch_nonce, secret)`；
  扩展 `T(i) = HMAC(hmac_key, T(i-1) ‖ "miwear-auth" ‖ [i])`，取 64B 切成
  `dec_key[0:16] / enc_key[16:32] / dec_nonce[32:36] / enc_nonce[36:40]`。
- **L1 帧**（全小端）：`A5 A5 | type|frx | seq | length | crc16 | payload`；
  type 低 4 位（Nak=0/Ack=1/Cmd=2/Data=3），bit4=frx。CRC 是 CRC-16/ARC
  （`check("123456789") = 0xBB3D`）。
- **L2**：`1B channel + 1B opcode + payload`；Pb 通道=1、历史文件通道=5；
  opcode Write=1 / WriteEnc=2 / Read=3。
- **CTR 的 IV 有两种模式**（`CtrIvMode`，默认 `'key'`）：
  - `'key'`：IV = 该方向的会话密钥本身，每个包从计数器 0 重新起一段密钥流。
    这是目前唯一有真机背书的实现（AstroBox `V2L2Cipher` 的做法）。
  - `'nonce-counter'`：IV = nonce(4B) ‖ 8B 大端递增计数器，每个包 +1。
    教科书写法，但**没有真机证据**；只在联调对不上密文时用来翻面。
- **WearPacket**：type=ACCOUNT(1)/FITNESS(8)；Account id AUTH_VERIFY=26 / AUTH_CONFIRM=27；
  Fitness 字段号：basic_data=39 / sport_status=24 / ids=2 / id=3（bytes，不是 varint）。

## 不在这里的东西（边界：session 胶水仍留在 device-bridge）

`services/device-bridge` 是 PC 侧 Node 诊断台，下面这些**故意**没搬进本包：

| 留在 device-bridge | 原因 |
| --- | --- |
| `SPP_HELLO`（11 字节）与 `SPP_HELLO_SETTLE_MS` | 传输建立细节；BLE 链路不需要，属于 sidecar 行为 |
| 认证三步状态机、`authDone`、`SessionState` | 有定时器/事件/传输回调，是会话胶水 |
| 单条在途 + Ack 超时（`NodeJS.Timeout`） | 依赖 Node 定时器与传输层；手机端要按 Capacitor BLE 事件重写 |
| 静默超时收尾（`fetchFitnessFile`） | 结束标记未被真机验证，含定时器 |
| 传输层（`spp.ts` / `xiaomi-ble.ts` / `xiaomi-gatt.ts` / mock） | 平台相关（serialport / BLE） |
| 落盘取证 `FrameCapture`（`node:fs` JSONL） | 只有 Node sidecar 才应该写盘 |
| `createCaptureFromEnv()` / `process.env` | 环境变量属于宿主应用 |

本包的 `FrameCapture` 是**内存版**：接口与 device-bridge 的 `push(dir, ch, op, plain)`
对齐、JSONL 字段一致（`{t, dir, ch, op, hex}`），但不写盘、不读 env。
认证前的握手帧含密钥材料，任何版本都**不要**交给取证器。

## 用法

```ts
import {
  kdfMiwear, authkeyToBytes, verifyDeviceSign, computeAppSign,
  aes128CcmEncrypt, buildCcmNonce, randomBytes16,
  l1Encode, l1TryDecode, L1_TYPE, CtrCipher, l2Decode, l2Encode, L2_CHANNEL, L2_OPCODE,
  buildAuthVerify, decodeWearPacket,
} from '@ash/band-protocol';
```

包内相对导入统一带 `.ts` 后缀（根 `tsconfig.base.json` 的
`allowImportingTsExtensions` + `rewriteRelativeImportExtensions`）：
既能 `node --test` 直跑源码，也能被 tsc / 打包器处理。

## 测试与校验

```bash
# 单测（NIST/RFC 已知向量 + node:crypto 对拍 + 往返/否定路径）
corepack pnpm --filter @ash/band-protocol test

# 类型检查（types: []，任何 node: 依赖都会在这里暴露）
corepack pnpm --filter @ash/band-protocol typecheck
```

覆盖点：

- SHA-256：FIPS 180-4 向量 + 0..200 字节与 `node:crypto` 全等；
- HMAC-SHA256：RFC 4231 向量（含 >64B key）+ 变长 key 对拍；
- AES-128：NIST SP 800-38A ECB / CTR 向量；AES-CTR 0..80 字节与
  `aes-128-ctr` 全等；AES-CCM 与 `aes-128-ccm` 全等（标签 4/8/16、nonce 12/13、
  长度 0..40），篡改/错密钥/截断必抛错；
- kdf_miwear：与原 `node:crypto` 参考实现逐字节等价；
- L1：帧头逐字节布局、半包/坏 magic/坏 CRC/谎报长度；
- L2：两种 CTR IV 模式与 `node:crypto` 对拍，加解密对称；
- WearPacket：字段 tag 字节、往返、未知 id 前向兼容、坏 protobuf 抛错、
  带 `byteOffset` 的 `Uint8Array` 视图可解码（去掉 `Buffer.from` 的回归点）；
- 历史数据分片累加、取证环形缓冲容量/淘汰/导出。

## 已知未验证假设（真机联调时要盯）

1. CTR 的 IV 取法（`'key'` vs `'nonce-counter'`）只有 `'key'` 有真机背书；
2. 历史数据通道 5 的**结束标记**未知，当前依赖静默超时（逻辑在 device-bridge）；
3. 通道 5 的分片格式：APK 逆向（`docs/设备桥-时序格式.md` §2）显示每片自带
   `u16 total + u16 sequence` 4 字节头、拼接结果尾部 4 字节是 CRC32；但"我们的通道 5
   是否复用同一条设备数据通道"仍需真机验证。因此本包的 `FitnessFileAccumulator` 只做
   到达顺序拼接的**保守**实现，带 CRC/序号的解析在 `services/device-bridge/src/fitness/decode.ts`
   （`assembleFitnessChunks`），验证通过后再决定是否搬进本包；
4. `Spp`/BLE 传输层与真机握手行为未验证（不在本包范围）。
