/**
 * 时序数据解码器入口 —— 纯函数、零 IO、不写数据库。
 *
 * ## 格式依据（务必先读）
 *
 * 本文件的一切字段/偏移/位分配来自 **`docs/设备桥-时序格式.md`**（小米运动健康 APK 反编译结论，
 * 由 task-4 产出），并交叉参考了公开资料（Habr·Band 10）。**尚未用真机字节验证**：
 * 文档 §9 逐条列出了未确证项，本实现用 `unsupported` / `issues` / `invalidFields` /
 * `unsupportedFields` 显式暴露它们，**没有用"应该"补齐字段**。
 *
 * ## FitnessID 数值说明（别把两个概念混用）
 *
 *  - 协议命令枚举 `FITNESS_ID`（`../protocol/wear.ts` → `@ash/band-protocol`）：1=今日 id 列表、
 *    2=历史 id 列表、4=按 id 请求、5=确认、41=`syncSleepResult`、50=`wearSportDataV2A`……
 *    这是**握手/命令**用的 protobuf 包 id，不是文件 id；
 *  - 设备的**文件 id** 是 7 字节结构（doc §3.2）：`u32 时间戳 + int8 时区(15min) + u8 版本 +
 *    u8 类型字节`；"id 数值"= 第 6 字节（doc §5.1），本模块结果里的 `id` / `sourceIdByte` 就是它。
 *    daily 的 byte6 = `dailyType<<2 | fileType`（日记录 0x00、日汇总 0x01、夜间睡眠 0x0C、
 *    全天睡眠 0x1C/0x20、点测 0x18…）；sport 的 byte6 = `0x80 | sportType<<2 | fileType`。
 *
 * ## 支持范围（宁可少解也不要解码错）
 *
 * 已实现（文档给全了结构与字段表）：
 *  ① 日记录 dailyType=0 fileType=0（v2+，14-bit 位打包步数 / 心率 / 血氧）
 *  ④ 日汇总 dailyType=0 fileType=1（全字段表 + version 占位）
 *  ② 夜间睡眠 dailyType=3（报告 + 切换点分段，最后一点不成段）
 *  ③ 全天睡眠 dailyType=7/8（报告 + HR/SpO2/鼾声嵌套采样块 + 未解析源数据保留；v6 HRV 宽度未知 → unsupported）
 *  ⑤ 点测 dailyType=6（v1 固定长度 / v2-3 打包长度）
 *
 * 明确 unsupported（不猜）：sport 全部（§5.3 只给解析器映射，没给 sport 的 data_valid 长度表 /
 * 逐运动类型字段表，§9-10）、白天小睡（报告布局未确证，§7.4）、用户档案、异常心率、体重体脂、
 * 心电、体温测量、ECG default 分支（字段表未在文档给出）。
 *
 * ## 未验证项（逐条对应 docs/设备桥-时序格式.md §9）
 *
 *  - §9-1 一切结论缺真机字节回归（含 CRC 算法/覆盖范围、跳过字节、data_valid 实际取值）；
 *  - §9-2 server id 与 validity 之间那 1 字节的真实值/语义（本实现只记录 skipByte，不校验值）；
 *  - §9-3 设备实际使用的 version 档位（本实现按 §5.2 表查 validityLen，-1 即 unsupported）；
 *  - §9-4 时间戳基准/换算方向（做成 ctx.timestampMode，默认 §4 推荐公式，未定稿）；
 *  - §9-5 字段位宽/单位未逐项核对（日记录 v1 不实现；其余 Raw 字段保留原始整数）；
 *  - §9-6 全天睡眠 sleepSrcBytes（保留为 unparsed 原始字节，不解析）；
 *  - §9-7 sleepState 数值语义（未知值保留原值并标 invalidFields）；
 *  - §9-8 嵌套采样块 sampleUnit 单位（不换算间隔，只输出原始数组）；
 *  - §9-9/§9-10 sport/GPS 字段表未在文档展开（整类 unsupported）。
 *
 * ## 时间/时区
 *
 * 时间戳单位秒、时区单位 15 分钟（doc §4）。doc §4 两个换算方向矛盾且未定稿（§9-4），
 * 所以换算做成 `ctx.timestampMode`（默认 `recommended`：`utcSec = fileTs - tzIn15Min*900`），
 * 并且每条记录都保留 `rawFileTsSec` / `tzIn15Min` / `timestampUtcSec` 便于回溯与改算法。
 */

