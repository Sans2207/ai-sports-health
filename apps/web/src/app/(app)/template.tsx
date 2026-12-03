/**
 * 应用分组的「路由进场」模板（视觉升级，见 docs/视觉升级方案.md）
 *
 * Next 的 `template.tsx` 与 `layout.tsx` 的区别只有一条：**每次导航都会重新挂载**。
 * 正好拿来做「换页时内容淡入上移」——纯 CSS（`.route-enter`），零 JS、零依赖。
 *
 * 为什么不用 React `<ViewTransition>`：
 *   1. 它是实验特性（要靠框架开关），而这里要的是"稳"；
 *   2. 本项目三条底线里「单 Canvas / demand 帧 / 降级不换结论」已经够多，
 *      不为了一个进场动画再引一套运行时。
 *
 * 降级：`globals.css` 的 `prefers-reduced-motion` 全局闸门会把动画时长压到 0.01ms，
 * 所以这个文件不需要再判一次 reduced-motion。
 */
export default function AppTemplate({ children }: { children: React.ReactNode }) {
  return <div className="route-enter">{children}</div>;
}
