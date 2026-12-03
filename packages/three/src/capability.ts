/**
 * 能力探测与三档降级（规格 §5.4 ③、§16.4 ④）
 *
 * 红线：低端机/软渲染/WebGL 不可用时**不建 canvas**，直接用 2D 替代。
 * 判断顺序从便宜到贵：先看 UA/内存提示，再真正探测 WebGL 上下文，
 * 最后看渲染器字符串（软件渲染 SwiftShader / llvmpipe 一律降级）。
 *
 * 纯函数为主，便于单测（`detectCapability` 接受注入的探测结果）。
 */

export type GraphicsTier = 'high' | 'medium' | 'low' | 'none';

export interface GpuProbeResult {
  webglVersion: 1 | 2 | null;
  /** UNMASKED_RENDERER_WEBGL 字符串（拿不到就是 null） */
  renderer: string | null;
  /** 是否命中软件渲染特征 */
  software: boolean;
  /** deviceMemory（GB，部分浏览器不提供） */
  deviceMemoryGb: number | null;
  /** 逻辑核心数 */
  hardwareConcurrency: number | null;
  /** 是否被系统标记为省流量/省电模式 */
  saveData: boolean;
}

export interface GraphicsCapability {
  tier: GraphicsTier;
  /** 是否允许建立 WebGL 画布 */
  canRender3D: boolean;
  /** 建议的 DPR 上限（低端机限制到 1，避免 3D 把像素填充率打满） */
  maxDpr: number;
  /** 建议的阴影/后处理开关（本项目已放弃 EffectComposer，见规格 §16.4） */
  allowShadows: boolean;
  /** 人类可读的原因（界面上要能解释为什么没用 3D） */
  reason: string;
}

/** 软件渲染器特征串（命中即视为"不可用 3D"） */
const SOFTWARE_RENDERER_PATTERNS = [
  'swiftshader',
  'llvmpipe',
  'softpipe',
  'software rasterizer',
  'microsoft basic render',
  'mesa offscreen',
];

/** 从渲染器字符串判断是否为软件渲染 */
export function isSoftwareRenderer(renderer: string | null): boolean {
  if (!renderer) return false;
  const lower = renderer.toLowerCase();
  return SOFTWARE_RENDERER_PATTERNS.some((pattern) => lower.includes(pattern));
}

/** 根据探测结果给出档位（纯函数，便于测试） */
export function classifyGpu(probe: GpuProbeResult): GraphicsCapability {
  if (probe.webglVersion == null) {
    return {
      tier: 'none',
      canRender3D: false,
      maxDpr: 1,
      allowShadows: false,
      reason: '当前浏览器/设备不支持 WebGL，已使用二维图表代替三维效果',
    };
  }

  if (probe.software) {
    return {
      tier: 'none',
      canRender3D: false,
      maxDpr: 1,
      allowShadows: false,
      reason: '检测到软件渲染（没有独立显卡加速），三维效果会严重掉帧，已自动关闭',
    };
  }

  // 省电/省流量模式下主动降级：用户的意图比画面更重要
  if (probe.saveData) {
    return {
      tier: 'low',
      canRender3D: false,
      maxDpr: 1,
      allowShadows: false,
      reason: '系统开启了省流量/省电模式，已暂停三维效果',
    };
  }

  const memory = probe.deviceMemoryGb ?? 4;
  const cores = probe.hardwareConcurrency ?? 4;

  // 低端机：内存 ≤4GB 或核心 ≤4 → 不给 3D（宁可少一个特效，也不要掉帧）
  if (memory <= 4 || cores <= 4) {
    return {
      tier: 'low',
      canRender3D: false,
      maxDpr: 1,
      allowShadows: false,
      reason: `设备规格偏低（${memory}GB 内存 / ${cores} 核），已改用轻量二维呈现`,
    };
  }

  // WebGL1 只给中等档：能力探测过了，但不追求画质
  if (probe.webglVersion === 1) {
    return {
      tier: 'medium',
      canRender3D: true,
      maxDpr: 1.5,
      allowShadows: false,
      reason: '设备支持 WebGL1，已启用三维效果（画质自动下调）',
    };
  }

  return {
    tier: 'high',
    canRender3D: true,
    maxDpr: 2,
    allowShadows: true,
    reason: '设备支持 WebGL2 且硬件规格充足',
  };
}

/**
 * 真正去探测浏览器（只在客户端调用）。
 * 注意：创建完上下文要立刻释放（WEBGL_lose_context），
 * 否则会占用一个 WebGL 上下文名额（浏览器上限通常 16 个），后续画布可能起不来。
 */
export function probeBrowser(): GpuProbeResult {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      webglVersion: null,
      renderer: null,
      software: false,
      deviceMemoryGb: null,
      hardwareConcurrency: null,
      saveData: false,
    };
  }

  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };

  let webglVersion: 1 | 2 | null = null;
  let renderer: string | null = null;

  try {
    const canvas = document.createElement('canvas');

    const gl2 = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
    if (gl2) {
      webglVersion = 2;
      renderer = readRenderer(gl2);
      gl2.getExtension('WEBGL_lose_context')?.loseContext();
    } else {
      const gl1 = canvas.getContext('webgl') as WebGLRenderingContext | null;
      if (gl1) {
        webglVersion = 1;
        renderer = readRenderer(gl1);
        gl1.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
  } catch {
    webglVersion = null;
  }

  return {
    webglVersion,
    renderer,
    software: isSoftwareRenderer(renderer),
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : null,
    saveData: nav.connection?.saveData === true,
  };
}

/** 读 UNMASKED_RENDERER_WEBGL（隐私模式下可能被隐藏，拿不到就返回 null） */
function readRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext): string | null {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
    if (!ext) return gl.getParameter(gl.RENDERER) as string;
    return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string;
  } catch {
    return null;
  }
}

/** 一步到位：探测 + 定档 */
export function detectCapability(): GraphicsCapability {
  if (typeof window === 'undefined') {
    // 服务端渲染时一律视为不可用：3D 必须客户端二次渲染，避免水合不一致
    return {
      tier: 'none',
      canRender3D: false,
      maxDpr: 1,
      allowShadows: false,
      reason: '服务端渲染阶段不做三维判断',
    };
  }
  return classifyGpu(probeBrowser());
}
