# 运动健康 · Android 壳（Capacitor）

> 规格 §3.8：Android 端用 **Capacitor 打包 APK**，不做 iOS；鸿蒙后续用 ArkTS + Web 组件套同一份 Web 产物。
>
> **当前产品形态 = 方案 B「本地打包」**（2026-10-17 用户选定）：
> 界面是 `apps/android-app` 的 Vite 产物（`dist/`），整个打进 APK 的 `assets/public/`，
> 打开即用、**不需要 PC 开着 web 服务、不依赖任何网址**。
> 旧的「`server.url` 远程加载 PC 上的 `apps/web`」壳已淘汰（只保留历史说明）。

这个目录 **只有壳工程配置**，没有任何业务 UI —— 界面全部来自 `apps/android-app`（本地打包），
不再来自 `apps/web`。

```
apps/mobile/
├── package.json              Capacitor 依赖与脚本（含 BLE 插件）
├── capacitor.config.ts       壳配置（appId / appName / webDir = ../android-app/dist；无 server.url）
├── .env                      [历史/可选] 旧远程壳的局域网地址，方案 B 不再需要（gitignore 排除）
├── .env.example              上面那份的模板
├── tsconfig.json             类型检查配置（`pnpm typecheck`）
├── scripts/build-apk.mjs     一键出包（构建本地界面 → 权限补丁 → sync → 核对 → JDK 校验 → gradle）
├── scripts/cap-env.cjs       [历史] ASH_SERVER_URL 解析（旧远程壳用，方案 B 出包不再读取）
├── shell/error.html          [历史] 旧远程壳的「连不上服务器」诊断页（方案 B 不再注入）
└── README.md                 本文件
```

`apps/mobile/android/` 是 `cap add android` 生成的平台工程，被根 `.gitignore` 排除，
里面的权限/属性由 `build-apk.mjs` 幂等写入 —— 见 §2 末尾的说明。

---

## ✅ 本机验证到什么程度（2026-10-17 晚更新）

这台 Windows 开发机上**已经真跑过**的：

- `npx cap add android` → `apps/mobile/android/` 平台工程（Capacitor 6.2.2 / Gradle 8.2.1 / AGP 8.2.1）；
- `npx cap sync android` → BLE / Filesystem 等插件写进 `android/app/src/main/assets/capacitor.plugins.json`；
- `node scripts/build-apk.mjs` **全流程出过多个 debug APK**（gradlew assembleDebug 成功）：
  - 早前的 `server.url` 远程壳版本（已被方案 B 取代）；
  - 当前 **方案 B 本地打包版本**：界面来自 `apps/android-app/dist`，包内无 `server.url`；
- `--check-java` / `--prepare` 均跑通；`npx tsc -p tsconfig.json --noEmit` 在本目录绿。

**只能真机确认的**：装到手机后能否打开界面、BLE 权限弹窗、报告写 `手机存储/酒店/测试数据/`
（本机 `adb devices` 为空，无真机）。出包侧用「包内 `assets/public/index.html` 存在 + 无 server.url
+ 本地 bundle 引用」作为静态证据。

---

## 1. 环境要求

| 依赖 | 版本 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 20.11 | 与仓库一致 |
| pnpm | 9.15 | 仓库 packageManager（本 shell 里没 PATH 时用 `corepack pnpm`） |
| **JDK** | **17（硬性）** | 见下方「JDK 地雷」；JDK 21 会直接把 Gradle 8.2.1 炸掉 |
| **Android Studio** | 最新稳定版 | 提供 Android SDK / 模拟器 / Gradle |
| Android SDK | Platform 34 + Build-Tools 34 | SDK Manager 安装；只装 cmdline-tools 不够 |
| 环境变量 | `ANDROID_HOME`（或 `ANDROID_SDK_ROOT`） | 出包必需；脚本会代写 `android/local.properties` |

### ⚠️ JDK 地雷（本机实测的坑，别赌）

