/**
 * 轨迹解析的公共类型（规格 §3.1 A6「路线地图与轨迹」、§4.4）
 *
 * 解析器一律输出 `ParsedTrack`，界面层不需要知道来源格式。
 */

/** 一个轨迹点（已归一为十进制度） */
export interface TrackPoint {
  lat: number;
  lng: number;
  /** 海拔（米） */
  ele?: number;
  /** 时间戳（毫秒，UTC） */
  timeMs?: number;
  /** 心率（次/分） */
  hr?: number;
  /** 步频/踏频（rpm） */
  cadence?: number;
  /** 累计距离（米）——部分设备直接给，省得自己算 */
  distanceM?: number;
  /** 温度（℃） */
  temp?: number;
}

export type TrackFormat = 'gpx' | 'tcx' | 'kml' | 'kmz' | 'fit';

export interface ParsedTrack {
  format: TrackFormat;
  /** 轨迹名（GPX 的 trk/name、TCX 的 Activity Name 等） */
  name: string | null;
  points: TrackPoint[];
  /** 总距离（公里） */
  distanceKm: number;
  /** 运动时长（秒）；由时间戳推算，缺时间戳时为 null */
  durationS: number | null;
  /** 累计爬升（米） */
  elevationGainM: number;
  /** 累计下降（米） */
  elevationLossM: number;
  /** 平均配速（秒/公里）；缺距离或时长时为 null */
  avgPaceSecPerKm: number | null;
  /** 最高速度（km/h），仅在有时间戳与距离时可得 */
  maxSpeedKmh: number | null;
  /** 平均心率 / 最大心率 */
  avgHr: number | null;
  maxHr: number | null;
  /** 解析过程中的非致命问题（跳过的点数、缺时间戳等），要如实告知用户 */
  warnings: string[];
}

/** 解析失败时抛出，带一个可展示给用户的中文原因 */
export class TrackParseError extends Error {
  readonly reason:
    | 'empty_file'
    | 'bad_format'
    | 'unsupported_extension'
    | 'no_track_points'
    | 'corrupted';

  constructor(reason: TrackParseError['reason'], message: string) {
    super(message);
    this.name = 'TrackParseError';
    this.reason = reason;
  }
}

/** 空轨迹模板（解析成功但没有有效点时用不上，这里只为类型完整） */
export function emptyTrack(format: TrackFormat, name: string | null = null): ParsedTrack {
  return {
    format,
    name,
    points: [],
    distanceKm: 0,
    durationS: null,
    elevationGainM: 0,
    elevationLossM: 0,
    avgPaceSecPerKm: null,
    maxSpeedKmh: null,
    avgHr: null,
    maxHr: null,
    warnings: [],
  };
}