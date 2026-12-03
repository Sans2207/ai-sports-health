/**
 * Android APK 一键出包脚本（规格 §3.8 · 方案 B 本地打包）
 *
 * 步骤：构建本地界面（apps/android-app vite build）→ 校验 dist/index.html
 *      →（首次）cap add android → 打补丁（权限 / gradle.properties / SDK）
 *      → cap sync android → 校验（本地 bundle / 无 server.url / 插件 / 存储权限）
 *      → 校验 JDK 17 → gradlew assembleDebug
 *
 * ─────────────────────────────────────────────────────────────────────────
 * 唯一构建模式：**本地打包**（方案 B，用户选定的产品形态）
 * ─────────────────────────────────────────────────────────────────────────
 *  - 界面 = `apps/android-app/dist`（Vite 产物），cap sync 拷进 APK 的 assets/public/；
 *    WebView 加载 `https://localhost` 本地资源，**不依赖任何网址、不需要 PC 开着 web**。
 *  - 旧的「server.url 远程加载 PC 上的 apps/web」形态已淘汰（那是桌面诊断台/过渡壳）：
 *    本脚本不再读取 `ASH_SERVER_URL`，不再生成 `apps/web/out` 兜底页，也不再注入诊断页。
 *  - `--prepare` 只做「构建本地界面 + 补丁 + cap sync」，不跑 Gradle（反复改界面时用）。
 *
 * ─────────────────────────────────────────────────────────────────────────
 * JDK 地雷（必读）：Capacitor 6 生成的工程用 Gradle 8.2.x，**跑不了 JDK 21**
 * （AGP 8.2 + Gradle 8.2 最高支持 Java 17，用 21 会在配置阶段炸掉）。
 * 本机同时装了 JDK 21（默认 JAVA_HOME）和 JDK 17，所以脚本强制：
 *   1. 依次试 `ASH_JDK17_HOME` → `JAVA_HOME` → PATH 上的 java → 常见 JDK 安装目录；
 *   2. 逐个跑 `java -version` 取**主版本号**，只认 17；
 *   3. 找到就写进 `android/gradle.properties` 的 `org.gradle.java.home=`，
 *      并同时给子进程 `JAVA_HOME`；找不到就拒绝，并打印该怎么设。绝不"先跑跑看"。
 *   ⚠️ 不要用命令行 `-Dorg.gradle.java.home=<路径>` 传：Windows 上 cmd.exe 会在
 *      `C:\Program Files\...` 的空格处把参数切断，Gradle 会把残片当成**任务名**，
 *      报 `Cannot locate tasks that match '"-Dorg.gradle.java.home=C'`。属性写在
 *      gradle.properties 里就没有这个转义问题（`android/` 已被根 .gitignore 排除，
 *      所以写本机绝对路径不会污染仓库；换机器重新跑脚本会重写这一行）。
 *
 * 前置（在装了 Android Studio 的机器上）：
 *   - Node 20+ 与 corepack（界面构建用 `corepack pnpm --filter @ash/android-app build`）
 *   - JDK 17
 *   - Android SDK（Platform 34 / Build-Tools 34）
 *   - 环境变量 ANDROID_HOME / ANDROID_SDK_ROOT
 *
 * 用法：
 *   node scripts/build-apk.mjs            # 全流程出包（含先构建本地界面）
 *   node scripts/build-apk.mjs --prepare  # 只做备料（构建本地界面 / cap add / 权限补丁 / sync），不跑 Gradle
 *   node scripts/build-apk.mjs --check-java  # 只跑 JDK 探测，确认本机能不能喂饱 Gradle 8.2.x
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, '..');
const repoRoot = resolve(mobileRoot, '../..');
/** 本地界面工程（Vite）：dist/ 就是 capacitor webDir 的内容 */
const androidAppDir = resolve(mobileRoot, '../android-app');
const androidAppDist = join(androidAppDir, 'dist');
const distIndexHtml = join(androidAppDist, 'index.html');
const androidDir = resolve(mobileRoot, 'android');
const manifestFile = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
const gradlePropsFile = join(androidDir, 'gradle.properties');
const capacitorAssetsConfig = join(androidDir, 'app', 'src', 'main', 'assets', 'capacitor.config.json');
const syncedIndexHtml = join(androidDir, 'app', 'src', 'main', 'assets', 'public', 'index.html');

const PREPARE_ONLY = process.argv.includes('--prepare');
const CHECK_JAVA_ONLY = process.argv.includes('--check-java');

// 只看 JDK 就够（不碰 cap、不碰 Gradle）：函数声明会提升，这里可以先调后面定义的 selectJdk17
if (CHECK_JAVA_ONLY) {
  selectJdk17();
  console.log('\n✔ --check-java：JDK 17 可用，可以出包（本次没有跑 cap / Gradle）');
  process.exit(0);
}

