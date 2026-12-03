/**
 * 轨迹文件解析测试（规格 §A6）
 *
 * 五种格式各有一份**真实结构的样本**（不是随手编的最小片段），
 * 另外覆盖几何计算、降级路径与格式嗅探的边界情况。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  TrackParseError,
  boundsOf,
  detectTrackFormat,
  downsampleTrack,
  elevationChange,
  crc16Fit,
  haversineDistanceM,
  isTrackFile,
  needsRenderConfirmation,
  parseFit,
  parseGpx,
  parseKml,
  parseKmz,
  parseTcx,
  parseTrackFile,
  parseXml,
  segmentPacesSecPerKm,
  smoothSeries,
  summarizeTrack,
  totalDistanceM,
  trackDurationS,
  trackToGeoJson,
  type TrackPoint,
} from '../src/geo/index.ts';

/* ================================================================== */
/* 样本：GPX                                                          */
/* ================================================================== */

const GPX_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garmin Connect" xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata><time>2026-10-14T01:00:00Z</time></metadata>
  <trk>
    <name>晨跑</name>
    <type>running</type>
    <trkseg>
      <trkpt lat="39.908600" lon="116.397000">
        <ele>45.0</ele>
        <time>2026-10-14T01:00:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>132</gpxtpx:hr><gpxtpx:cad>84</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="39.909500" lon="116.398500">
        <ele>48.5</ele>
        <time>2026-10-14T01:04:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>148</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="39.910400" lon="116.400000">
        <ele>47.0</ele>
        <time>2026-10-14T01:08:00Z</time>
        <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>151</gpxtpx:hr><gpxtpx:atemp>22</gpxtpx:atemp></gpxtpx:TrackPointExtension></extensions>
      </trkpt>
    </trkseg>
    <trkseg>
      <trkpt lat="39.911500" lon="116.401500">
        <ele>52.0</ele>
        <time>2026-10-14T01:12:00Z</time>
      </trkpt>
    </trkseg>
  </trk>
</gpx>`;

/* ================================================================== */
/* 样本：TCX                                                          */
/* ================================================================== */

const TCX_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
  <Activities>
    <Activity Sport="Running">
      <Id>2026-10-13T23:00:00Z</Id>
      <Lap StartTime="2026-10-14T01:00:00Z">
        <TotalTimeSeconds>720.0</TotalTimeSeconds>
        <DistanceMeters>1500.0</DistanceMeters>
        <Track>
          <Trackpoint>
            <Time>2026-10-14T01:00:00Z</Time>
            <Position>
              <LatitudeDegrees>31.230400</LatitudeDegrees>
              <LongitudeDegrees>121.473700</LongitudeDegrees>
            </Position>
            <AltitudeMeters>10.0</AltitudeMeters>
            <DistanceMeters>0.0</DistanceMeters>
            <HeartRateBpm><Value>120</Value></HeartRateBpm>
            <Cadence>80</Cadence>
          </Trackpoint>
          <Trackpoint>
            <Time>2026-10-14T01:12:00Z</Time>
            <Position>
              <LatitudeDegrees>31.232000</LatitudeDegrees>
              <LongitudeDegrees>121.476000</LongitudeDegrees>
            </Position>
            <AltitudeMeters>14.0</AltitudeMeters>
            <DistanceMeters>1500.0</DistanceMeters>
            <HeartRateBpm><Value>138</Value></HeartRateBpm>
            <Cadence>82</Cadence>
          </Trackpoint>
        </Track>
      </Lap>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

/* ================================================================== */
/* 样本：KML（两种形态都测）                                          */
/* ================================================================== */

const KML_LINESTRING = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>骑行轨迹</name>
      <LineString>
        <coordinates>
          116.397000,39.908600,45
          116.398500,39.909500,48
          116.400000,39.910400,47
        </coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;

const KML_GX_TRACK = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Placemark>
    <name>带时间的轨迹</name>
    <gx:Track>
      <when>2026-10-14T01:00:00Z</when>
      <gx:coord>116.397000 39.908600 45</gx:coord>
      <when>2026-10-14T01:05:00Z</when>
      <gx:coord>116.398500 39.909500 46</gx:coord>
    </gx:Track>
  </Placemark>
</kml>`;

/* ================================================================== */
/* 构造器：ZIP（KMZ 用）、FIT                                          */
/* ================================================================== */

