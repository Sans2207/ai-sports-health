'use client';

/**
 * 登录页氛围背景（规格 §19.2「登录 /login」行）
 *
 * 规格原话：「**全屏氛围背景**：paper-shaders 渐变流光（2D、轻量）
 * + 哑铃剪影缓慢旋转（静帧序列 3 张交叉淡入，非实时 3D）；
 * 表单 BlurFade；按钮 shimmer-button；paper-shaders（2D canvas，移动端也可承受）」。
 *
 * ── 四要素登记（§19.1④）────────────────────────────────────────────
 *  挂载点  ：`(auth)/layout.tsx`（登录 + 注册共用），整屏 fixed 层
 *  数据语义：**无**。它是氛围层，不承载任何健康数据，删掉不丢任何读数
 *  代价    ：canvas 2D（非 WebGL）：4 个径向渐变 blob、30fps 节流、
 *            后台标签页暂停；哑铃是 3 个内联 SVG 交叉淡入（零运行时）
 *  降级替身：reduced-motion → 流光画一帧静态构图、哑铃定格中间帧；
 *            无 canvas 的极端环境由底层 CSS 渐变兜底（SSR 就有，不白闪）
 * ────────────────────────────────────────────────────────────────
 *
 * ── 与规格的三处偏差（已在 docs/effects-manifest.md 登记）──────────
 *  ① paper-shaders 不可用 → 自写 canvas 2D 流光（规格技术栏的备选路线）
 *  ② 「静帧序列 3 张」无图片资产 → 用**同一个 SVG 生成器的三个参数帧**
 *     （ plate 宽度 14 / 9 / 4 ），交叉淡入的观感与序列帧一致，且不引入二进制资产
 *  ③ 按钮 shimmer 走 `.shimmer-btn`（globals.css），不改 @ash/ui 的 Button 本体
 */

import * as React from 'react';

/* ------------------------------------------------------------------ */
/* 配色（镜像 --c-accent-2 / --c-key 一族，与全站「活物」语言一致）        */
/* ------------------------------------------------------------------ */

/** 流光 blob 的基色。取蓝→紫渐变族，与 S12 光核同一套色带 */
const GLOW_COLORS = [
  { r: 59, g: 130, b: 246 }, // #3B82F6 蓝（= --c-accent-2 亮色值）
  { r: 109, g: 40, b: 217 }, // #6D28D9 紫（= --c-key）
  { r: 29, g: 78, b: 216 }, // #1D4ED8 深蓝（= --c-burn）
  { r: 168, g: 85, b: 247 }, // #A855F7 亮紫（光核色带终点）
] as const;

interface Blob {
  /** 归一化圆心（相对画布短边） */
  x: number;
  y: number;
  /** 归一化半径 */
  radius: number;
  color: (typeof GLOW_COLORS)[number];
  /** 漂移速度（归一化单位/秒）与方向 */
  driftX: number;
  driftY: number;
  /** 呼吸幅度（半径的相对起伏） */
  breathe: number;
  /** 呼吸频率 */
  frequency: number;
}

/** 四个 blob 的初始排布：错开方位与频率，避免同频呼吸的廉价感 */
function createBlobs(): Blob[] {
  return [
    { x: 0.18, y: 0.24, radius: 0.42, color: GLOW_COLORS[0], driftX: 0.035, driftY: 0.02, breathe: 0.12, frequency: 0.11 },
    { x: 0.82, y: 0.3, radius: 0.36, color: GLOW_COLORS[3], driftX: -0.028, driftY: 0.026, breathe: 0.1, frequency: 0.14 },
    { x: 0.3, y: 0.82, radius: 0.4, color: GLOW_COLORS[1], driftX: 0.022, driftY: -0.03, breathe: 0.14, frequency: 0.09 },
    { x: 0.74, y: 0.78, radius: 0.34, color: GLOW_COLORS[2], driftX: -0.03, driftY: -0.018, breathe: 0.11, frequency: 0.16 },
  ];
}

