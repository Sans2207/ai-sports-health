import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

/* -------------------------------------------------------------------------
 * 加载仓库根目录的 .env
 *
 * Next.js 只会自动读**应用目录**（apps/web/）下的 .env，而本项目的 .env
 * 统一放在 monorepo 根目录（Turbo 单仓约定，只维护一份）。
 * 这里用 Node 内置的 process.loadEnvFile（20.12+，零依赖）补上这一步，
 * 服务器端代码（Route Handler / Server Component）就能直接读到
 * DATABASE_URL、APP_ENCRYPTION_KEY 等变量。
 *
 * 注意：只有 NEXT_PUBLIC_* 会被内联进客户端 bundle，其余变量不会泄露到浏览器。
 * ---------------------------------------------------------------------- */
const appDir = dirname(fileURLToPath(import.meta.url));
for (const candidate of [
  resolve(appDir, '..', '..', '.env.local'),
  resolve(appDir, '..', '..', '.env'),
  resolve(appDir, '.env.local'),
  resolve(appDir, '.env'),
]) {
  if (!existsSync(candidate)) continue;
  try {
    process.loadEnvFile(candidate);
    console.log(`[next.config] 已加载环境变量：${candidate}`);
  } catch {
    console.warn(`[next.config] 环境变量加载失败（已跳过）：${candidate}`);
  }
}