/**
 * 依次执行命令；失败即停并给出人话提示。
 *
 * Windows 上的坑（本机踩过一次才写成这样）：
 *  - `spawnSync(cmd, args, {shell:true})` 只是**拼接**参数不转义，
 *    JDK/SDK 路径里带空格（`C:\Program Files\Java\…`）就会被 cmd.exe 切成两截；
 *    而 `shell:false` 又跑不了 `gradlew.bat` / `npx.cmd`（它们必须是 cmd.exe 的批处理）。
 *  - 所以：自己拼一条带引号的命令行，交给 `cmd.exe /d /s /c "<整条>"`，
 *    空格路径与 `-Dorg.gradle.java.home=C:\Program Files\…` 都能原样送达。
 */
function run(label, command, args, cwd, options = {}) {
  const quote = (s) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  console.log(`\n▶ ${label}`);
  console.log(`  $ ${[command, ...args].map(quote).join(' ')}`);

  const isWin = process.platform === 'win32';
  const child = isWin
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', [quote(command), ...args.map(quote)].join(' ')], {
        cwd,
        stdio: options.capture ? 'pipe' : 'inherit',
        encoding: 'utf8',
        env: options.env ? { ...process.env, ...options.env } : process.env,
      })
    : spawnSync(command, args, {
        cwd,
        stdio: options.capture ? 'pipe' : 'inherit',
        encoding: 'utf8',
        env: options.env ? { ...process.env, ...options.env } : process.env,
      });

  if (child.status !== 0) {
    if (options.capture) console.error(`${child.stdout || ''}${child.stderr || ''}`);
    if (child.error) console.error(child.error.message);
    console.error(`\n✖ 「${label}」失败，退出码 ${child.status}`);
    process.exit(child.status ?? 1);
  }
  if (options.capture) return `${child.stdout || ''}${child.stderr || ''}`;
  return '';
}

