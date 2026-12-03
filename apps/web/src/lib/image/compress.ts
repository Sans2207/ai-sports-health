/**
 * 客户端图片压缩（规格 §11.12① + §10.1 带宽）
 *
 * 硬要求：
 *  - 上传前在**客户端**压缩，带宽只有 3Mbps（≈375KB/s），绝不上传原图；
 *  - 长边 ≤1600px、优先输出 WebP（不支持则退 JPEG）、**单张 ≤500KB**；
 *  - 原图不留（压缩后直接传，原图丢掉）。
 *
 * 实现只依赖原生 API（createImageBitmap + Canvas + toBlob），不引任何图片库。
 * 编码策略：先按质量阶梯降（0.82 → 0.45），仍超标再缩长边，直到 ≤ maxBytes。
 */

/** 默认参数（与规格 §11.12① 一致） */
export const DEFAULT_MAX_EDGE = 1600;
export const DEFAULT_QUALITY = 0.82;
export const DEFAULT_MAX_BYTES = 500 * 1024;

export interface CompressOptions {
  /** 长边上限，默认 1600 */
  maxEdge?: number;
  /** 初始质量（0~1），默认 0.82 */
  quality?: number;
  /** 字节上限，默认 500KB */
  maxBytes?: number;
  /** 是否优先 WebP（默认 true，浏览器不支持时自动退 JPEG） */
  preferWebp?: boolean;
}

export interface CompressedImage {
  /** 压缩后的图片数据 */
  blob: Blob;
  /** 实际输出 MIME，'image/webp' 或 'image/jpeg' */
  mimeType: string;
  /** 输出宽高（px） */
  width: number;
  height: number;
  /** 压缩后字节数 */
  bytes: number;
  /** 原始字节数（用于展示「省了多少」） */
  originalBytes: number;
  /** 最终使用的质量 */
  quality: number;
  /** 是否已满足 ≤ maxBytes（极端情况下可能仍超标，UI 应据此提示） */
  withinLimit: boolean;
}

/** 是否支持 WebP 编码（结果缓存，只探测一次） */
let webpSupport: boolean | null = null;

export function supportsWebp(): boolean {
  if (webpSupport !== null) return webpSupport;
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    webpSupport = canvas.toDataURL('image/webp').startsWith('data:image/webp');
  } catch {
    webpSupport = false;
  }
  return webpSupport;
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** 释放底层资源（ImageBitmap.close / revokeObjectURL） */
  cleanup?: () => void;
}

/** 解码图片：优先 createImageBitmap（快、省内存），退化为 HTMLImageElement */
async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      /* 某些格式 createImageBitmap 不支持，走 <img> 兜底 */
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await loadHtmlImage(url);
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error instanceof Error ? error : new Error('图片解码失败');
  }
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败，可能不是有效的图片文件'));
    image.src = url;
  });
}

/** 等比缩放到长边 ≤ maxEdge（不放大） */
function fitInside(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function drawToCanvas(decoded: Decoded, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D，无法压缩图片');
  // 缩小图片时用高质量插值，避免锯齿
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.source, 0, 0, width, height);
  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * 压缩一张图片到 ≤ maxBytes（默认 500KB，规格 §11.12① 硬要求）。
 *
 * @example
 *   const { blob, withinLimit } = await compressImage(file);
 *   const form = new FormData();
 *   form.append('image', blob, 'meal.webp');
 */
export async function compressImage(
  file: File | Blob,
  options: CompressOptions = {},
): Promise<CompressedImage> {
  if (typeof document === 'undefined') {
    throw new Error('图片压缩只能在浏览器中运行');
  }

  const maxEdge = options.maxEdge ?? DEFAULT_MAX_EDGE;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const startQuality = options.quality ?? DEFAULT_QUALITY;
  const preferWebp = options.preferWebp ?? true;

  const decoded = await decode(file);
  try {
    const mimeType = preferWebp && supportsWebp() ? 'image/webp' : 'image/jpeg';
    const originalBytes = typeof file.size === 'number' ? file.size : 0;

    let edge = maxEdge;
    let quality = startQuality;
    let blob: Blob | null = null;
    let outWidth = 0;
    let outHeight = 0;
    let withinLimit = false;

    // 最多尝试 12 次：先降质量，再缩长边
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const dims = fitInside(decoded.width, decoded.height, edge);
      const canvas = drawToCanvas(decoded, dims.width, dims.height);
      const encoded = await canvasToBlob(canvas, mimeType, quality);
      if (!encoded) throw new Error('图片编码失败');

      blob = encoded;
      outWidth = dims.width;
      outHeight = dims.height;

      if (encoded.size <= maxBytes) {
        withinLimit = true;
        break;
      }

      if (quality > 0.45) {
        // 先降质量（视觉损失更均匀）
        quality = Math.max(0.45, Number((quality - 0.08).toFixed(2)));
        continue;
      }

      if (edge > 640) {
        // 质量已到底仍超标 → 缩小长边，质量回到起点再走一轮
        edge = Math.round(edge * 0.8);
        quality = startQuality;
        continue;
      }

      // 已经很小还超标（极少见）：尽力而为，交出当前结果并由 UI 提示
      break;
    }

    if (!blob) throw new Error('图片压缩失败');

    return {
      blob,
      mimeType,
      width: outWidth,
      height: outHeight,
      bytes: blob.size,
      originalBytes,
      quality,
      withinLimit,
    };
  } finally {
    decoded.cleanup?.();
  }
}

/**
 * 生成缩略图（列表页用，规格 §11.12①：列表页 srcset 提供 320/640/1280）。
 * 默认长边 320、质量 0.7、上限 60KB。
 */
export async function toThumbnail(file: File | Blob, maxEdge = 320): Promise<CompressedImage> {
  return compressImage(file, { maxEdge, quality: 0.7, maxBytes: 60 * 1024 });
}

/** 把压缩结果包成 File，便于直接塞进 FormData 上传 */
export function toUploadFile(compressed: CompressedImage, baseName: string): File {
  const ext = compressed.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const safeName = baseName.replace(/\.[^./\\]+$/, '') || 'image';
  return new File([compressed.blob], `${safeName}.${ext}`, { type: compressed.mimeType });
}

/** 展示用：压缩比例文案，例如「已压缩 78%（1.8MB → 412KB）」 */
export function describeCompression(compressed: CompressedImage): string {
  const { originalBytes, bytes } = compressed;
  const toKb = (n: number) => `${Math.max(1, Math.round(n / 1024))}KB`;
  if (originalBytes <= 0 || bytes >= originalBytes) return toKb(bytes);
  const saved = Math.round((1 - bytes / originalBytes) * 100);
  return `已压缩 ${saved}%（${toKb(originalBytes)} → ${toKb(bytes)}）`;
}
