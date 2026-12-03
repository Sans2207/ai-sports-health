/**
 * Capacitor 壳配置（规格 §3.8：Android 用 Capacitor 打包 APK，不做 iOS；鸿蒙后续走 WebView 壳）
 *
 * ## 当前产品形态：**本地打包**（方案 B，2026-10-17 用户选定）
 *
 *  - 界面来自 `apps/android-app/dist`（Vite 产物），由 `cap sync` 拷进 APK 的
 *    `assets/public/` 本地资源目录；WebView 加载 `https://localhost`（androidScheme），
 *    **不依赖任何网址 / 不需要 PC 开着 web 服务**。
 *  - 之前「`server.url` 远程加载 PC 上的 apps/web」的形态已淘汰（那是桌面诊断台/过渡壳）。
 *    `ASH_SERVER_URL`（scripts/cap-env.cjs）**不再参与出包**，只留作历史与以后可选的
 *    「自托管后端地址」参考；本文件也不再读取它。
 *  - `webDir` 只能指向 `apps/android-app/dist`；`cap sync` 前必须先 `vite build` 出 dist，
 *    否则 sync 会把空目录抽干（出包脚本 build-apk.mjs 会强制先构建并检查 dist/index.html）。
 *
 * ## 以后要接远端后端怎么办
 *
 * 不走 `server.url`（那会把整个界面也换成服务器渲染），而是界面仍打包在本地、
 * 通过 `fetch(数据服务器地址)` 调 API。allowNavigation 已预留局域网 host 白名单，
 * 需要时在应用设置里填「数据服务器地址」即可（M2 设计）。
 */

import type { CapacitorConfig } from '@capacitor/cli';

/** 允许 WebView 内跳转/请求的域名（本地资产 origin 之外，留给以后可选的自托管后端） */
const allowedHosts = ['localhost', '127.0.0.1', '192.168.*', '10.*'];

const config: CapacitorConfig = {
  // appId 采用反向域名（装到手机后不可随意更改，改则视为新应用）
  appId: 'app.ash.sportshealth',
  appName: '运动健康',

  // webDir：本地界面产物（相对 apps/mobile）。cap sync 会把它整包拷进 android assets/public。
  // 注意：这里没有 server.url —— 壳只加载本地资源，断网也能打开界面。
  webDir: '../android-app/dist',

  server: {
    // Android 上 WebView 的 origin 协议；用 https 才能用安全存储等（本地资产 origin 稳定在 https://localhost）
    androidScheme: 'https',
    // 允许明文 http（以后可选连局域网自托管后端时必须；本地界面本身不依赖网络）
    cleartext: true,
    // 允许壳内跳转的域名白名单（自托管 IP/域名写这里，避免被 Capacitor 拦成外部浏览器）
    allowNavigation: allowedHosts,
  },

  android: {
    // 以后若界面请求 http 自托管后端，需要允许混合内容（本地资产是 https://localhost）
    allowMixedContent: true,
    // 与 Web 端一致的浅色背景，避免冷启动白闪（令牌 --c-canvas）
    backgroundColor: '#F4F6F8',
  },

  // 原生能力插件（相机 / 文件 / 偏好 / 推送 / BLE）；能力开关按需收敛，不用的不装。
  // @capacitor-community/bluetooth-le 由 `cap sync` 写进 android/app/src/main/assets/capacitor.plugins.json
  // 自动注册，这里**不需要**手工登记；BLE 也没有必填配置项（权限在代码里申请）。
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