function die(lines) {
  console.error(`\n✖ ${lines.join('\n')}`);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* 0. 构建模式：唯一「本地打包」（方案 B）                               */
/* ------------------------------------------------------------------ */

console.log('═'.repeat(72));
console.log('Android 出包 · 方案 B（本地打包，界面随 APK，不依赖网址）');
console.log('═'.repeat(72));
console.log('  界面来源        : apps/android-app/dist（Vite 产物，cap sync 拷进 APK）');
console.log('  远程地址        : 不需要（ASH_SERVER_URL 不再参与出包；旧 server.url 远程壳已淘汰）');
console.log('  本地资源 origin : https://localhost（androidScheme=https）');

/* ------------------------------------------------------------------ */
/* 1. 先构建本地界面（Vite → apps/android-app/dist）                     */
/* ------------------------------------------------------------------ */

if (!existsSync(join(androidAppDir, 'package.json'))) {
  die([`找不到本地界面工程：${join(androidAppDir, 'package.json')}`, '  它应该随源码提交（apps/android-app）。']);
}
// 本机 pnpm 不在 PATH，统一走 corepack（实测 `corepack pnpm --version` = 9.15.0）。
// 界面必须**先构建**：webDir 直接指向 dist/，不构建的话 cap sync 会拷到空目录/旧产物。
run('构建本地界面（@ash/android-app · vite build）', 'corepack', ['pnpm', '--filter', '@ash/android-app', 'build'], repoRoot);

if (!existsSync(distIndexHtml)) {
  die([
    `构建后没有本地界面产物：${distIndexHtml}`,
    '  上面 vite build 真的成功了吗？apps/android-app 的 vite 配置 outDir 必须是 dist。',
    '  可手工复现：corepack pnpm --filter @ash/android-app build，再重跑本脚本。',
  ]);
}
const distIndexText = readFileSync(distIndexHtml, 'utf8');
console.log(`\n▶ 本地界面产物：${distIndexHtml}（index.html ${distIndexText.length} 字符）`);
console.log('  ↳ 本地打包模式：界面来自 apps/android-app/dist，不依赖任何网址');

/* ------------------------------------------------------------------ */
/* 2. 生成 Android 平台工程（首次；android/ 被 .gitignore 排除，必须现生成）*/
/* ------------------------------------------------------------------ */

if (!existsSync(androidDir)) {
  run('生成 Android 平台工程（首次）', 'npx', ['cap', 'add', 'android'], mobileRoot);
} else {
  console.log('\n▶ android/ 已存在，跳过 cap add');
}

/* ------------------------------------------------------------------ */
/* 3. 平台工程补丁：BLE / 存储权限 + JDK 说明（幂等，每次出包都跑）       */
/* ------------------------------------------------------------------ */

// 说明：android/ 是构建产物（.gitignore 排除），手工改的权限会在下次 cap add 后丢失，
// 所以权限写在这里由脚本每次重新打上。改口径请改这个数组，不要只改 android/。
//
// 数组名沿用历史上的 BLE_PERMISSIONS（别处文档按这个名字引用）；现在除了蓝牙，
// 也放「写手机公共目录」所需的存储权限，见下面 MANAGE_EXTERNAL_STORAGE 那段注释。
const BLE_PERMISSIONS = [
  // Android 12（API 31）之前的老口径，maxSdkVersion 卡到 30
  '<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
  '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
  // Android 12+：扫描/连接分开授权；手环心率是标准服务，不靠蓝牙定位，故断言 neverForLocation
  '<uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" tools:targetApi="s" />',
  '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" tools:targetApi="s" />',
  /*
   * 🔴 定位权限：**必须保留，不能 remove**（2026-10-23 真机验证后改）
   *
   * 之前这里是 `tools:node="remove"`，理由是"已经断言了 neverForLocation，
   * 就不该再要定位权限"。这个推理在真机上是**错的**：
   *
   * 插件 `@capacitor-community/bluetooth-le` 在 `requestDevice()`（扫描选设备）
   * 之前会检查清单里是否声明了 ACCESS_FINE_LOCATION，缺了就直接抛：
   *
   *   连接手环失败：Missing the following permissions in AndroidManifest.xml:
   *   android.permission.ACCESS_FINE_LOCATION
   *
   * 即使设备是 Android 13、即使 BLUETOOTH_SCAN 带了 neverForLocation，
   * 插件这个检查依然照做 —— 它是"清单里有没有"的静态检查，不是运行时权限判断。
   * 浏览器预览和单元测试都碰不到这条路径，所以只有真机能发现。
   *
   * 保留声明 ≠ 真的去申请定位：BLUETOOTH_SCAN 的 neverForLocation 已经说明
   * 扫描结果不用于定位，系统不会因此要求用户开定位服务。
   */
  '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
  '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
  // 手机 POST 到局域网 web
  '<uses-permission android:name="android.permission.INTERNET" />',
  '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
  // 「所有文件访问权限」：一键测试结束要把报告写进手机公共目录 `手机存储/酒店/测试数据/`。
  // 实现用的是 Capacitor Filesystem 的 Directory.ExternalStorage（= /storage/emulated/0），
  // 相对它拼 saveDir=`酒店/测试数据`（本地界面在 apps/android-app，报告落盘逻辑同源）。
  // Android 11（API 30）起写公共目录必须持有 MANAGE_EXTERNAL_STORAGE，否则写入会被系统拒绝。
  // 注意：这是**系统设置里手动开**的特殊权限（设置→应用→运动健康→所有文件访问权限），
  // App 内无法弹窗申请（Capacitor 没有对应 API），所以授权引导写在
  // docs/手环APK测试指南.md「所有文件访问权限」一节；不授权时测试照跑，只是报告存不进手机。
  // tools:ignore="ScopedStorage" 只是压掉 lint 对「用全盘权限」的提醒，不改变运行时行为。
  // targetSdk 34 下**不要**加 requestLegacyExternalStorage（它对 API 30+ 无效，属误导）。
  '<uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" tools:ignore="ScopedStorage" />',
  // 前台服务（FOREGROUND_SERVICE / FOREGROUND_SERVICE_CONNECTED_DEVICE）**故意没声明**：
  // M1 的中继只在 App 前台跑（WebView 里订阅 0x2A37），没有对应的 Service 实现，
  // 光要权限是悬空声明。要做后台采集时，连同 <service android:foregroundServiceType="connectedDevice">
  // 一起加，别只加权限。
];

/**
 * 给 @capacitor-community/bluetooth-le 打本地补丁（幂等）。
 *
 * ## 为什么必须打
 * 插件 6.1.0 的 Device.kt 把 `resolve("connect")` 写在 `onMtuChanged` 里，
 * 也就是**连接是否成功取决于 MTU 请求有没有回调**。手环 11 对 `requestMtu(512)`
 * 不回（或极慢），于是即使 GATT 已就绪，connect() 也会挂到 20s 超时，
 * 然后插件在 setConnectionTimeout 里主动 `gatt.disconnect()` 把链路断掉。
 * 表现：**每次都报 Connection timeout，但链路其实早就通了**。
 *
 * 对照组：AstroBox 用原生 API，`STATE_CONNECTED` + 服务发现成功就算连上，
 * MTU 失败完全不影响 —— 这就是它能连、我们不能连的唯一实质差异。
 *
 * ## 改法
 * 服务发现成功 → 立刻 resolve("connect")；MTU 仍然照常请求，但只用于优化分片大小，
 * 不再作为连接成败的判据。
 *
 * `node_modules` 会被 pnpm 重装覆盖，所以补丁放在出包脚本里每次重新打（幂等）。
 */
function patchBlePluginConnect() {
  const rel =
    'node_modules/.pnpm/@capacitor-community+bluetooth-le@6.1.0_@capacitor+core@6.2.2/' +
    'node_modules/@capacitor-community/bluetooth-le/android/src/main/java/' +
    'com/capacitorjs/community/plugins/bluetoothle/Device.kt';
  const file = resolve(repoRoot, rel);
  if (!existsSync(file)) {
    console.log('  · 跳过 BLE 插件补丁（找不到 Device.kt，路径可能随版本变化）');
    return;
  }
  let src = readFileSync(file, 'utf8');

  // 判定"已打过补丁"的可靠依据：onServicesDiscovered 里出现了 resolve("connect")
  const patchedMark = '服务发现成功即视为连接成功';
  if (src.includes(patchedMark)) {
    console.log('  · BLE 插件补丁已存在');
    return;
  }

  // ---- 1) 服务发现成功后立刻 resolve("connect") ----
  // 原始结构（6.1.0）：
  //     if (connectCallOngoing()) {
  //         // Try requesting a larger MTU. Maximally supported MTU will be selected.
  //         requestMtu(REQUEST_MTU)
  //     }
  const beforeDiscover = /( {16}if \(connectCallOngoing\(\)\) \{\n) {20}\/\/ Try requesting a larger MTU[^\n]*\n {20}requestMtu\(REQUEST_MTU\)\n( {16}\})/;
  const afterDiscover =
    '$1                    // ' + patchedMark + '（本地补丁：不再依赖 MTU 回调）\n' +
    '                    resolve("connect", "Connected.")\n' +
    '                    requestMtu(REQUEST_MTU)\n' +
    '$2';

  if (!beforeDiscover.test(src)) {
    console.log('  · BLE 插件补丁跳过（onServicesDiscovered 结构与预期不符，需人工核对）');
    return;
  }
  src = src.replace(beforeDiscover, afterDiscover);

  // ---- 2) onMtuChanged 里不再无条件 resolve（避免重复 resolve） ----
  const beforeMtu = /( {12}resolve\("connect", "Connected\."\)\n)( {8}\})/;
  const afterMtu =
    '            // ' + patchedMark + '：连接已在服务发现时 resolve，这里不再重复\n' +
    '            if (connectCallOngoing()) {\n' +
    '                resolve("connect", "Connected (mtu callback).")\n' +
    '            }\n' +
    '$2';
  if (beforeMtu.test(src)) src = src.replace(beforeMtu, afterMtu);

  writeFileSync(file, src);
  console.log('  · BLE 插件补丁已打上：' + patchedMark + '（不再依赖 MTU 回调）');
}