Capacitor 6 生成的工程锁的是 **Gradle 8.2.1 + AGP 8.2.1**，这两个最高只支持 **Java 17**；
这台机器默认 `JAVA_HOME` 指向 JDK 21，`PATH` 上的 `java` 也是 21 —— 直接跑 Gradle 会在配置阶段失败。

`scripts/build-apk.mjs` 的处理方式：

1. 依次探测 `ASH_JDK17_HOME` → `JAVA_HOME` → `PATH` → 常见安装目录（`C:\Program Files\Java`、Adoptium、Android Studio 的 `jbr`）；
2. 逐个跑 `java -version` 取**主版本号**，只接受 17；
3. 用 `JAVA_HOME=<17>` + `-Dorg.gradle.java.home=<17>` 双保险把 Gradle 钉到 17；
4. 一个 17 都找不到就**拒绝出包**并打印该怎么办（不会"先跑跑看"）。

`android/gradle.properties` 里的 `org.gradle.java.home` **只写成注释行**：取消注释等于把本机
绝对路径写进工程，换台机器立刻炸。在 Android Studio 里手工点 Build 时才需要取消注释并填你自己的路径。

复核探测结果（不跑 cap、不跑 Gradle）：`pnpm check:java`。

## 2. 出包流程

```bash
cd apps/mobile

# 0) 首次装依赖（壳依赖 + apps/android-app 的 Vite 依赖）
corepack pnpm install

# 1) 确认这台机器能出包（JDK 17 / SDK 都到位吗）
corepack pnpm check:java

# 2) 出 debug APK。脚本会自动：构建本地界面（apps/android-app vite build）
#    → cap add（首次）→ 权限补丁 → cap sync → 核对本地 bundle/无 server.url/插件/权限
#    → JDK17 → gradlew assembleDebug
corepack pnpm apk:debug

# 3) 装到手机
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

**不需要起 web 服务、不需要配 IP**：界面已经构建进 APK（`assets/public/`）。
只想"备料不编译"（构建本地界面 + cap sync，不跑 Gradle）：`corepack pnpm apk:prepare`。
用 Android Studio 打开调试（看 Logcat、调签名）：`corepack pnpm open:android`。

**产物路径**：`apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`
**交付副本**：`D:\baiduwangpandl\personalWork\软件\运动健康-debug.apk`（出包后手工覆盖/备份）。

> 改了 `apps/android-app` 的界面就必须重跑本脚本（它会重新 `vite build` 再 sync）；
> 只改 `apps/mobile` 的权限/config 也一样重跑，脚本是幂等的。

### ⚠️ `android/` 是构建产物，手改会丢

根 `.gitignore` 里有 `apps/mobile/android/`，所以**不要直接在 `AndroidManifest.xml` 里加权限**——
下次重新 `cap add android` 就没了。BLE 权限、`xmlns:tools`、JDK 说明、`local.properties`
都由 `scripts/build-apk.mjs` 的 `patchManifest() / patchGradleProperties() / patchLocalProperties()`
**幂等写入**，要改口径请改脚本里的那几处（权限清单一改，注释里说明"为什么"也要跟着改）。

当前写进 manifest 的权限（脚本里的 `BLE_PERMISSIONS`）：
`BLUETOOTH`(maxSdk 30) / `BLUETOOTH_ADMIN`(maxSdk 30) / `BLUETOOTH_SCAN`(neverForLocation) /
`BLUETOOTH_CONNECT` / `INTERNET` / `ACCESS_NETWORK_STATE` /
`MANAGE_EXTERNAL_STORAGE`（「所有文件访问权限」：一键测试结束把报告写进
`手机存储/酒店/测试数据/`，Android 11+ 写公共目录必需；系统设置里手动开，App 内无法弹窗申请，
见 `docs/手环APK测试指南.md` §2.4），
外加把插件库自带的 `ACCESS_*_LOCATION` 用 `tools:node="remove"` 摘掉。

**前台服务故意没声明**：`FOREGROUND_SERVICE*` 权限与
`<service android:foregroundServiceType="connectedDevice">` 要成对出现才有意义，
而 M1 的中继只在 App 前台跑（WebView 里订阅 0x2A37），没有 Service 实现 —— 光要权限是悬空声明。
真要做后台采集时，权限 + `<service>` + Kotlin 侧实现一起加。

### 正式包签名

1. 生成密钥库：`keytool -genkey -v -keystore ash-release.keystore -alias ash -keyalg RSA -keysize 2048 -validity 10000`
2. 在 `android/app/build.gradle` 配置 `signingConfigs.release`（密钥库路径 / 别名 / 口令走环境变量或 `keystore.properties`，**不要提交到 Git**）。
3. `cd android && ./gradlew assembleRelease`。
4. 密钥库与口令务必离线备份 —— 丢了就无法给同一个 appId 的应用发更新。

## 3. 架构：本地打包（方案 B）

界面工程在 `apps/android-app`（Vite + React），`vite build` 产出 `apps/android-app/dist/`；
`capacitor.config.ts` 的 `webDir = '../android-app/dist'`，`cap sync` 把它整包拷进
`android/app/src/main/assets/public/`。WebView 从 `https://localhost`（`androidScheme: 'https'`）
加载这份本地资源 —— **不依赖任何网址、不需要 PC**。

