import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 本地界面 App（方案 B 的 M1）：把 `apps/web` 里已经做好的手环/一键测试卡片
 * 原样复用进来，打成本地静态产物（Capacitor 的 webDir 指到 dist），
 * 打开秒开、不依赖 PC 网址。
 *
 * 复用的关键：
 *  - `@` → `apps/web/src`：web 卡片里的 `@/lib/...` / `@/features/...` 按原路径解析；
 *  - `next/link` → 本地 shim（本 App 没有路由，遇到也不崩）；
 *  - `@capacitor/filesystem` 只在 web 里动态 import，但依赖声明在 android-app，
 *    从 `apps/web` 出发解析不到 → 用 import.meta.resolve 指到本 App 安装的那份；
 *  - `react` / `react-dom` / `@capacitor/core` dedupe：避免 web 与 App 各打一份
 *    React（两份 React 会导致 Invalid hook call）或两份 Capacitor 单例。
 */
const webSrc = fileURLToPath(new URL('../web/src', import.meta.url));
const nextLinkShim = fileURLToPath(new URL('./src/shims/next-link.tsx', import.meta.url));
const nextDynamicShim = fileURLToPath(new URL('./src/shims/next-dynamic.tsx', import.meta.url));
const nextNavigationShim = fileURLToPath(new URL('./src/lib/next-navigation.ts', import.meta.url));
const nodeZlibShim = fileURLToPath(new URL('./src/shims/node-zlib.ts', import.meta.url));
const nodeCryptoShim = fileURLToPath(new URL('./src/shims/node-crypto.ts', import.meta.url));
const ashAiClient = fileURLToPath(new URL('./src/lib/ash-ai-client.ts', import.meta.url));
/**
 * `lib/motion/morph` 的本地实现：产品的 `<Morph>` 依赖 Next 的路由集成去调
 * `document.startViewTransition`，这个 hash 路由壳里没有那层集成，直接用会
 * "静默不播"。替身用同一套 CSS 钩子自己实现，由 `lib/router.ts` 的导航驱动。
 */
const motionMorphShim = fileURLToPath(new URL('./src/shims/motion-morph.tsx', import.meta.url));
const capacitorFilesystem = fileURLToPath(import.meta.resolve('@capacitor/filesystem'));

/**
 * 复用 web 卡片时，`phone-relay-card.tsx` 的「上报地址」输入框里有一个**示例 placeholder IP**
 * （`http://192.168.1.5:3100`）。APK 产物里不允许出现任何具体局域网后端地址，
 * 但 web 源码是共用的、不能为了本 App 去改。这里在构建期只替换这一个字符串，
 * 换成不会误导的占位文案——web 源码零改动，产物里也没有 `192.168.x.x`。
 */
function stripHardcodedBackendIp(): Plugin {
  return {
    name: 'ash-strip-hardcoded-backend-ip',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('/web/src/')) return null;
      if (!/192\.168\.\d+\.\d+/.test(code)) return null;
      return {
        code: code.replace(/https?:\/\/192\.168\.\d+\.\d+(?::\d+)?/g, 'http://<PC 局域网 IP>:3100'),
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [stripHardcodedBackendIp(), react()],
  // Capacitor 从 file:// 或本地 asset 加载，必须相对路径
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    // protobufjs 等依赖体积较大，统一走默认 warning 阈值即可
    chunkSizeWarningLimit: 1600,
  },
  define: {
    // web 的诊断模块只在导出诊断包时读这一项；本地 App 里没有 Next 的 process
    'process.env.NEXT_PUBLIC_APP_VERSION': JSON.stringify('android-app-1.0.0'),
    /*
     * 3D / 增强效果的**构建期默认值**。
     *
     * `packages/three/src/flag.ts` 的优先级是「用户本地开关 > 构建期环境变量 > 默认关」。
     * 网页端默认关（"增强层绝不能影响记账主链路"），但这是给**手机 App** 用的：
     * 用户明确要求"各种特效、组件、效果一个都不能漏"，而 three.js 本来就打进了 APK，
     * 默认关着等于特效白打包。
     *
     * 所以这里给成 `'1'`：默认开 3D。用户仍然可以在「我的 → 设置 → 增强效果」
     * 里一键关掉（localStorage 优先级更高），低端机走 `detectCapability()` 自动降级。
     */
    'process.env.NEXT_PUBLIC_ENABLE_3D': JSON.stringify('1'),
  },
  resolve: {
    dedupe: ['react', 'react-dom', '@capacitor/core'],
    alias: [
      /*
       * ⚠️ 更具体的别名必须排在 `@/` 前面 —— 数组是**按顺序第一个命中即止**。
       * 踩过一次：morph 的别名写在 `@/` 之后，结果 `@/lib/motion/morph` 先被
       * 通用规则吃掉、解析到 web 的原实现，于是共享元素动画在真机上"静默不播"
       * （`startViewTransition` 调到了，但没有任何元素被命名 → 无从配对）。
       */
      /* 共享元素动画（列表行 → 详情页形变）的本地实现 */
      { find: /^@\/lib\/motion\/morph$/, replacement: motionMorphShim },
      // 只匹配 `@/`，不能写成 `@`（否则会把 `@ash/ui` 之类的包名也改写掉）
      { find: /^@\//, replacement: `${webSrc}/` },
      { find: /^next\/link$/, replacement: nextLinkShim },
      // 产品组件里的路由读写全部换成 hash 路由实现（详见各 shim 的文件头）
      { find: /^next\/navigation$/, replacement: nextNavigationShim },
      { find: /^next\/dynamic$/, replacement: nextDynamicShim },
      /*
       * `@ash/ai` 在客户端只暴露「类型 + 服务商预设常量」，不把服务端的加解密与
       * 工具实现打进 APK（详见 `src/lib/ash-ai-client.ts` 的文件头）。
       */
      { find: /^@ash\/ai$/, replacement: ashAiClient },
      // @ash/core 的 ZIP 读取器依赖 node:zlib；本 App 不用 ZIP/KMZ，占位即可
      { find: /^node:zlib$/, replacement: nodeZlibShim },
      /*
       * 兜底：万一某条漏网的 import 链把 `@ash/ai` 的 crypto.ts 带进依赖图，
       * 让构建**继续可用**而不是直接失败。替身里的函数一调用就抛错，
       * 因为客户端本来就不该做加解密（详见 shim 文件头）。
       */
      { find: /^node:crypto$/, replacement: nodeCryptoShim },
      { find: /^@capacitor\/filesystem$/, replacement: capacitorFilesystem },
    ],
  },
});