function patchManifest() {
  if (!existsSync(manifestFile)) {
    die([`找不到 ${manifestFile}\n  cap add android 没跑成功？先跑：npx cap add android`]);
  }
  let xml = readFileSync(manifestFile, 'utf8');

  // xmlns:tools 是给 tools:node="remove" / tools:targetApi 用的，模板里可能没有
  if (!/xmlns:tools=/.test(xml)) {
    xml = xml.replace(/<manifest\b/, '<manifest xmlns:tools="http://schemas.android.com/tools"');
    console.log('  · 补上 xmlns:tools 声明');
  }

  /*
   * 清理历史遗留的「移除定位权限」语句。
   *
   * 老版本的 BLE_PERMISSIONS 里对 ACCESS_FINE_LOCATION / ACCESS_COARSE_LOCATION
   * 写过 `tools:node="remove"`。现在改成保留声明了，但**光加新行不够** ——
   * 旧行还在的话，manifest merger 里 `remove` 指令仍然生效，
   * 清单里等于还是没有这两个权限，插件继续报 Missing permission。
   *
   * 所以这里显式把带 tools:node="remove" 的同名权限行删掉，
   * 让升级过的平台工程也能自愈（新工程本来就没有，删不到就是空操作）。
   */
  const staleRemove = /^[ \t]*<uses-permission[^>]*ACCESS_(?:FINE|COARSE)_LOCATION[^>]*tools:node="remove"[^>]*\/>[ \t]*\r?\n?/gm;
  const staleCount = (xml.match(staleRemove) || []).length;
  if (staleCount > 0) {
    xml = xml.replace(staleRemove, '');
    console.log(`  · 清掉 ${staleCount} 条历史 tools:node="remove" 定位权限`);
  }

  const missing = BLE_PERMISSIONS.filter((line) => !xml.includes(line));
  if (missing.length === 0) {
    if (staleCount > 0) writeFileSync(manifestFile, xml);
    else console.log('  · AndroidManifest 权限已就位，跳过');
    return;
  }
  const block = `\n    <!-- ==== 应用权限（BLE / 测试报告落盘）· 由 scripts/build-apk.mjs 幂等写入 ====
         手改 android/ 不持久（该目录被 .gitignore 排除），要改请改 build-apk.mjs 的 BLE_PERMISSIONS -->
${missing.map((line) => `    ${line}`).join('\n')}\n`;

  const anchor = /<application\b/.exec(xml);
  if (!anchor) die([`AndroidManifest 里找不到 <application>，不敢自动改：${manifestFile}`]);
  const at = anchor.index;
  xml = `${xml.slice(0, at)}${block}    ${xml.slice(at)}`;
  writeFileSync(manifestFile, xml);
  console.log(`  · 写入 ${missing.length} 条权限到 AndroidManifest.xml`);
}

