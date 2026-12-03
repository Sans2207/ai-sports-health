/**
 * KMZ 解析（规格 §A6）
 *
 * KMZ = ZIP 包，里面通常有一个 `doc.kml`。
 * 少数码表导出的是"改名的 KML"，所以这里也做内容嗅探：
 * 以 `PK\x03\x04` 开头按 ZIP 处理，否则直接按 KML 处理。
 */

import { parseKml } from './kml.ts';
import { TrackParseError, type ParsedTrack } from './types.ts';
import { readZipEntries } from './zip.ts';

/** 解析 KMZ（二进制内容） */
export function parseKmz(bytes: Uint8Array): ParsedTrack {
  if (bytes.length === 0) throw new TrackParseError('empty_file', '文件是空的');

  // 不是 ZIP —— 当成普通 KML 处理（很多工具导出时只是改了扩展名）
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    return parseKml(decodeUtf8(bytes));
  }

  let entries;
  try {
    entries = readZipEntries(bytes, (name) => name.toLowerCase().endsWith('.kml'));
  } catch (error) {
    throw new TrackParseError('corrupted', `KMZ 读取失败：${(error as Error).message}`);
  }

  if (entries.length === 0) {
    throw new TrackParseError('corrupted', '这个 KMZ 里没有找到 .kml 文件');
  }

  // 优先 doc.kml（Google Earth 规范），否则取第一个
  const preferred = entries.find((e) => e.name.toLowerCase().endsWith('doc.kml')) ?? entries[0]!;

  return parseKml(decodeUtf8(preferred.data));
}

/** UTF-8 解码（容错：遇到坏字节用替换字符而不是抛错） */
function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}