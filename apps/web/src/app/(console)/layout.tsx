/**
 * PC 控制台外壳（设计见 docs/console-design.html）
 *
 * 刻意**不套 (app) 的手机壳**：控制台是全宽桌面布局，不需要底部 Tab 与移动端内边距。
 * 鉴权与其它页面一致（受 REQUIRE_LOGIN 中间件保护）。
 */
export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-canvas">{children}</div>;
}