/**
 * 允许明文 HTTP —— 让 App 能往局域网里的电脑 POST 数据。
 *
 * ## 为什么必须加（2026-10-23 真机验证）
 * App 要把数据传到用户自己电脑上的服务（`http://192.168.x.x:3500`）。
 * Android 9（API 28）起**默认禁止明文流量**，本项目 targetSdk=34，
 * 于是这类请求会被系统直接拒绝 —— 表现是"同步失败"，日志里只有一句含糊的
 * 网络错误，完全看不出是被平台策略拦的。
 *
 * 自己的局域网、自己的电脑、健康数据 POST 到本机服务：
 * 上 TLS 的成本（自签证书、手机要装信任链）远高于收益，所以这里显式放开。
 *
 * 注意与 CORS 是**两件不同的事**：
 *   - CORS 是浏览器同源策略（`src/middleware.ts` 里加响应头解决）
 *   - 明文流量是 Android 平台策略（这里加 manifest 属性解决）
 * 两个缺任何一个，App 都传不出数据，而且报错信息都不指向真正原因。
 */
function patchCleartextTraffic() {
  if (!existsSync(manifestFile)) return;
  let xml = readFileSync(manifestFile, 'utf8');

  if (/android:usesCleartextTraffic=/.test(xml)) {
    // 已经声明过：确保是 true（别被别的工具写成 false）
    const fixed = xml.replace(
      /android:usesCleartextTraffic="[^"]*"/,
      'android:usesCleartextTraffic="true"',
    );
    if (fixed !== xml) {
      writeFileSync(manifestFile, fixed);
      console.log('  · usesCleartextTraffic 已被改正为 true');
    } else {
      console.log('  · usesCleartextTraffic 已就位，跳过');
    }
    return;
  }

  // 注入到 <application 标签里
  const appTag = /<application\b[^>]*>/.exec(xml);
  if (!appTag) {
    console.warn('  · 找不到 <application> 标签，跳过 usesCleartextTraffic');
    return;
  }
  const tag = appTag[0];
  const newTag = tag.replace(/<application\b/, '<application\n        android:usesCleartextTraffic="true"');
  xml = xml.slice(0, appTag.index) + newTag + xml.slice(appTag.index + tag.length);
  writeFileSync(manifestFile, xml);
  console.log('  · 已允许明文 HTTP（android:usesCleartextTraffic="true"）');
}
const GRADLE_JDK_NOTE = `
# ---------------------------------------------------------------------------
# JDK 口径：Capacitor 6 生成的工程带的是 Gradle 8.2.x。
#
# 生效的 org.gradle.java.home= 由 scripts/build-apk.mjs 在每次出包前写进来
# （它先探测本机哪个 JDK 的主版本是 17，再落这一行）。所以：
#   · 命令行出包：什么都不用管，重跑脚本即可，路径会跟着机器走；
#   · 在 Android Studio 里手工点 Build：下面那行是脚本上次写的，值对不对自己看；
#   · 手工跑 gradlew：先 $env:JAVA_HOME 指到 JDK 17。
# 不要改成用 -Dorg.gradle.java.home 传参——Windows 的 cmd 会在空格处切断，见脚本头注释。
# ---------------------------------------------------------------------------
`;

/**
 * 把探测到的 JDK 17 写成 gradle.properties 里的生效属性。
 * 单独一步（不在 patchGradleProperties 里做），因为那会儿还没探测 JDK。
 */
function ensureJavaHomeProperty(jdkHome) {
  if (!existsSync(gradlePropsFile)) {
    console.warn(`  · 找不到 ${gradlePropsFile}，跳过 org.gradle.java.home`);
    return;
  }
  // properties 文件里反斜杠是转义符，必须写成两个
  const wanted = `org.gradle.java.home=${jdkHome.replace(/\\/g, '\\\\')}`;
  const txt = readFileSync(gradlePropsFile, 'utf8');
  const current = /^\s*org\.gradle\.java\.home=(.*)$/m.exec(txt)?.[1]?.trim();
  if (current === wanted.split('=').slice(1).join('=')) {
    console.log('  · org.gradle.java.home 已指向探测到的 JDK 17，跳过');
    return;
  }
  const next = /^\s*org\.gradle\.java\.home=/m.test(txt)
    ? txt.replace(/^\s*org\.gradle\.java\.home=.*$/m, wanted)
    : `${txt.replace(/\s*$/, '')}\n${wanted}\n`;
  writeFileSync(gradlePropsFile, next);
  console.log(`  · 写入生效属性：${wanted}`);
}