| 项 | 值 |
| --- | --- |
| 界面来源 | `apps/android-app/dist`（随 APK 打包） |
| 构建命令 | `corepack pnpm --filter @ash/android-app build`（出包脚本会自动先跑） |
| 包内入口 | `assets/public/index.html` + `assets/public/assets/*` |
| 远程地址 | **无**（`server.url` / `server.errorPath` 都不写进包） |
| PC 依赖 | **无**（只有以后填「数据服务器地址」做可选同步时才需要） |

> 历史：旧的「`server.url` 加载 PC 上 `apps/web`」壳、以及「连不上诊断页（`shell/error.html`）」
> 已随方案 B 淘汰；`ASH_SERVER_URL`（`scripts/cap-env.cjs`、`.env`）保留，但**出包不再读取**。
>
> 以后要接远端后端：界面仍本地，`fetch('http://<PC>:3100/api/...')` 即可；`cleartext: true` 与
> `allowNavigation` 已预留局域网（`192.168.*` / `10.*`）。`https://localhost` 是安全上下文，
> Web Push / Service Worker 可用；BLE 走 Capacitor 原生桥，不受 Web Bluetooth 限制。

## 4. 原生能力（已声明依赖）

| 插件 | 用途 | 规格出处 |
| --- | --- | --- |
| **`@capacitor-community/bluetooth-le`** | **手机中继：扫/连手环的标准心率服务 0x180D，订阅 0x2A37** | 方案 ②a（docs/设备桥-手机中继方案.md） |
| `@capacitor/camera` | 拍照记录饮食（图片先客户端压缩再上传） | §11.12① |
| `@capacitor/filesystem` | 导出文件落地 / 本地缓存大文件 | §8.7 导出 |
| `@capacitor/preferences` | 壳内持久化偏好（主题/单位） | §11.2 |
| `@capacitor/push-notifications` | 安卓原生推送（FCM） | §3.8 通知 |
| `@capacitor/core` / `@capacitor/android` | 运行时与平台 | §3.8 |

- **版本口径**：Capacitor 6 ↔ `@capacitor-community/bluetooth-le@6.1.0`（该包 peer 是 `@capacitor/core ^6.0.0`；
  8.x 是给 Capacitor 8 用的，装错会炸）。
- **`@capacitor/core` + 同一个 BLE 包也装在 `apps/web`**：中继逻辑（`apps/web/src/lib/band/phone-relay.ts`）
  是跑在 WebView 里的 web 代码，需要 JS 侧的插件实现与类型；**原生侧**由本目录的 `cap sync` 注册。
  两边少一边都会得到"桌面能用 / 壳里报插件不存在"这类半残状态。
