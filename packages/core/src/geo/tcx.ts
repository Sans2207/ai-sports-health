/**
 * TCX 解析（Garmin / Polar / 部分安卓码表导出的活动文件）
 *
 * 结构：`<TrainingCenterDatabase><Activities><Activity><Lap><Track><Trackpoint>`
 * 注意几个坑：
 *  - 经纬度是 `<LatitudeDegrees>` / `<LongitudeDegrees>` 这样的**文本子元素**，不是属性
 *  - 经纬度顺序容易写反，这里严格按 LatitudeDegrees → lat
 *  - 一个 Activity 可能有多段 Lap，要全部接起来
 */

import { summarizeTrack } from './geo.ts';
import { TrackParseError, type ParsedTrack, type TrackPoint } from './types.ts';
import { attr, child, findAll, findFirst, parseXml, textOf, type XmlNode } from './xml.ts';

/** 解析 TCX 文本 */
export function parseTcx(source: string): ParsedTrack {
  if (!source.trim()) throw new TrackParseError('empty_file', '文件是空的');

  let root: XmlNode;
  try {
    root = parseXml(source);
  } catch (error) {
    throw new TrackParseError('bad_format', `这不是有效的 TCX 文件：${(error as Error).message}`);
  }

  if (root.name !== 'trainingcenterdatabase') {
    throw new TrackParseError('bad_format', `期望根节点是 <TrainingCenterDatabase>，实际是 <${root.name}>`);
  }

  const warnings: string[] = [];
  const activities = findAll(root, 'activity');
  if (activities.length > 1) {
    warnings.push(`这个文件里有 ${activities.length} 个活动，只解析了第一个`);
  }

  const activity = activities[0];
  if (!activity) throw new TrackParseError('no_track_points', '这个 TCX 里没有找到活动记录');

  const trackpoints = findAll(activity, 'trackpoint');
  const points = trackpoints.map(readPoint);

  const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (valid.length !== points.length) {
    warnings.push(`有 ${points.length - valid.length} 个轨迹点缺经纬度，已跳过`);
  }

  if (valid.length < 2) {
    throw new TrackParseError('no_track_points', '这个 TCX 里没有足够的轨迹点（至少需要 2 个）');
  }

  return summarizeTrack(valid, 'tcx', textOf(child(activity, 'name')) || null, warnings);
}

/** 读一个 `<Trackpoint>` */
function readPoint(node: XmlNode): TrackPoint {
  // <Position> 可能缺失（少数设备只写经纬度文本），所以这里要判空
  const position = child(node, 'position');
  const point: TrackPoint = {
    lat: position ? readNumber(child(position, 'latitudedegrees')) ?? Number.NaN : Number.NaN,
    lng: position ? readNumber(child(position, 'longitudedegrees')) ?? Number.NaN : Number.NaN,
  };

  point.ele = readNumber(child(node, 'altitudemeters'));
  point.distanceM = readNumber(child(node, 'distancemeters'));

  const timeNode = child(node, 'time');
  if (timeNode) {
    const ms = Date.parse(textOf(timeNode));
    if (Number.isFinite(ms)) point.timeMs = ms;
  }

  const hrNode = findFirst(node, 'heartratebpm');
  if (hrNode) point.hr = readNumber(findFirst(hrNode, 'value'));

  point.cadence = readNumber(child(node, 'cadence'));

  // 有些设备把心率直接写成 <HeartRateBpm bpm="123"/>（属性形式）
  if (point.hr == null) {
    const hrRaw = attr(node, 'heartratebpm');
    const value = hrRaw ? Number(hrRaw) : Number.NaN;
    if (Number.isFinite(value)) point.hr = value;
  }

  return point;
}

/** 读子节点的数字文本 */
function readNumber(node: XmlNode | undefined): number | undefined {
  if (!node) return undefined;
  const value = Number(textOf(node));
  return Number.isFinite(value) ? value : undefined;
}