const GRADLE_PATH_NOTE = `
# ---------------------------------------------------------------------------
# 本仓库放在中文目录下（…\\软件\\ai-sports-health\\…），AGP 见到非 ASCII 路径会直接
# 拒绝评估 :app：「Your project path contains non-ASCII characters」。
#
# 下面这行只是关掉 AGP 的**检查**，不等于路径问题消失：如果后面 aapt2 / dex /
# native 步骤冒出乱码路径的错，别指望它，把仓库挪到纯 ASCII 路径才是根治。
android.overridePathCheck=true
# ---------------------------------------------------------------------------
`;

function patchGradleProperties() {
  if (!existsSync(gradlePropsFile)) {
    console.warn(`  · 找不到 ${gradlePropsFile}，跳过 gradle.properties 补丁`);
    return;
  }
  let txt = readFileSync(gradlePropsFile, 'utf8');
  let changed = false;

  if (!txt.includes('android.overridePathCheck')) {
    txt = `${txt.replace(/\s*$/, '')}\n${GRADLE_PATH_NOTE}\n`;
    changed = true;
    console.log('  · 写入 android.overridePathCheck=true（AGP 拒绝非 ASCII 路径）');
  }

  if (!txt.includes('JDK 口径')) {
    txt = `${txt.replace(/\s*$/, '')}\n${GRADLE_JDK_NOTE}\n`;
    changed = true;
    console.log('  · 追加 JDK 口径说明到 gradle.properties');
  }

  if (changed) writeFileSync(gradlePropsFile, txt);
  else console.log('  · gradle.properties 补丁已就位，跳过');
}

/**
 * Android SDK 定位：Gradle 只认 `ANDROID_HOME`/`ANDROID_SDK_ROOT` 或 `android/local.properties` 的 sdk.dir。
 * local.properties 是本机文件（Capacitor 模板已把它 gitignore），所以脚本可以代填，但绝不瞎猜：
 * 只有当环境变量真给了一个**看起来像 SDK**（里面有 platforms/）的目录时才写。
 */
function patchLocalProperties() {
  const localProps = join(androidDir, 'local.properties');
  const looksLikeSdk = (dir) => !!dir && existsSync(join(dir, 'platforms'));
  const declared = (() => {
    try {
      return /^\s*sdk\.dir=(.+)$/m.exec(readFileSync(localProps, 'utf8'))?.[1]?.trim();
    } catch {
      return undefined;
    }
  })();
  const envSdk = (process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '').trim();

  if (declared && looksLikeSdk(declared.replace(/\\\\/g, '\\'))) {
    console.log(`  · local.properties 已指向 SDK：${declared}`);
    return;
  }
  if (looksLikeSdk(envSdk)) {
    writeFileSync(localProps, `## 由 scripts/build-apk.mjs 写入（本机文件，不要提交）\nsdk.dir=${envSdk.replace(/\\/g, '\\\\')}\n`);
    console.log(`  · 用 ANDROID_HOME 写 local.properties：${envSdk}`);
    return;
  }
  console.warn(
    [
      '  · ⚠ 没找到可用的 Android SDK（既没有带 platforms/ 的 ANDROID_HOME，local.properties 也没指对）。',
      '    Gradle 会在配置阶段报 "SDK location not found"。装法：',
      '      Android Studio → Settings → Languages & Frameworks → Android SDK →',
      '      勾 Android 14 (API 34) Platform + Build-Tools，然后 set ANDROID_HOME=<SDK 路径> 再重跑。',
    ].join('\n'),
  );
}

console.log('\n▶ 给 Android 工程打补丁（BLE 权限 / 明文 HTTP / JDK 说明 / SDK 定位）');
patchBlePluginConnect();
patchManifest();
patchCleartextTraffic();
patchGradleProperties();
patchLocalProperties();

/* ------------------------------------------------------------------ */
/* 4. 同步本地界面 + 插件到 Android 工程                                */
/* ------------------------------------------------------------------ */

run('同步本地界面与插件（cap sync）', 'npx', ['cap', 'sync', 'android'], mobileRoot);