/* ------------------------------------------------------------------ */
/* 哑铃剪影：一个生成器出三帧（规格「静帧序列 3 张交叉淡入」的等价实现）     */
/* ------------------------------------------------------------------ */

/**
 * 画一帧哑铃剪影。
 *
 * `plateWidth` 是配重片的**视觉宽度**：14 → 正面、9 → 3/4、4 → 侧面。
 * 三帧之间只差这一个量，交叉淡入时读起来就是"在缓慢旋转"。
 */
function DumbbellFrame({ plateWidth, opacity }: { plateWidth: number; opacity: number }) {
  const plateHeight = 68;
  const plateY = (120 - plateHeight) / 2;
  const barY = 54;
  const barHeight = 12;
  // 片越窄（越接近侧面），杠身显得越长 —— 与真实透视一致
  const barWidth = 60 + (14 - plateWidth) * 4.5;
  const barX = (200 - barWidth) / 2;

  return (
    <svg viewBox="0 0 200 120" className="h-full w-full" aria-hidden focusable="false">
      <g fill="#ffffff" opacity={opacity}>
        {/* 杠身 */}
        <rect x={barX} y={barY} width={barWidth} height={barHeight} rx={barHeight / 2} />
        {/* 左：外片 + 内片 */}
        <rect x={barX - plateWidth - 6} y={plateY} width={plateWidth} height={plateHeight} rx={plateWidth / 2.4} />
        <rect x={barX - plateWidth * 0.55 - 2} y={plateY + 9} width={plateWidth * 0.55} height={plateHeight - 18} rx={2} />
        {/* 右：外片 + 内片 */}
        <rect x={barX + barWidth + 6} y={plateY} width={plateWidth} height={plateHeight} rx={plateWidth / 2.4} />
        <rect x={barX + barWidth + 2} y={plateY + 9} width={plateWidth * 0.55} height={plateHeight - 18} rx={2} />
      </g>
    </svg>
  );
}

/** 三帧的片宽（正面 → 3/4 → 侧面） */
const FRAME_PLATE_WIDTHS = [14, 9, 4] as const;

/** 每帧停留时长（ms）。交叉淡入本身 1.4s，规格要的是"缓慢" */
const FRAME_HOLD_MS = 2800;

/* ------------------------------------------------------------------ */
/* 组件                                                                */
/* ------------------------------------------------------------------ */

