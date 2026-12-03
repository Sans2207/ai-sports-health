'use client';

/**
 * 真折射镜头（`feDisplacementMap`）—— 学 Inspira UI 的 liquid-glass
 * ============================================================================
 * 参考：https://inspira-ui.com/docs/cn/components/visualization/liquid-glass
 *       （同一套技术：位移贴图 + `backdrop-filter: url(#filter)`）
 *
 * ── 为什么以前判定它"不渲染"，现在又用上了（2026-10-30 修正）──────────────
 * 上一轮我用逐像素对照证伪过 SVG 位移，结论是"几何原语塌成近似常量位移"。
 * 那个结论**是错的**，错在三个参数上，参考实现恰好都写对了：
 *
 *   ① `preserveAspectRatio="none"` + **`primitiveUnits="objectBoundingBox"`**，
 *      且 `feImage` 的 `width/height` 必须写 **`1`**（不是 `100%`）——
 *      在 objectBoundingBox 单位里 `100%` 是"100 个 bbox"，被裁掉后等于没采到图；
 *   ② 位移贴图必须用 **base64 data URL**（`feImage` 从 `display:none` 的 SVG 里
 *      取 PNG 会静默失败）；
 *   ③ `scale` 的物理量级是 **0.1 级**（objectBoundingBox 单位），不是 60/200 那种
 *      userSpace 数值。
 *
 * 改对之后实测（`/workouts`，2x 截图，逐像素与 `scale=0` 恒等对照比较）：
 *   · `scale=0` vs 不加滤镜 → max 2、0.0% 像素变化（恒等对照成立）
 *   · `scale=0.1`          → **max 207、8.9% 像素变化**
 *   · `scale=0.4`          → max 207、13.8% 像素变化
 * 也就是说：位移是真的，之前看到"没反应"纯属参数错。
 *
 * ── 第二条实测：模糊会杀死折射 ─────────────────────────────────────────────
 * 先用 16px 把背景糊成一片均匀色，再位移它，等于位移一块纯色 —— 看不出来。
 * 同一块胶囊上扫 blur × scale（最大像素差）：
 *
 *   blur  3px + scale 0.32 → max 20
 *   blur  6px + scale 0.32 → max 15
 *   blur 10px + scale 0.32 → max 12
 *   blur 16px + scale 0.24 → max  9   ← 之前的取值，等于白做
 *
 * 所以接通之后 `--lg-blur` 必须一起降下来（见 globals.css 的 `.has-lens` 段）：
 * 折射要看见，玻璃就得**清**，这正是 Inspira 那套观感的前提。
 *
 * ── 为什么贴图在运行时生成，而不是带一张 PNG ───────────────────────────────
 * ① 体积：一张 512² 的位移图 PNG 44KB → base64 59KB，直接进首屏 bundle，
 *    262KB 预算立刻吃不消；
 * ② 正确性：位移图是**按元素长宽比生成**的，拉伸会让胶囊两端的透镜带宽几十倍于
 *    上下边（参考实现自己在注释里承认这个缺陷）。运行时按真实尺寸生成，
 *    bezel 在像素上就是均匀的。
 * 代价：每张图 10ms（一次，缓存），实测滚动帧耗 median 4.0ms / p90 5.4ms，
 * 与不接折射（4.0 / 5.1）无差别。
 */

import * as React from 'react';

/** 一种镜头的规格：贴图尺寸、bezel 宽度、圆角半径、位移强度 */
export interface LensPreset {
  /** 贴图象素宽（同时是长宽比来源；元素实际尺寸不影响观感，只影响带宽比例） */
  width: number;
  height: number;
  /** 透镜带宽度（像素，相对贴图） */
  bezel: number;
  /** 圆角半径（像素）。胶囊 = height/2，矩形 = 0 */
  radius: number;
  /** `feDisplacementMap` 的 scale（objectBoundingBox 单位，0.1 级） */
  scale: number;
}

export const LENS_PRESETS = {
  /** 底栏悬浮胶囊：448×72 的体育场形，bezel 14px */
  pill: { width: 448, height: 72, bezel: 14, radius: 36, scale: 0.26 },
  /** 顶栏横条：全宽、直角，bezel 只在下缘与左右两端有意义 */
  bar: { width: 560, height: 82, bezel: 20, radius: 0, scale: 0.28 },
  /** 顶栏圆钮：44×44 圆形 */
  chip: { width: 44, height: 44, bezel: 11, radius: 22, scale: 0.32 },
  /**
   * 深色主卡上的动作胶囊（记一餐 / 记运动 / 问 AI）。
   * 为什么单独一档：这是全站**唯一**背景有对比度的地方（压在 .surface-deep
   * 深色渐变卡上），折射在这里才真的看得见 —— 白底白玻璃是折射不出来的。
   */
  action: { width: 156, height: 36, bezel: 9, radius: 18, scale: 0.36 },
} as const satisfies Record<string, LensPreset>;