/** 造一个 stored（不压缩）的 ZIP，用来测 KMZ */
function buildZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: number[] = [];
  const central: number[] = [];
  let offset = 0;

  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];

  for (const file of files) {
    const nameBytes = [...encoder.encode(file.name)];
    const dataBytes = [...encoder.encode(file.content)];
    // 注意：我们的 KMZ 读取器不校验 CRC，这里填什么都能读通；给个合法值更像真实文件
    const crc = crc16Fit(new Uint8Array(dataBytes));

    // 本地文件头
    chunks.push(
      ...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), // 标志 + 压缩方式 0
      ...u16(0), ...u16(0), // 时间/日期
      ...u32(crc), ...u32(dataBytes.length), ...u32(dataBytes.length),
      ...u16(nameBytes.length), ...u16(0),
      ...nameBytes, ...dataBytes,
    );

    // 中央目录条目
    central.push(
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0),
      ...u32(crc), ...u32(dataBytes.length), ...u32(dataBytes.length),
      ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(offset),
      ...nameBytes,
    );

    offset += 30 + nameBytes.length + dataBytes.length;
  }

  const centralStart = offset;
  const centralSize = central.length;

  // EOCD
  const eocd = [
    ...u32(0x06054b50), ...u16(0), ...u16(0),
    ...u16(files.length), ...u16(files.length),
    ...u32(centralSize), ...u32(centralStart), ...u16(0),
  ];

  return new Uint8Array([...chunks, ...central, ...eocd]);
}

/** 造一个 FIT 文件：header(14) + record 定义消息 + N 条 record 数据消息 */
function buildFit(points: Array<{ lat: number; lng: number; ele: number; hr: number; timestamp: number }>): Uint8Array {
  const FIT_EPOCH = 631065600;
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];

  const definition = [
    0x40, // 记录头：定义消息，localMessageType=0
    0x00, // reserved
    0x00, // architecture = 0（小端）
    ...u16(20), // global message = record
    0x05, // 字段数
    // [字段号, 字节数, 基类型]
    253, 4, 0x86, // timestamp (uint32)
    0, 4, 0x85, // position_lat (sint32)
    1, 4, 0x85, // position_long (sint32)
    2, 2, 0x84, // altitude (uint16)
    3, 1, 0x82, // heart_rate (uint8)
  ];

  const records: number[] = [];
  for (const point of points) {
    const semicircle = (deg: number) => Math.round((deg * 2 ** 31) / 180);
    const ts = point.timestamp - FIT_EPOCH;
    records.push(
      0x20, // 记录头：数据消息（bit7-5），bits3-0 = 本地消息类型 0
      ...u32(ts), // 完整时间戳就放在 field 253 里（普通头不带时间偏移）
      ...u32(semicircle(point.lat) >>> 0),
      ...u32(semicircle(point.lng) >>> 0),
      ...u16(Math.round((point.ele + 500) * 5)),
      point.hr & 0xff,
    );
  }

  const body = new Uint8Array([...definition, ...records]);
  const header = new Uint8Array([
    14, 0x20, 0x00, 0x00, // 头长度 / 协议 / profile
    ...u32(body.length), // 数据长度
    0x2e, 0x46, 0x49, 0x54, // ".FIT"
    0x00, 0x00, // CRC 占位
  ]);
  const crc = crc16Fit(header, 0, 12);
  header[12] = crc & 0xff;
  header[13] = (crc >> 8) & 0xff;

  const out = new Uint8Array(header.length + body.length);
  out.set(header, 0);
  out.set(body, header.length);
  return out;
}

/* ================================================================== */
/* GPX                                                                */
/* ================================================================== */

test('GPX · 解析轨迹点、海拔、时间、心率、步频', () => {
  const track = parseGpx(GPX_SAMPLE);

  assert.equal(track.format, 'gpx');
  assert.equal(track.name, '晨跑');
  assert.equal(track.points.length, 4, '两个 trkseg 的点要接起来');
  assert.equal(track.points[0]!.lat, 39.9086);
  assert.equal(track.points[0]!.lng, 116.397);
  assert.equal(track.points[0]!.ele, 45);
  assert.equal(track.points[0]!.hr, 132);
  assert.equal(track.points[0]!.cadence, 84);
  assert.equal(track.points[2]!.temp, 22);
});

test('GPX · 时长与距离算得对', () => {
  const track = parseGpx(GPX_SAMPLE);

  // 01:00 → 01:12 共 720 秒
  assert.equal(track.durationS, 720);
  // 三段各约 150m/180m/160m，总计约 0.5km
  assert.ok(track.distanceKm > 0.4 && track.distanceKm < 0.7, `实际 ${track.distanceKm}`);
  assert.equal(track.durationS, trackDurationS(track.points));
});

test('GPX · 平均心率与最高心率', () => {
  const track = parseGpx(GPX_SAMPLE);
  assert.equal(track.maxHr, 151);
  assert.equal(track.avgHr, Math.round((132 + 148 + 151) / 3));
});