// 4a. 本地 bundle 真的进了 android assets/public —— 这是「装完不用 PC 就能打开」的静态证据
if (!existsSync(syncedIndexHtml)) {
  die([
    `cap sync 后找不到本地界面入口：${syncedIndexHtml}`,
    '  检查 capacitor.config.ts 的 webDir 是否指向 ../android-app/dist，以及第 1 步是否真的产出了 dist/index.html。',
  ]);
}
const syncedIndexText = readFileSync(syncedIndexHtml, 'utf8');
if (!/(?:\.\/|\/)assets\//.test(syncedIndexText)) {
  die([
    `进包的 index.html 里没有 assets/ 引用：${syncedIndexHtml}`,
    '  这不像 Vite 产物（可能 sync 到了空目录/旧占位页）。先重跑 vite build 再 sync。',
    `  实际内容前 200 字符：${syncedIndexText.slice(0, 200)}`,
  ]);
}
console.log(`\n✔ 本地界面已随 cap sync 进包：${syncedIndexHtml}`);
console.log('  ↳ 本地打包模式：界面来自 apps/android-app/dist，不依赖任何网址');

// 4b. 包内 capacitor.config.json 必须**没有** server.url / errorPath（否则又变回远程壳/诊断页）
if (!existsSync(capacitorAssetsConfig)) {
  die([`cap sync 后找不到 ${capacitorAssetsConfig} —— 壳配置没写进包，检查 cap sync 是否成功。`]);
}
const baked = JSON.parse(readFileSync(capacitorAssetsConfig, 'utf8'));
if (baked?.server?.url) {
  die([
    `capacitor.config.json 里仍有 server.url = ${baked.server.url} —— 这会把界面换回远程加载（方案 B 不允许）。`,
    '  检查 apps/mobile/capacitor.config.ts 是否还从 ASH_SERVER_URL 拼 server.url；本地打包模式不读取它。',
  ]);
}
if (baked?.server?.errorPath) {
  die([`capacitor.config.json 里仍有 server.errorPath = ${baked.server.errorPath} —— 本地打包不需要诊断页，删掉它。`]);
}
console.log('✔ 壳配置核对：无 server.url / 无 server.errorPath（纯本地资源加载）');

// 4c. 插件注册：BLE 与 Filesystem 都必须有
const pluginsAsset = join(androidDir, 'app', 'src', 'main', 'assets', 'capacitor.plugins.json');
if (!existsSync(pluginsAsset)) die([`找不到插件注册表：${pluginsAsset}（cap sync 没成功？）`]);
const pluginList = JSON.parse(readFileSync(pluginsAsset, 'utf8'));
console.log('✔ 已注册的原生插件（cap sync 自动写进 capacitor.plugins.json）：');
for (const p of pluginList) console.log(`    · ${p.pkg ?? '?'} → ${p.classpath ?? '?'}`);
const pkgNames = pluginList.map((p) => String(p.pkg ?? ''));
if (!pkgNames.some((p) => p.includes('bluetooth-le'))) {
  die(['@capacitor-community/bluetooth-le 没有出现在插件注册表里 —— BLE 会在运行时报"插件不存在"。', '  先确认 apps/mobile/package.json 装了它，再重跑 npx cap sync android。']);
}
if (!pkgNames.some((p) => p.includes('filesystem'))) {
  die(['@capacitor/filesystem 没有出现在插件注册表里 —— 报告保存到手机 / 文件读写会失败。', '  先确认 apps/mobile/package.json 装了它，再重跑 npx cap sync android。']);
}

// 4d. 权限补丁确实落在 AndroidManifest.xml（cap sync 不会覆盖它，这里兜底核对）
if (!readFileSync(manifestFile, 'utf8').includes('android.permission.MANAGE_EXTERNAL_STORAGE')) {
  die([
    `AndroidManifest.xml 里没有 MANAGE_EXTERNAL_STORAGE：${manifestFile}`,
    '  权限补丁没生效，报告写不进手机公共目录。检查第 3 步 patchManifest 的输出。',
  ]);
}
console.log('✔ 权限核对：MANAGE_EXTERNAL_STORAGE 在 AndroidManifest.xml 里');

