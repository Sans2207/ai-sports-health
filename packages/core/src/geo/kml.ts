/**
 * KML 解析（规格 §A6）
 *
 * 覆盖三种常见形态（Google Earth / Strava / 高德导出的轨迹）：
 *  1. `<Placemark><LineString><coordinates>` —— 整条线在一个节点里
 *  2. `<Placemark><gx:Track>` —— `<when>` 与 `<gx:coord>` 交替出现
 *  3. `<Placemark><MultiGeometry>` 下多个 LineString（分段）
 *
 * ⚠️ KML 的坐标顺序是 **经度,纬度[,海拔]**（和 GeoJSON 一致，和 GPX 相反），
 * 这是最容易写错的地方，已在下面明确标注。
 */

import { summarizeTrack } from './geo.ts';
import { TrackParseError, type ParsedTrack, type TrackPoint } from './types.ts';
import { child, findAll, parseXml, textOf, type XmlNode } from './xml.ts';

/** 解析 KML 文本 */
export function parseKml(source: string): ParsedTrack {
  if (!source.trim()) throw new TrackParseError('empty_file', '文件是空的');

  let root: XmlNode;
  try {
    root = parseXml(source);
  } catch (error) {
    throw new TrackParseError('bad_format', `这不是有效的 KML 文件：${(error as Error).message}`);
  }

  if (root.name !== 'kml' && root.name !== 'document') {
    throw new TrackParseError('bad_format', `期望根节点是 <kml>，实际是 <${root.name}>`);
  }

  const warnings: string[] = [];
  const points: TrackPoint[] = [];
  let name: string | null = null;

  const placemarks = findAll(root, 'placemark');
  if (placemarks.length === 0) {
    throw new TrackParseError('no_track_points', '这个 KML 里没有找到 Placemark（地标）');
  }
  if (placemarks.length > 1) {
    warnings.push(`这个文件里有 ${placemarks.length} 个地标，只拼接了它们的轨迹线`);
  }

  for (const placemark of placemarks) {
    name ??= textOf(child(placemark, 'name')) || null;

    // 形态 1/3：LineString（含 MultiGeometry 里的）
    for (const line of findAll(placemark, 'linestring')) {
      points.push(...readLineString(line));
    }

    // 形态 2：gx:Track
    for (const track of findAll(placemark, 'track')) {
      points.push(...readGxTrack(track));
    }
  }

  const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (valid.length !== points.length) {
    warnings.push(`有 ${points.length - valid.length} 个坐标不合法，已跳过`);
  }

  if (valid.length < 2) {
    throw new TrackParseError('no_track_points', '这个 KML 里没有足够的轨迹点（至少需要 2 个）');
  }

  return summarizeTrack(valid, 'kml', name, warnings);
}

/** 读 `<LineString><coordinates>` */
function readLineString(node: XmlNode): TrackPoint[] {
  const raw = textOf(child(node, 'coordinates'));
  if (!raw) return [];

  const points: TrackPoint[] = [];
  for (const entry of raw.split(/\s+/)) {
    if (!entry) continue;

    const parts = entry.split(',').map((p) => Number(p.trim()));
    const [lng, lat, ele] = parts;

    // 顺序：KML 是 经度,纬度[,海拔]
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    points.push({
      lng: lng!,
      lat: lat!,
      ...(Number.isFinite(ele) ? { ele: ele! } : {}),
    });
  }

  return points;
}

/**
 * 读 `<gx:Track>`：`<when>` 与 `<gx:coord>` 严格交替，
 * 所以要把子节点按顺序 zip 起来，而不是分别找。
 */
function readGxTrack(node: XmlNode): TrackPoint[] {
  const points: TrackPoint[] = [];

  let pendingTime: number | null = null;

  for (const item of node.children) {
    if (item.name === 'when') {
      const ms = Date.parse(textOf(item));
      pendingTime = Number.isFinite(ms) ? ms : null;
      continue;
    }

    // gx:coord 的本地名就是 coord
    if (item.name !== 'coord') continue;

    const parts = textOf(item).split(/\s+/).map(Number);
    const [lng, lat, ele] = parts;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      pendingTime = null;
      continue;
    }

    points.push({
      lng: lng!,
      lat: lat!,
      ...(Number.isFinite(ele) ? { ele: ele! } : {}),
      ...(pendingTime != null ? { timeMs: pendingTime } : {}),
    });
    pendingTime = null;
  }

  return points;
}