- 图片压缩逻辑在 `apps/web/src/lib/image/compress.ts`（Canvas WebP，长边 ≤1600、≤500KB），
  相机拍完先压缩再上传，避免 3Mbps 带宽下传原图（§10.1 带宽 / §11.12①）。

## 5. 常见问题

- **`cap sync` 报找不到 webDir / 包里没有界面**：先 `corepack pnpm --filter @ash/android-app build` 产出 `dist/`；
  或直接 `corepack pnpm apk:prepare`（脚本会先构建本地界面再 sync，并核对 `assets/public/index.html`）。
- **Gradle 报 `JAVA_HOME is not set` / `Unsupported class file major version 65`**：
  后者就是 JDK 21 的症状。`pnpm check:java` 看脚本挑到了哪个 JDK，不行就 `ASH_JDK17_HOME=<JDK17 路径>`。
- **Gradle 报 `SDK location not found`**：`ANDROID_HOME` 没设或指向的目录里没有 `platforms/`
  （只装了 cmdline-tools 就是这种）。SDK Manager 里补 Android 14 (API 34) Platform + Build-Tools。
- **WebView 白屏**：方案 B 下界面是本地资源，与 PC / 防火墙 / IP 无关（那是旧远程壳的病因）。
  常见原因：① `assets/public/index.html` 没进包（重跑出包脚本，它会核对并拒绝）② 本地 bundle 的
  JS 报错（`chrome://inspect` 连真机看控制台）。
- **BLE 扫不到设备**：先确认 ① 系统蓝牙已开；② Android 12+ 要在弹窗里允许"附近的设备"
  （`BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT`，代码里 `initialize({androidNeverForLocation:true})` 会申请）；
  ③ 手环的「心率广播」开关是开着的。扫描列表**默认不按服务过滤**，
  能看到手环但标着「无 0x180D」= 广播没开；一台都扫不到 = 手环已被 Mi Fitness 独占或不在范围。
- **推送收不到**：需在 FCM 后台建项目、把 `google-services.json` 放到 `android/app/`，并在壳内用
  `@capacitor/push-notifications` 注册后把 token 送到服务端（Web Push 见 `apps/web/src/lib/push/`）。

## 6. 装好 Android SDK 之后，人要按顺序跑的完整命令

前置：JDK 17、Android Studio → SDK Manager 勾 **Android 14 (API 34) Platform + Build-Tools 34**、
设 `ANDROID_HOME`（本例 `%LOCALAPPDATA%\Android\Sdk`）。
**不需要**起 web 服务，也**不需要**配局域网 IP（方案 B 界面在 APK 里）。

```bash
cd apps/mobile
corepack pnpm install                 # ① 壳依赖 + apps/android-app 的 Vite 依赖
corepack pnpm check:java              # ② 只看 JDK 探测结果（应挑到 17）
corepack pnpm apk:prepare             # ③ 备料：构建本地界面 / cap add / 权限补丁 / cap sync / 核对
corepack pnpm apk:debug               # ④ 全量出包（gradlew assembleDebug）
adb install -r android/app/build/outputs/apk/debug/app-debug.apk   # ⑤ 装到手机
adb logcat -s Capacitor/CapacitorBridge BlePlugin:*                # ⑥ 看壳与 BLE 的日志
```

④ 是 ①②③ 的超集（会重跑一遍备料），单独跑 ③ 只是为了出包前先看权限/本地界面有没有就位。

**装完 App 后必须在系统里做两件事**（vivo/OriginOS）：
1. 权限：「附近设备/蓝牙」+「所有文件访问权限」（报告存 `手机存储/酒店/测试数据/` 用）；
2. 保活：自启动允许 + 后台耗电无限制 + 最近任务锁定（不做的话后台 BLE 必被杀，
   见 dontkillmyapp.com/vivo）。