test('GPX · 缺时间戳时给出明确提示而不是静默算错', () => {
  const noTime = `<gpx><trk><trkseg>
    <trkpt lat="39.90" lon="116.39"><ele>40</ele></trkpt>
    <trkpt lat="39.901" lon="116.391"><ele>42</ele></trkpt>
    <trkpt lat="39.902" lon="116.392"><ele>41</ele></trkpt>
  </trkseg></trk></gpx>`;

  const track = parseGpx(noTime);
  assert.equal(track.durationS, null);
  assert.ok(track.warnings.some((w) => w.includes('没有时间信息')));
});

test('GPX · 非 GPX 内容报 bad_format，点数不足报 no_track_points', () => {
  assert.throws(() => parseGpx('<kml></kml>'), (e: unknown) => e instanceof TrackParseError && e.reason === 'bad_format');
  assert.throws(
    () => parseGpx('<gpx><trk><trkseg><trkpt lat="39.9" lon="116.3"/></trkseg></trk></gpx>'),
    (e: unknown) => e instanceof TrackParseError && e.reason === 'no_track_points',
  );
  assert.throws(() => parseGpx('   '), (e: unknown) => e instanceof TrackParseError && e.reason === 'empty_file');
});

test('GPX · 坐标非法的点被跳过并计数', () => {
  const broken = `<gpx><trk><trkseg>
    <trkpt lat="39.90" lon="116.39"/>
    <trkpt lon="116.40"/>
    <trkpt lat="39.91" lon="116.40"/>
  </trkseg></trk></gpx>`;

  const track = parseGpx(broken);
  assert.equal(track.points.length, 2);
  assert.ok(track.warnings.some((w) => w.includes('坐标不合法')));
});

/* ================================================================== */
/* TCX                                                                */
/* ================================================================== */

test('TCX · 解析位置、时间、心率、步频（经纬度顺序不能反）', () => {
  const track = parseTcx(TCX_SAMPLE);

  assert.equal(track.format, 'tcx');
  assert.equal(track.points.length, 2);
  assert.equal(track.points[0]!.lat, 31.2304, '纬度来自 LatitudeDegrees');
  assert.equal(track.points[0]!.lng, 121.4737, '经度来自 LongitudeDegrees');
  assert.equal(track.points[0]!.ele, 10);
  assert.equal(track.points[0]!.hr, 120);
  assert.equal(track.points[0]!.cadence, 80);
  assert.equal(track.points[1]!.distanceM, 1500);
  assert.equal(track.durationS, 720);
});

/* ================================================================== */
/* KML / KMZ                                                          */
/* ================================================================== */

test('KML · LineString 的坐标是「经度,纬度」（与 GPX 相反）', () => {
  const track = parseKml(KML_LINESTRING);

  assert.equal(track.format, 'kml');
  assert.equal(track.name, '骑行轨迹');
  assert.equal(track.points.length, 3);
  assert.equal(track.points[0]!.lng, 116.397);
  assert.equal(track.points[0]!.lat, 39.9086);
  assert.equal(track.points[0]!.ele, 45);
  assert.equal(track.durationS, null, 'LineString 没有时间');
});

test('KML · gx:Track 能把 when 与 coord 按顺序配对', () => {
  const track = parseKml(KML_GX_TRACK);
  assert.equal(track.points.length, 2);
  assert.ok(track.points[0]!.timeMs != null);
  assert.ok(track.points[1]!.timeMs! - track.points[0]!.timeMs! === 5 * 60 * 1000);
  assert.equal(track.durationS, 300);
});

test('KMZ · 从 ZIP 里取出 doc.kml 再解析', () => {
  const kmz = buildZip([{ name: 'doc.kml', content: KML_LINESTRING }]);
  const track = parseKmz(kmz);

  assert.equal(track.format, 'kml');
  assert.equal(track.points.length, 3);
  assert.equal(track.name, '骑行轨迹');
});

test('KMZ · 兼容"只是改了扩展名的 KML"', () => {
  const fake = new TextEncoder().encode(KML_LINESTRING);
  const track = parseKmz(fake);
  assert.equal(track.points.length, 3);
});

test('KMZ · 里没有 kml 时报 corrupted', () => {
  const zip = buildZip([{ name: 'readme.txt', content: '空文件' }]);
  assert.throws(() => parseKmz(zip), (e: unknown) => e instanceof TrackParseError && e.reason === 'corrupted');
});

/* ================================================================== */
/* FIT                                                                */
/* ================================================================== */