const nextConfig: NextConfig = {
  reactStrictMode: true,

  /**
   * 关掉开发模式右下角/左下的那枚「N」浮标（Next 自带的 dev indicator）。
   * 它只在 `next dev` 下出现，生产构建本来就没有；关掉只为开发时截图干净。
   * 编译/运行时报错仍会正常提示（见 next 文档 devIndicators）。
   */
  devIndicators: false,

  /**
   * 构建输出目录（默认 .next）。
   *
   * 支持用环境变量覆盖的原因有两个，都是实际踩过的：
   *  ① **并行构建**：同一份代码同时跑「生产构建」与「开发服务器」时，
   *     两者会争抢 .next（互相删除对方的产物），分开目录即可各自安好；
   *  ② 某些受限环境里对 .next 的批量删除会被拦截，指向一个全新目录就能绕开。
   *
   * CI 的首屏体积断言会读这个变量（apps/web/scripts/check-bundle.mjs）。
   */
  distDir: process.env.NEXT_DIST_DIR || '.next',

  // 规格 §5.1：workout-cool 的 app/ 在仓库根目录，本项目统一到 src/app
  // （Next.js 默认会优先识别 src/app，这里显式声明以免将来误建根 app/）
  pageExtensions: ['ts', 'tsx'],

  // monorepo 包需要参与编译（@ash/core、@ash/ai 直接以 TS 源码分发）
  transpilePackages: ['@ash/core', '@ash/ai', '@ash/ui', '@ash/db'],

  /**
   * 开发期允许访问 dev 资源的来源。
   *
   * ⚠️ 这一条是**必须的**，不是可选项：Next 16 默认拦截跨源 dev 资源，
   * 只要用 `127.0.0.1:3000` 打开（而不是 `localhost:3000`），`/_next/hmr`
   * 就会被判为 cross-origin 并**拦掉客户端引导脚本**。
   *
   * 症状极具欺骗性：SSR HTML 完全正常（页面看起来是对的），但
   * 整个前端**永远不水合** —— React 不挂载、所有按钮点不动、
   * 滚动进场不动、3D 探测不跑。控制台一条报错都没有（只有服务端日志里
   * 那行 "Blocked cross-origin request"）。
   *
   * 自托管 / 局域网调试场景下常用 127.0.0.1 与局域网 IP，这里都放行。
   * 生产构建不受这个配置影响。
   *
   * ⚠️ 写法规则（见 next 的 allowedDevOrigins 文档）：
   *    只写 **hostname**，不带 `http://`、不带端口；`*` 只顶替"恰好一段"标签，
   *    `**` 顶替"一段或多段"且只能写在开头。所以 `192.168.0.*` 里的 `*`
   *    会被当成一段标签，语义上并不等于"0~255 的任意值"，不如不写。
   *    dev server 本来就放行 localhost 及其子域，所以这里主要补 127.0.0.1。
   */
  allowedDevOrigins: ['127.0.0.1', '*.localhost'],

  experimental: {
    // 规格 §11.7：首屏主 chunk ≤262KB gzip；开启按需优化
    // 2026-10-31：`recharts` 已在依赖里移除（图表是自绘 SVG），这条是残留，删掉。
    optimizePackageImports: ['lucide-react', 'motion'],
  },

  /**
   * 安全响应头。2026-10-31 加：安全自评时发现全站**一条安全头都没有** ——
   * 一个存个人健康数据的站点，至少要让浏览器帮我们做这几件事。
   *
   * 关于 CSP 的取舍（这是本节唯一需要解释的一段）：
   * 本项目**没有**非严格 CSP，因为 Next 16 的引导脚本与 Tailwind 的内联样式
   * 都依赖 'unsafe-inline'，要收紧就得上 nonce，而 nonce 在静态预渲染页上
   * 会强制动态渲染（直接把首屏从静态变 SSR，LCP 会退一大截）。
   * 权衡后选择：**不做假 CSP**（加了 'unsafe-inline' 的 CSP 挡不住 XSS，
   * 只会让人误以为有防护），改为把能真挡事的几项落实到位。
   * 真 CSP 需要等到引入 nonce + 动态渲染方案，届时必须重测 LCP。
   *
   * 逐条说明：
   *   - X-Content-Type-Options: nosniff —— 阻止 MIME 嗅探（上传/导出文件被当脚本执行）
   *   - Referrer-Policy: strict-origin-when-cross-origin —— 外链不泄露完整 URL
   *   - X-Frame-Options: SAMEORIGIN —— 防点击劫持（**不能写 DENY**，见下）
   *   - Permissions-Policy —— 默认关掉用不到的能力（摄像头/麦克风/定位/支付）
   *   - Strict-Transport-Security —— 仅生产、仅 HTTPS 才发，否则本地开发会被锁死
   *
   * ⚠️ `X-Frame-Options` 为什么是 SAMEORIGIN 而不是 DENY（2026-11-02 修的回归）：
   *   加这条头的时候写的是 DENY，理由是"本项目没有需要被嵌入的场景"——**这个判断是错的**。
   *   `/console` 控制台右侧的「手机预览」是一个**同源 iframe**（`phone-simulator.tsx`，
   *   `src={path}` 加载项目自己的页面），DENY 会把它一起拦掉：
   *       Refused to display 'http://…/' in a frame because it set 'X-Frame-Options' to 'deny'
   *   症状是预览区变成一块**破损图片占位符**，其它一切正常，所以很容易漏看。
   *   SAMEORIGIN 对本项目完全等价的安全强度（跨站嵌入依旧被拒），
   *   只放开"本站嵌本站"这一种情况，而那正是控制台需要的能力。
   *   ——教训：加安全头时要搜一遍 `iframe` / `frame-ancestors` 的消费方，
   *     不能凭"我觉得没人会嵌"下判断。
   */
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      },
    ];
    if (process.env.NODE_ENV === 'production') {
      common.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
      });
    }
    return [{ source: '/:path*', headers: common }];
  },

  images: {
    // 规格 §11.12①：统一走 WebP/AVIF，长边 ≤1600px
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [320, 640, 960, 1280, 1600],
    remotePatterns: [
      // 网页菜谱抓取来的封面图（抓取后应本地化，这里是过渡期的兜底）
      { protocol: 'https', hostname: '**' },
    ],
  },
  // 说明：Next 16 已移除 next.config 里的 eslint 配置项，
  // lint 交给独立的 `pnpm lint`（见根 package.json / CI）。
};

export default nextConfig;