import { describeFailure, failUnsupported, isFitnessDecodeError } from './errors.ts';
import type { FitnessDecodeError } from './errors.ts';
import { assertTimestampSec } from './time.ts';
import { decodeContainer } from './container.ts';
import type { ContainerOptions, ParsedFitnessHeader } from './container.ts';
import { parseDailyRecord } from './parsers/daily-record.ts';
import { parseDailyReport } from './parsers/daily-report.ts';
import { parseNightSleep } from './parsers/night-sleep.ts';
import { parseAllDaySleep } from './parsers/all-day-sleep.ts';
import { parseManualMeasure } from './parsers/manual-measure.ts';
import type { DecodeContext, DecodeResult, DecodeStatus, ParserOutput } from './types.ts';

/** 按容器头分派到具体解析器；未知/未确证结构一律 unsupported（doc §10.4：不 fallback） */
function parseByKind(header: ParsedFitnessHeader, ctx: DecodeContext): ParserOutput {
  if (header.dataType === 1) {
    failUnsupported(
      'sport-unsupported',
      'sport 文件（运动记录/汇总/GPS/恢复心率）在 docs §5.3 只有解析器映射，没有 data_valid 长度表与逐运动类型字段表（§9-10），按不支持处理',
    );
  }
  const dailyType = header.dailyType ?? -1;
  switch (dailyType) {
    case 0:
      if (header.fileType === 0) return parseDailyRecord(header, ctx);
      if (header.fileType === 1) return parseDailyReport(header, ctx);
      failUnsupported('daily-filetype-unknown', `dailyType=0 的 fileType=${String(header.fileType)} 未在 doc §5.2 映射表里`);
    // eslint-disable-next-line no-fallthrough -- failUnsupported 是 never
    case 2:
      failUnsupported(
        'daytime-sleep-layout-unconfirmed',
        '白天小睡 DaytimeSleepParser（dailyType=2）：切换点结构已知，但报告记录是否含 sleepDuration、宽度多少未逐项核对（doc §7.4/§9-5），按不支持处理（宁可少解）',
      );
    // eslint-disable-next-line no-fallthrough
    case 3:
      return parseNightSleep(header, ctx);
    case 5:
      failUnsupported('user-profile-unsupported', '用户档案 UserProfileParser（dailyType=5）字段表未在 doc 中给出（§5.2）');
    // eslint-disable-next-line no-fallthrough
    case 6:
      return parseManualMeasure(header, ctx);
    case 7:
    case 8:
      return parseAllDaySleep(header, ctx);
    case 9:
      failUnsupported('abnormal-heart-rate-unsupported', '异常心率 AbnormalRecordParser（dailyType=9）字段表未在 doc 中给出（§5.2）');
    // eslint-disable-next-line no-fallthrough
    case 10:
      failUnsupported('weight-unsupported', '体重体脂 WeightRecordParser（dailyType=10）字段表未在 doc 中给出（§5.2）');
    // eslint-disable-next-line no-fallthrough
    case 11:
      failUnsupported('ecg-measure-unsupported', '心电测量 EcgMeasureParser（dailyType=11）字段表未在 doc 中给出（§5.2）');
    // eslint-disable-next-line no-fallthrough
    case 12:
      failUnsupported('temperature-unsupported', '体温测量 TemperatureMeasureParser（dailyType=12）字段表未在 doc 中给出（§5.2）');
    // eslint-disable-next-line no-fallthrough
    case 31:
      failUnsupported(
        'ecg-report-default-unsupported',
        'ECG 记录/报告（dailyType=31，走 DailyReportParser default 分支但 validity 用 ECG 表）字段表未在 doc 中给出（§5.2）',
      );
    // eslint-disable-next-line no-fallthrough
    default:
      failUnsupported('unknown-daily-id', `未知每日数据结构 dailyType=${String(dailyType)}，不猜测（doc §10.4）`);
  }
}

