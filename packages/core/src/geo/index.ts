/**
 * 轨迹文件统一入口（规格 §A6 支持 GPX / TCX / KML / KMZ / FIT）
 *
 * 对外只有两个函数：
 *  - `detectTrackFormat(filename, bytes?)` 判断格式
 *  - `parseTrackFile(filename, bytes)` 解析出 `ParsedTrack`
 *
 * 识别策略：**先看内容，再看扩展名**。
 * 只看扩展名会被"改了名的 KML""zip 里塞的 gpx"骗到；
 * 先看内容能少走很多弯路，扩展名只作为兜底。
 */

import { parseFit } from './fit.ts';
import { parseGpx } from './gpx.ts';
import { parseKml } from './kml.ts';
import { parseKmz } from './kmz.ts';
import { parseTcx } from './tcx.ts';
import { TrackParseError, type ParsedTrack, type TrackFormat } from './types.ts';

export * from './types.ts';
export * from './geo.ts';
export { parseGpx } from './gpx.ts';
export { parseTcx } from './tcx.ts';
export { parseKml } from './kml.ts';
export { parseKmz } from './kmz.ts';
export { parseFit, crc16Fit, FIT_EPOCH_UNIX_SECONDS } from './fit.ts';
export { parseXml, findAll, findFirst, child, attr, textOf, numAttr, type XmlNode } from './xml.ts';
export { readZipEntries, type ZipEntry } from './zip.ts';

/** 格式对应的中文名（导入界面用） */
export const TRACK_FORMAT_LABELS: Record<TrackFormat, string> = {
  gpx: 'GPX 轨迹',
  tcx: 'TCX 活动',
  kml: 'KML 轨迹',
  kmz: 'KMZ 压缩包',
  fit: 'FIT 运动记录',
};

/** 支持的扩展名 */
export const SUPPORTED_TRACK_EXTENSIONS = ['gpx', 'tcx', 'kml', 'kmz', 'fit'] as const;

/**
 * 判断轨迹文件格式。
 * @param filename 文件名（用于扩展名兜底）
 * @param bytes   文件内容（用于内容嗅探；可选但强烈建议传）
 */
export function detectTrackFormat(
  filename: string,
  bytes?: Uint8Array | string,
): TrackFormat | null {
  // ---- 1. 内容嗅探（最可靠）----
  if (bytes) {
    if (typeof bytes !== 'string') {
      // FIT：第 8–11 字节是 ".FIT"
      if (bytes.length >= 12) {
        const signature = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
        if (signature === '.FIT') return 'fit';
      }
      // KMZ：ZIP 魔数 PK\x03\x04
      if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return 'kmz';

      const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 2048)).toLowerCase();
      if (head.includes('<gpx')) return 'gpx';
      if (head.includes('trainingcenterdatabase')) return 'tcx';
      if (head.includes('<kml')) return 'kml';
    } else {
      const head = bytes.slice(0, 2048).toLowerCase();
      if (head.includes('<gpx')) return 'gpx';
      if (head.includes('trainingcenterdatabase')) return 'tcx';
      if (head.includes('<kml')) return 'kml';
    }
  }

  // ---- 2. 扩展名兜底 ----
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if ((SUPPORTED_TRACK_EXTENSIONS as readonly string[]).includes(ext)) {
    return ext as TrackFormat;
  }

  return null;
}

/**
 * 解析轨迹文件。
 *
 * @param filename 文件名（用于日志与格式兜底判断）
 * @param bytes   文件内容（文本格式也可直接传字符串）
 */
export function parseTrackFile(filename: string, bytes: Uint8Array | string): ParsedTrack {
  if (bytes instanceof Uint8Array) {
    if (bytes.length === 0) throw new TrackParseError('empty_file', '文件是空的');
  } else if (bytes.trim() === '') {
    throw new TrackParseError('empty_file', '文件是空的');
  }

  const format = detectTrackFormat(filename, bytes);
  if (!format) {
    throw new TrackParseError(
      'unsupported_extension',
      `暂不支持这种轨迹文件（${filename.split('.').pop() ?? '未知扩展名'}）。` +
        '目前支持 GPX / TCX / KML / KMZ / FIT；如果是小米手环数据，请改用「导入数据」页的 MiFitness CSV。',
    );
  }

  const asText = () => (typeof bytes === 'string' ? bytes : new TextDecoder('utf-8').decode(bytes));
  const asBinary = (): Uint8Array =>
    typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;

  switch (format) {
    case 'gpx':
      return parseGpx(asText());
    case 'tcx':
      return parseTcx(asText());
    case 'kml':
      return parseKml(asText());
    case 'kmz':
      return parseKmz(asBinary());
    case 'fit':
      return parseFit(asBinary());
  }
}

/**
 * 供 Next.js `File` / `Blob` 使用的包装。
 * 注意：要在 Node 侧（Route Handler）调用，因为 FIT 是二进制。
 */
export async function parseTrackFileFromBlob(file: File): Promise<ParsedTrack> {
  const buffer = await file.arrayBuffer();
  return parseTrackFile(file.name, new Uint8Array(buffer));
}

/** 是否是受支持的轨迹文件（上传前的快速校验，避免白等一次解析） */
export function isTrackFile(filename: string): boolean {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  return (SUPPORTED_TRACK_EXTENSIONS as readonly string[]).includes(ext);
}