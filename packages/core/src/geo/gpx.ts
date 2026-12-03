/**
 * GPX 解析（规格 §A6 支持的文件格式之一）
 *
 * 覆盖：
 *  - `<trk><trkseg><trkpt>`（主流；多段会自动接起来）
 *  - `<rte><rtept>`（路线文件，部分码表导出用这种）
 *  - 海拔 `<ele>`、时间 `<time>`
 *  - 心率/步频/温度：`<extensions>` 下的 `gpxtpx:hr` / `cad` / `atemp`
 *    （Garmin 用 TrackPointExtension 包裹，Strava 直接放 extensions 下，两种都认）
 */

import { summarizeTrack } from './geo.ts';
import { TrackParseError, type ParsedTrack, type TrackPoint } from './types.ts';
import { attr, child, findAll, findFirst, numAttr, parseXml, textOf, type XmlNode } from './xml.ts';

/** 解析 GPX 文本 */
export function parseGpx(source: string): ParsedTrack {
  if (!source.trim()) throw new TrackParseError('empty_file', '文件是空的');

  let root: XmlNode;
  try {
    root = parseXml(source);
  } catch (error) {
    throw new TrackParseError('bad_format', `这不是有效的 GPX 文件：${(error as Error).message}`);
  }

  if (root.name !== 'gpx') {
    throw new TrackParseError('bad_format', `期望根节点是 <gpx>，实际是 <${root.name}>`);
  }

  const warnings: string[] = [];
  const points: TrackPoint[] = [];

  // ---- 轨迹段 ----
  const segments = findAll(root, 'trkseg');
  const trkpts = segments.flatMap((seg) => seg.children.filter((c) => c.name === 'trkpt'));

  // ---- 路线点（没有 trkseg 时的退路）----
  if (trkpts.length === 0) {
    points.push(...findAll(root, 'rtept').map(readPoint));
    if (points.length > 0) warnings.push('这个文件里只有路线点（rtept），没有分段轨迹（trkseg），配速可能不准');
  } else {
    points.push(...trkpts.map(readPoint));
  }

  const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (valid.length !== points.length) {
    warnings.push(`有 ${points.length - valid.length} 个轨迹点坐标不合法，已跳过`);
  }

  if (valid.length < 2) {
    throw new TrackParseError('no_track_points', '这个 GPX 里没有足够的轨迹点（至少需要 2 个）');
  }

  // 名字：第一个 trk 的 name，其次 metadata/name
  const trk = findFirst(root, 'trk');
  const name = textOf(child(trk ?? root, 'name')) || textOf(findFirst(root, 'metadata')) || null;

  return summarizeTrack(valid, 'gpx', name, warnings);
}

/** 读一个 `<trkpt>` / `<rtept>` */
function readPoint(node: XmlNode): TrackPoint {
  const point: TrackPoint = {
    lat: numAttr(node, 'lat') ?? Number.NaN,
    lng: numAttr(node, 'lon') ?? Number.NaN,
  };

  const ele = child(node, 'ele');
  if (ele) {
    const value = Number(textOf(ele));
    if (Number.isFinite(value)) point.ele = value;
  }

  const time = child(node, 'time');
  if (time) {
    const ms = Date.parse(textOf(time));
    if (Number.isFinite(ms)) point.timeMs = ms;
  }

  // extensions 里可能包一层 TrackPointExtension，也可能直接放 hr
  const extensions = child(node, 'extensions');
  if (extensions) {
    point.hr = readNumber(findFirst(extensions, 'hr'));
    point.cadence = readNumber(findFirst(extensions, 'cad'));
    point.temp = readNumber(findFirst(extensions, 'atemp')) ?? readNumber(findFirst(extensions, 'temp'));
  }

  // 少数厂商（Garmin 在 CoursePoint 里）把 hr 直接放在 trkpt 下
  point.hr ??= readNumber(child(node, 'hr'));
  point.cadence ??= readNumber(child(node, 'cad'));

  return point;
}

/** 读节点里的数字，非法返回 undefined */
function readNumber(node: XmlNode | undefined): number | undefined {
  if (!node) return undefined;
  const value = Number(textOf(node));
  return Number.isFinite(value) ? value : undefined;
}