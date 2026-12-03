/**
 * 页面背景层（极光 + 漂移光斑 + 颗粒）
 *
 * 为什么单独一个组件、而不是写进 layout 的 className：
 *   ① 它是一个**纯静态**图层，零 JS、零状态，做成组件才能被 grep 到、被替换；
 *   ② 只有 `(app)` 分组需要它（登录页有自己的 canvas 流光背景，
 *      再叠一层极光会"两套氛围打架"）；
 *   ③ 它的存在意味着**所有卡片都必须靠自己分层**，
 *     所以它必须是布局里最显眼、最容易被找到的一块，而不是藏在某个 className 里。
 *
 * 四层（从下到上）：
 *   1. 极光：三枚固定径向渐变（品牌主色 / 紫 / 青），透明度由 --aura-* 令牌控制，
 *      深色主题会自动压暗（见 globals.css 的深色覆盖）。
 *   2. 漂移光斑：两枚超大极淡的品牌色圆，以 46s / 58s 周期缓慢游走。
 *      这是 2026-10-22 新增的"2D 光感"底层 —— 让背景从静态渐变变成"活的环境"。
 *      只动 transform，跑在合成层上，不触发重绘；reduced-motion / 高对比度下自动关。
 *   3. 颗粒：一张内联 SVG feTurbulence，3% 透明度。
 *      这一步是"网页"与"印刷品"的分界线 —— 纯渐变会显得电子化，加一层噪声立刻有质感。
 *      代价：一次 base64 解码 + 一个 static 图层，零运行时。
 *   4. 没有任何"逐帧"动画。光斑位移半径只有 3~4vw、周期 40s+，
 *      读作"环境在变"而不是"有东西在动"。
 *
 * 无障碍：所有层都 `aria-hidden` + `pointer-events-none`；
 *   `prefers-contrast: more` 下极光与光斑自动关闭（对比度优先于观感）。
 */
export function AmbientBackdrop() {
  return (
    <>
      <div className="ambient-aura" aria-hidden />
      <div className="aura-drift-1" aria-hidden />
      <div className="aura-drift-2" aria-hidden />
      <div className="grain" aria-hidden />
    </>
  );
}