export function LoginBackdrop() {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [frame, setFrame] = React.useState(1);

  /* ── 哑铃：三帧轮转（reduced-motion 定格中间帧）────────────────── */
  React.useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (query.matches) {
      setFrame(1);
      return;
    }
    const timer = window.setInterval(() => {
      setFrame((current) => (current + 1) % FRAME_PLATE_WIDTHS.length);
    }, FRAME_HOLD_MS);
    return () => window.clearInterval(timer);
  }, []);

  /* ── 流光：canvas 2D，30fps 节流 + 后台暂停 ─────────────────────── */
  React.useEffect(() => {
    const target = canvasRef.current;
    if (!target) return;
    const maybeContext = target.getContext('2d');
    if (!maybeContext) return; // 无 2D 上下文 → 底层 CSS 渐变兜底（已在 SSR 渲染）

    // 闭包里要用：函数声明会被提升，TS 不会把上面的收窄带进去，
    // 因此显式声明成非空类型（两个别名只此一处使用）
    const canvasEl: HTMLCanvasElement = target;
    const context2d: CanvasRenderingContext2D = maybeContext;

    const blobs = createBlobs();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 背储存尺寸封顶：背景是虚化的光斑，全分辨率纯属浪费
    const MAX_EDGE = 1280;
    let width = 0;
    let height = 0;

    function resize(): boolean {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssWidth = Math.max(1, Math.min(window.innerWidth, MAX_EDGE));
      const cssHeight = Math.max(1, Math.min(window.innerHeight, MAX_EDGE));
      const nextWidth = Math.round(cssWidth * dpr);
      const nextHeight = Math.round(cssHeight * dpr);
      if (nextWidth === width && nextHeight === height) return false;
      width = nextWidth;
      height = nextHeight;
      canvasEl.width = width;
      canvasEl.height = height;
      return true;
    }

    function draw(timeSeconds: number) {
      const short = Math.min(width, height);
      context2d.clearRect(0, 0, width, height);
      context2d.globalCompositeOperation = 'lighter';

      for (const blob of blobs) {
        // 位置：初值 + 漂移；越界就绕回（mod 1 的循环，无跳变）
        const cx = (((blob.x + blob.driftX * timeSeconds) % 1) + 1) % 1;
        const cy = (((blob.y + blob.driftY * timeSeconds) % 1) + 1) % 1;
        // 半径：基准 ± 呼吸
        const breathe = 1 + blob.breathe * Math.sin(2 * Math.PI * blob.frequency * timeSeconds);
        const radius = Math.max(1, blob.radius * breathe * short);
        const { r, g, b } = blob.color;

        const gradient = context2d.createRadialGradient(cx * width, cy * height, 0, cx * width, cy * height, radius);
        // 中心 0.16 → 边缘 0：柔和不出现硬边
        gradient.addColorStop(0, `rgba(${r},${g},${b},0.16)`);
        gradient.addColorStop(0.55, `rgba(${r},${g},${b},0.07)`);
        gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
        context2d.fillStyle = gradient;
        context2d.fillRect(0, 0, width, height);
      }

      context2d.globalCompositeOperation = 'source-over';
    }

    function render(now: number) {
      draw(now / 1000);
    }

    if (reduced) {
      // 降级：只画一帧静态构图（颜色照旧，不动）
      resize();
      draw(7.5);
      return;
    }

    // 30fps 节流：氛围层不需要 60fps，省一半电
    const FRAME_INTERVAL = 1000 / 30;
    let last = -Infinity;
    let raf = 0;

    function loop(now: number) {
      raf = window.requestAnimationFrame(loop);
      if (now - last < FRAME_INTERVAL) return;
      last = now;
      if (resize()) {
        // 尺寸变了立刻重画，避免拉伸的一帧
      }
      render(now);
    }

    function onVisibility() {
      if (document.hidden) {
        if (raf) window.cancelAnimationFrame(raf);
        raf = 0;
      } else if (!raf) {
        last = -Infinity;
        raf = window.requestAnimationFrame(loop);
      }
    }

    resize();
    draw(0);
    raf = window.requestAnimationFrame(loop);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <div
      aria-hidden
      // pointer-events-none：背景绝不抢表单的点击（规格 §19.5 B2④ 同源要求）
      className="pointer-events-none fixed inset-0 overflow-hidden"
    >
      {/* 底层渐变：SSR 就有，首帧不白闪；canvas 不可用时它 alone 也成立 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(155deg, var(--c-surface-deep) 0%, var(--c-surface-deep-2) 52%, var(--c-surface-deep) 100%)',
        }}
      />

      {/* 流光层 */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {/* 哑铃剪影：三帧交叉淡入（非实时 3D） */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="relative h-[26vw] max-h-[220px] min-h-[120px] w-[44vw] max-w-[380px] min-w-[210px]">
          {FRAME_PLATE_WIDTHS.map((plateWidth, index) => (
            <div
              key={plateWidth}
              className="absolute inset-0 transition-opacity duration-slow ease-out"
              style={{ opacity: frame === index ? 1 : 0 }}
            >
              <DumbbellFrame plateWidth={plateWidth} opacity={0.14} />
            </div>
          ))}
        </div>
      </div>

      {/* 上下压暗：保证品牌行与卡片的可读性（对比度不靠运气） */}
      <div
        className="absolute inset-x-0 top-0 h-1/3"
        style={{ background: 'linear-gradient(to bottom, rgba(6,10,18,0.45), rgba(6,10,18,0))' }}
      />
      <div
        className="absolute inset-x-0 bottom-0 h-1/4"
        style={{ background: 'linear-gradient(to top, rgba(6,10,18,0.4), rgba(6,10,18,0))' }}
      />
    </div>
  );
}

export default LoginBackdrop;