test('FIT · 解析 record 消息（经纬度半圆、海拔缩放、心率）', () => {
  const base = Date.UTC(2026, 9, 14, 1, 0, 0) / 1000;
  const bytes = buildFit([
    { lat: 39.9086, lng: 116.397, ele: 45, hr: 130, timestamp: base },
    { lat: 39.9095, lng: 116.3985, ele: 48, hr: 145, timestamp: base + 120 },
    { lat: 39.9104, lng: 116.4, ele: 47, hr: 151, timestamp: base + 240 },
  ]);

  const track = parseFit(bytes);

  assert.equal(track.format, 'fit');
  assert.equal(track.points.length, 3);
  assert.ok(Math.abs(track.points[0]!.lat - 39.9086) < 1e-6, `纬度还原偏差 ${track.points[0]!.lat}`);
  assert.ok(Math.abs(track.points[0]!.lng - 116.397) < 1e-6);
  assert.ok(Math.abs(track.points[0]!.ele - 45) < 0.2);
  assert.equal(track.points[0]!.hr, 130);
  assert.equal(track.maxHr, 151);
});

test('FIT · 头部 CRC 正确时无告警，错误时给出告警但不中断', () => {
  const base = Date.UTC(2026, 9, 14) / 1000;
  const good = buildFit([
    { lat: 39.9, lng: 116.39, ele: 40, hr: 120, timestamp: base },
    { lat: 39.901, lng: 116.391, ele: 41, hr: 122, timestamp: base + 60 },
  ]);
  assert.equal(parseFit(good).warnings.length, 0);

  const bad = good.slice();
  bad[12] = (bad[12]! + 1) & 0xff; // 破坏 CRC
  const track = parseFit(bad);
  assert.equal(track.points.length, 2, 'CRC 坏了也要能读出点');
  assert.ok(track.warnings.some((w) => w.includes('CRC')));
});

test('FIT · 签名不对时明确报错', () => {
  const fake = new Uint8Array(20);
  fake.set([1, 2, 3, 4, 5, 6, 7, 8, 88, 89, 90, 91], 0);
  assert.throws(() => parseFit(fake), (e: unknown) => e instanceof TrackParseError && e.reason === 'bad_format');
});

/* ================================================================== */
/* 统一入口与格式嗅探                                                 */
/* ================================================================== */

test('统一入口 · 按内容优先识别格式（不只看扩展名）', () => {
  // 文件名叫 .txt，内容是 GPX → 仍然识别为 GPX
  assert.equal(detectTrackFormat('whatever.txt', GPX_SAMPLE), 'gpx');
  assert.equal(detectTrackFormat('a.gpx', GPX_SAMPLE), 'gpx');
  assert.equal(detectTrackFormat('a.tcx', TCX_SAMPLE), 'tcx');
  assert.equal(detectTrackFormat('a.kml', KML_LINESTRING), 'kml');
  // 真正的二进制垃圾：既没有 ".FIT" 签名也没有 XML 特征 → 识别不出
  assert.equal(detectTrackFormat('a.bin', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), null);

  const fit = buildFit([
    { lat: 39.9, lng: 116.39, ele: 40, hr: 120, timestamp: Date.UTC(2026, 9, 14) / 1000 },
    { lat: 39.901, lng: 116.391, ele: 41, hr: 122, timestamp: Date.UTC(2026, 9, 14) / 1000 + 60 },
  ]);
  assert.equal(detectTrackFormat('a.fit', fit), 'fit');
  assert.equal(detectTrackFormat('a.kmz', buildZip([{ name: 'doc.kml', content: KML_LINESTRING }])), 'kmz');
});

test('统一入口 · 不支持的扩展名给出可操作的中文提示', () => {
  assert.equal(detectTrackFormat('data.csv'), null);
  assert.equal(isTrackFile('data.csv'), false);
  assert.equal(isTrackFile('track.GPX'), true);

  assert.throws(
    () => parseTrackFile('data.csv', 'a,b,c'),
    (e: unknown) =>
      e instanceof TrackParseError &&
      e.reason === 'unsupported_extension' &&
      e.message.includes('MiFitness CSV'),
  );
});

test('统一入口 · parseTrackFile 能吃二进制（Uint8Array）', () => {
  const track = parseTrackFile(
    'x.kmz',
    buildZip([{ name: 'doc.kml', content: KML_LINESTRING }]),
  );
  assert.equal(track.points.length, 3);
});

/* ================================================================== */
/* 几何与统计                                                         */
/* ================================================================== */