if (PREPARE_ONLY) {
  console.log('\n✔ --prepare 完成（本地界面已构建并 cap sync，没跑 Gradle）。接下来：node scripts/build-apk.mjs 出 APK');
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/* 5. JDK 校验：只认 17，别的版本拒绝，不"先跑跑看"                      */
/* ------------------------------------------------------------------ */

function javaExe(home) {
  return join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
}

/** 跑 java -version 取主版本号；拿不到返回 null（**不能用 shell:true**，带空格的 JDK 路径会被切开） */
function javaMajor(exe) {
  if (exe !== 'java' && !existsSync(exe)) return null;
  const out = spawnSync(exe, ['-version'], { encoding: 'utf8' });
  if (out.status !== 0) return null;
  const text = `${out.stdout || ''}${out.stderr || ''}`;
  // 形如：openjdk version "17.0.3" / "1.8.0_411"（8 的主号藏在 1.x 里）
  const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return null;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

/** 候选 JDK 目录：显式指定 → JAVA_HOME → PATH 上的 java → 常见安装位置里的 jdk-17* / Android Studio 的 jbr */
function javaCandidates() {
  const list = [];
  if (process.env.ASH_JDK17_HOME) list.push(['ASH_JDK17_HOME', process.env.ASH_JDK17_HOME]);
  if (process.env.JAVA_HOME) list.push(['JAVA_HOME', process.env.JAVA_HOME]);
  list.push(['PATH', 'java']);

  // 父目录：在里面找 jdk-17* （这些目录本身不是 JAVA_HOME）
  const scanDirs = [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Microsoft\\jdk-17',
    join(process.env.LOCALAPPDATA ?? '', 'Programs\\Android Studio'),
  ];
  for (const base of scanDirs) {
    if (!base || !existsSync(base)) continue;
    for (const entry of safeReaddir(base)) {
      if (/^(jdk|openjdk)[-_]?17/i.test(entry)) list.push([`扫描 ${base}`, join(base, entry)]);
    }
  }

  // 直接的 JAVA_HOME 候选：Android Studio 自带 JBR（版本随 AS 版本变，17/21 都可能，靠探测判断）
  for (const jbr of [
    'C:\\Program Files\\Android\\Android Studio\\jbr',
    join(process.env.LOCALAPPDATA ?? '', 'Programs\\Android Studio\\jbr'),
  ]) {
    if (jbr && existsSync(jbr)) list.push(['Android Studio JBR', jbr]);
  }

  return list;
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** 逐个探测候选 JDK，锁定 Java 17；找不到就拒绝（不"先跑跑看"） */
function selectJdk17() {
  let resolved = null;
  const seen = new Set();
  console.log('\n▶ 探测 JDK（Capacitor 6 生成的工程 = Gradle 8.2.1 + AGP 8.2.1，只认 Java 17）');
  console.log(`  当前 JAVA_HOME = ${process.env.JAVA_HOME ?? '（未设置）'}，PATH 上的 java 见下表`);
  for (const [source, home] of javaCandidates()) {
    const exe = home === 'java' ? 'java' : javaExe(home);
    if (seen.has(String(exe))) continue;
    seen.add(String(exe));
    const major = javaMajor(exe);
    console.log(`  · ${source.padEnd(22)} ${home}  → ${major === null ? '跑不起来' : `Java ${major}`}${major === 17 ? '  ← 采用' : ''}`);
    if (major === 17 && !resolved) resolved = { home, exe, source };
  }

  if (!resolved) {
    die([
      '没有可用的 JDK 17 —— Gradle 8.2.x 在 JDK 21 下配置阶段就会失败，所以脚本拒绝继续。',
      '',
      '怎么办（任选其一）：',
      '  1. 显式指定已有的 17：ASH_JDK17_HOME="C:\\Program Files\\Java\\jdk-17.0.3"（cmd 用 set，PowerShell 用 $env:，bash 用 export）',
      '  2. 把 JAVA_HOME 指向 JDK 17 再跑本脚本',
      '  3. 用 Android Studio 自带的 JBR：ASH_JDK17_HOME=<Android Studio 安装目录>\\jbr（得先确认它是 17）',
      '  4. 装一个 JDK 17（Temurin / Zulu 都行）',
      '',
      '只想复核探测结果：node scripts/build-apk.mjs --check-java',
    ]);
  }

  console.log(`\n✔ 使用 JDK 17：${resolved.home}（来源 ${resolved.source}）`);
  return resolved;
}

if (CHECK_JAVA_ONLY) {
  selectJdk17();
  console.log('\n✔ --check-java：JDK 17 可用，可以出包（没跑 cap / Gradle）');
  process.exit(0);
}

const jdk = selectJdk17();

/* ------------------------------------------------------------------ */
/* 6. 出 debug APK                                                     */
/* ------------------------------------------------------------------ */

const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
// JDK 走 gradle.properties 里的属性，不走命令行 —— cmd.exe 会在路径空格处切断 -D 参数
ensureJavaHomeProperty(jdk.home);
run('构建 debug APK（gradle assembleDebug）', gradlew, ['assembleDebug'], androidDir, {
  env: { JAVA_HOME: jdk.home },
});

console.log(
  [
    '\n✔ 完成。本地打包模式：界面来自 apps/android-app/dist，不依赖任何网址。',
    '    debug APK 路径：',
    '    apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk',
    '  安装到手机：',
    '    adb install -r android/app/build/outputs/apk/debug/app-debug.apk',
    '  装完检查（vivo/OriginOS，真机必做）：',
    '    · 允许「附近设备/蓝牙」权限 + 「所有文件访问权限」（报告存手机用）；',
    '    · 自启动 / 后台耗电无限制 / 最近任务锁定，否则后台 BLE 会被系统杀掉（不是 App 的 bug）。',
    '  正式包（需签名）：gradlew assembleRelease，签名配置见 README「正式包签名」。',
  ].join('\n'),
);