function containerOptionsFrom(ctx: DecodeContext): ContainerOptions {
  const options: ContainerOptions = {};
  if (ctx.form !== undefined) options.form = ctx.form;
  if (ctx.dataType !== undefined) options.dataType = ctx.dataType;
  if (ctx.dailyType !== undefined) options.dailyType = ctx.dailyType;
  if (ctx.fileType !== undefined) options.fileType = ctx.fileType;
  return options;
}

function failureResult(file: Uint8Array, status: Exclude<DecodeStatus, 'ok'>, issues: string[]): DecodeResult {
  return {
    status,
    id: -1,
    records: [],
    unsupported: status === 'unsupported',
    issues,
    rawBytes: file,
  };
}

/**
 * 解码一条历史数据文件。
 *
 * 输入是**已去掉外层帧、已通过分片 CRC** 的文件字节（通常是 `assembleFitnessChunks(...).bytes`），
 * 形态可以是设备原始的 7B 本地 id，也可以是 APK 解析器形态的 server id（需按 ctx 传类型提示）。
 *
 * 严格全有或全无：任何结构/长度/时间戳错误 → `status:'invalid'` 且 `records: []`；
 * 未知 id/版本/未确证结构 → `status:'unsupported'` 且 `records: []`，`rawBytes` 始终保留。
 */
export function decodeFitnessFile(file: Uint8Array, ctx: DecodeContext = {}): DecodeResult {
  const container = decodeContainer(file, containerOptionsFrom(ctx));
  if (container.kind !== 'ok') {
    const result = failureResult(file, container.kind, [`${container.code}: ${container.reason}`]);
    if (container.localId !== undefined) {
      result.localId = container.localId;
      result.id = container.localId.typeByte;
      result.formatVersion = container.localId.version;
    }
    if (ctx.crcVerified !== undefined) result.crcVerified = ctx.crcVerified;
    return result;
  }

  const header = container;
  const base: DecodeResult = {
    status: 'ok',
    id: header.localId.typeByte,
    formatVersion: header.formatVersion,
    records: [],
    unsupported: false,
    issues: [],
    rawBytes: file,
    localId: header.localId,
    form: header.form,
    dataType: header.dataType,
    dailyType: header.dailyType,
    sportType: header.sportType,
    fileType: header.fileType,
    dataValid: header.dataValid,
    dataValidLen: header.dataValidLen,
    idLabel: header.idLabel,
    bodyOffset: header.dataStart,
    bodyLength: header.body.length,
  };
  if (ctx.crcVerified !== undefined) base.crcVerified = ctx.crcVerified;

  try {
    // 文件头时间戳本身先做窗口校验（doc §10.7 的"u32 上限"必须整条拒收）
    assertTimestampSec(header.timestampSec, '文件头时间戳');
    const output = parseByKind(header, ctx);
    base.records = output.records;
    base.issues = output.issues;
    if (output.unparsed.length > 0) base.unparsed = output.unparsed;
    return base;
  } catch (error) {
    if (!isFitnessDecodeError(error)) {
      // 不把内部异常泄露给调用方；同时不产出任何记录（宁可判 invalid 也不交半条）
      base.status = 'invalid';
      base.issues = [`internal-error: ${error instanceof Error ? error.message : String(error)}`];
      base.records = [];
      return base;
    }
    return failureFromDecodeError(base, error);
  }
}

function failureFromDecodeError(base: DecodeResult, error: FitnessDecodeError): DecodeResult {
  return {
    ...base,
    status: error.kind,
    unsupported: error.kind === 'unsupported',
    records: [],
    issues: [describeFailure(error)],
  };
}