test('Haversine 距离：1° 纬度约 111.19 km', () => {
  const d = haversineDistanceM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  assert.ok(Math.abs(d - 111195) < 50, `实际 ${d}`);
  assert.equal(haversineDistanceM({ lat: 39.9, lng: 116.4 }, { lat: 39.9, lng: 116.4 }), 0);
});

test('累计爬升会过滤 GPS 高程噪声（3m 以内抖动不算爬升）', () => {
  const noisy: TrackPoint[] = [
    { lat: 39.9, lng: 116.4, ele: 100 },
    { lat: 39.9001, lng: 116.4, ele: 101.5 },
    { lat: 39.9002, lng: 116.4, ele: 100.2 },
    { lat: 39.9003, lng: 116.4, ele: 110 },
    { lat: 39.9004, lng: 116.4, ele: 104 },
  ];
  const { gain, loss } = elevationChange(noisy);

  // 只有 100 → 110（+10）与 110 → 104（−6）是真实变化
  assert.equal(gain, 10);
  assert.equal(loss, 6);
});

test('配速分段与滑动平均（消除 GPS 抖动造成的碎段）', () => {
  const points: TrackPoint[] = Array.from({ length: 6 }, (_, i) => ({
    lat: 39.9 + i * 0.001,
    lng: 116.4,
    timeMs: Date.UTC(2026, 9, 14, 1, i * 1, 0),
  }));

  const paces = segmentPacesSecPerKm(points);
  assert.equal(paces.length, 5);
  assert.ok(paces.every((p) => p != null && p > 0));

  const smoothed = smoothSeries(paces, 3);
  assert.equal(smoothed.length, paces.length);
  assert.ok(smoothed.every((v) => v != null));
});

test('抽稀：超上限时均匀抽稀且保留终点（规格 §A6 的 3000 点门槛）', () => {
  const points: TrackPoint[] = Array.from({ length: 5000 }, (_, i) => ({ lat: 39.9 + i * 1e-5, lng: 116.4 }));

  assert.equal(needsRenderConfirmation(points.length), true);
  assert.equal(needsRenderConfirmation(3000), false, '正好 3000 不需要确认');

  const reduced = downsampleTrack(points, 1000);
  assert.ok(reduced.length <= 1001);
  assert.equal(reduced[reduced.length - 1]!.lat, points[points.length - 1]!.lat, '终点必须保留');
  assert.equal(downsampleTrack(points, 10000).length, 5000, '没超上限就原样返回');
});

test('GeoJSON 转换：顺序必须是 [经度, 纬度]', () => {
  const geo = trackToGeoJson([{ lat: 39.9, lng: 116.4, ele: 45 }]);
  assert.deepEqual(geo.features[0]!.geometry.coordinates[0], [116.4, 39.9, 45]);
  assert.equal(geo.features[0]!.properties.hasElevation, true);
});

test('包围盒用于地图自动缩放', () => {
  const box = boundsOf([
    { lat: 39.9, lng: 116.3 },
    { lat: 39.95, lng: 116.45 },
  ])!;
  assert.equal(box.south, 39.9);
  assert.equal(box.north, 39.95);
  assert.equal(box.west, 116.3);
  assert.equal(box.east, 116.45);
  assert.equal(boundsOf([]), null);
});

test('summarizeTrack · 无数据时给空轨迹而不是崩', () => {
  const empty = summarizeTrack([], 'gpx', null);
  assert.equal(empty.distanceKm, 0);
  assert.equal(empty.durationS, null);
  assert.equal(empty.avgPaceSecPerKm, null);
  assert.equal(totalDistanceM([]), 0);
});

/* ================================================================== */
/* 最小 XML 扫描器                                                    */
/* ================================================================== */

test('XML 扫描器 · 命名空间本地名、CDATA、实体、自闭合', () => {
  const root = parseXml(`<?xml version="1.0"?>
    <!-- 注释要跳过 -->
    <a:root xmlns:a="urn:x">
      <a:item id="1">值 &amp; 更多</a:item>
      <a:item id="2"><![CDATA[<不解析>]]></a:item>
      <a:empty/>
    </a:root>`);

  assert.equal(root.name, 'root');
  const items = root.children.filter((c) => c.name === 'item');
  assert.equal(items.length, 2);
  assert.equal(items[0]!.attrs.id, '1');
  assert.equal(items[0]!.text, '值 & 更多');
  assert.equal(items[1]!.text, '<不解析>');
  assert.equal(root.children.filter((c) => c.name === 'empty').length, 1);
});

test('XML 扫描器 · 属性可以用单引号', () => {
  const root = parseXml(`<trkpt lat='39.9' lon='116.4'/>`);
  assert.equal(root.name, 'trkpt');
  assert.equal(root.attrs.lat, '39.9');
});