export type LensPresetName = keyof typeof LENS_PRESETS;

const mapCache = new Map<string, string>();

/**
 * 生成一张位移贴图（data URL）。
 *
 * 编码约定（`feDisplacementMap` 的输入）：
 *   R = x 位移，G = y 位移，128 = 不动；实际偏移量 = scale × (channel/255 − 0.5)
 * 所以 0.5 ± 0.5·normal·mask 正好表示"沿内法线把身后的像素往里拉"——
 * 这在光学上就是**凸透镜**：边缘放大，中间不变。
 */
export function buildLensMap({ width, height, bezel, radius }: LensPreset): string {
  const key = `${width}x${height}:${bezel}:${radius}`;
  const cached = mapCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const image = ctx.createImageData(width, height);
  const data = image.data;

  const cx = width / 2;
  const cy = height / 2;
  const halfW = Math.max(cx - radius, 0);
  const halfH = Math.max(cy - radius, 0);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      const qx = Math.abs(px) - halfW;
      const qy = Math.abs(py) - halfH;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      /* 圆角矩形 SDF：内部为正的距离 */
      const distance = -(Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - radius);

      /* 只在 bezel 带里位移：内缘 0 → 边界 1，smoothstep 让过渡没有硬边 */
      const ramp = Math.min(Math.max(1 - distance / bezel, 0), 1);
      const mask = ramp * ramp * (3 - 2 * ramp);

      /* 内法线 = SDF 梯度；圆角段用"到圆心的径向"，直边段用"到边界的轴向" */
      let nx = 0;
      let ny = 0;
      if (ox > 0 || oy > 0) {
        const length = Math.hypot(ox, oy) || 1;
        nx = -ox / length;
        ny = -oy / length;
      } else if (px !== 0 || py !== 0) {
        const length = Math.hypot(px, py) || 1;
        nx = -px / length;
        ny = -py / length;
      }

      const offset = (y * width + x) * 4;
      data[offset] = Math.round((0.5 + 0.5 * nx * mask) * 255);
      data[offset + 1] = Math.round((0.5 + 0.5 * ny * mask) * 255);
      data[offset + 2] = 128;
      data[offset + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL('image/png');
  mapCache.set(key, url);
  return url;
}

/**
 * 挂一次就够：把三个镜头滤镜放进 DOM，并给 `<html>` 打上 `has-lens`。
 *
 * ⚠️ 为什么用 `has-lens` 这个类来接线，而不是直接把 `url()` 写进基础规则：
 * `backdrop-filter` 里任何一个 `url()` 解析不到，**整条声明都会被丢弃** ——
 * 包括前面的 `blur()`。滤镜定义是 `useEffect` 之后才有的，如果基础规则里直接写
 * `url(#…)`，首帧到 effect 之间玻璃会退化成"没有模糊的一层半透明"（闪一下灰）。
 * 挂类之后，类存在 ⟺ 滤镜已在 DOM 里，两者严格同步。
 */
export function LiquidLensDefs() {
  const [maps, setMaps] = React.useState<Record<string, string> | null>(null);

  React.useEffect(() => {
    const next: Record<string, string> = {};
    for (const [name, preset] of Object.entries(LENS_PRESETS)) {
      const url = buildLensMap(preset);
      if (url) next[name] = url;
    }
    if (Object.keys(next).length === 0) return;
    setMaps(next);
    document.documentElement.classList.add('has-lens');
    return () => {
      document.documentElement.classList.remove('has-lens');
      setMaps(null);
    };
  }, []);

  if (!maps) return null;

  return (
    <svg aria-hidden className="liquid-lens-defs">
      <defs>
        {(Object.keys(LENS_PRESETS) as LensPresetName[]).map((name) =>
          maps[name] ? (
            <filter
              key={name}
              id={`lg-lens-${name}`}
              x="0%"
              y="0%"
              width="100%"
              height="100%"
              filterUnits="objectBoundingBox"
              primitiveUnits="objectBoundingBox"
              colorInterpolationFilters="sRGB"
            >
              {/* width/height 必须是 "1"：objectBoundingBox 单位里 1 = 整个 bbox */}
              <feImage
                href={maps[name]}
                x="0"
                y="0"
                width="1"
                height="1"
                preserveAspectRatio="none"
                result="lensMap"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="lensMap"
                scale={LENS_PRESETS[name].scale}
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          ) : null,
        )}
      </defs>
    </svg>
  );
}