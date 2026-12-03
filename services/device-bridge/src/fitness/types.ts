/**
 * 时序数据解码器的公共类型（纯函数、零 IO）。
 *
 * 格式依据：`docs/设备桥-时序格式.md`（小米运动健康 APK 反编译结论）。
 * **尚未用真机字节验证**——所有常量/字段表都需要一份真实历史文件做回归（doc §9）。
 *
 * 边界（交接 §5.2/§5.3）：
 *  - 本模块只做「字节 → NormalizedRecord」的纯解码，不写数据库、不做入库、不新增 schema；
 *  - CRC 属于传输层（分片拼装），这里只做容器/记录层；`assembleFitnessChunks` 例外，
 *    它负责把 CRC 校验过的分片拼成一条文件字节（同属解码前置，仍不落盘）。
 */

/** 7 字节本地 id（doc §3.2） */
export const FITNESS_LOCAL_ID_LENGTH = 7;

/** 每个传输分片的 4 字节头：u16 LE total + u16 LE sequence（doc §2） */
export const FITNESS_CHUNK_HEADER_LENGTH = 4;

/** 文件尾部 CRC32 的长度（小端 4 字节，doc §2） */
export const FITNESS_CRC_LENGTH = 4;

/**
 * 文件时间戳的合理窗口（秒）：2010-01-01T00:00:00Z ~ 2100-01-01T00:00:00Z。
 *
 * 用途：识别 `u32` 上限（4294967295，约 2106 年）这类明显越界的损坏时间戳。
 * doc §10.7 要求单测覆盖「时间戳越界（u32 上限）」。窗口本身是工程判断，
 * 不是 APK 常量——真机样本一定落在窗口内，越界即视为文件损坏。
 */
export const MIN_FILE_TIMESTAMP_SEC = 1_262_304_000; // 2010-01-01T00:00:00Z
export const MAX_FILE_TIMESTAMP_SEC = 4_102_444_800; // 2100-01-01T00:00:00Z

/** 标准化记录种类。只列**文档确证过结构**的，未确证的一律 unsupported 不产出记录。 */
export type RecordKind =
  | 'daily_activity' // ①日记录（dailyType=0, fileType=0）
  | 'daily_report' // ④日汇总（dailyType=0, fileType=1）
  | 'night_sleep_report' // ②夜间睡眠报告（dailyType=3）
  | 'sleep_stage' // ②夜间睡眠分段（切换点连成的段）
  | 'all_day_sleep_report' // ③全天睡眠报告（dailyType=7/8）
  | 'sleep_heart_rate_sample' // ③全天睡眠内嵌心率采样块
  | 'sleep_spo2_sample' // ③全天睡眠内嵌血氧采样块
  | 'sleep_snore_sample' // ③全天睡眠内嵌鼾声采样块（float32）
  | 'manual_measure'; // ⑤点测（dailyType=6）

/** 记录值：数字 / 字符串（hex、枚举名）/ 布尔 / 数字数组 / null（未设置） */
export type RecordValue = number | string | boolean | number[] | null;

/** 7 字节本地 id 的结构视图（doc §3.2） */
export interface FitnessLocalId {
  /** u32 LE，文件时间戳（单位**秒**，doc §4） */
  readonly timestampSec: number;
  /** int8，时区偏移，单位 **15 分钟**（+08:00 → 32） */
  readonly tzIn15Min: number;
  /** u8，数据结构版本（也是解析器选表依据） */
  readonly version: number;
  /** u8，类型字节：bit7=dataType / bit2..6=type / bit0..1=fileType */
  readonly typeByte: number;
  /** bit7：0=daily，1=sport */
  readonly dataType: 0 | 1;
  /** bit2..6：dailyType 或 sportType */
  readonly type: number;
  /** bit0..1：fileType */
  readonly fileType: number;
  /** 原始 7 字节（server id 形态时是按 §3.2 重建的**规范编码**，不是设备原始字节） */
  readonly bytes: Uint8Array;
}

/**
 * 一条标准化记录。所有字段都能回溯到原始字节：
 *  - `sourceId`：原始 7 字节 id 的结构视图；
 *  - `rawOffset`：记录数据在 **body**（`data_valid` 之后）内的偏移；
 *  - `rawLength`：记录占用的字节数。
 */
export interface NormalizedRecord {
  kind: RecordKind;
  /** 记录起始时间，epoch **毫秒**（按 ctx 的换算模式，默认 doc §4 推荐公式） */
  startTs: number;
  /** 记录结束时间（分段/区间类记录才有） */
  endTs?: number;
  /** 文件 id 里的时区（15 分钟单位），原样保留便于回溯 */
  tzIn15Min: number;
  /** 换算后的 UTC epoch 秒（`startTs = timestampUtcSec * 1000`） */
  timestampUtcSec: number;
  /** 原始文件时间戳（秒，未换算，原样保留） */
  rawFileTsSec: number;
  /** 展示时区偏移（分钟）：ctx.tzOffsetMin ?? tzIn15Min*15 */
  displayTzOffsetMin: number;
  /** 调用方显式给了 ctx.tzOffsetMin 时，按展示时区换算的本地墙钟 epoch 毫秒（仅供展示，不宣称是绝对时刻） */
  localEpochMs?: number;
  /** 记录字段（字段名见各解析器注释；单位未确证的以 Raw 结尾或保留原始编码） */
  values: Record<string, RecordValue>;
  /** 原始 fitness id（数值/结构都在这里） */
  sourceId: FitnessLocalId;
  /** id 数值 = 本地 id 第 6 字节（doc §5.1 原话："id 数值"= 字节 6 的取值） */
  sourceIdByte: number;
  /** 记录数据在 body 内的偏移 */
  rawOffset: number;
  /** 记录占用字节数 */
  rawLength: number;
  /** data_valid 位为 0 / 语义未确证、但按固定位置解出来的字段（值不可信） */
  invalidFields?: string[];
  /** 记录里存在文档没有给出字段表的字节（保留原始值，不做猜测） */
  unsupportedFields?: string[];
  /** 记录级警告（不影响记录本身可回溯） */
  issues?: string[];
}

/** 时区方向（doc §4 两个方向互相矛盾，未定稿，所以做成可配置，默认推荐公式） */
export type TimestampMode =
  /** doc §4 推荐公式：`utcEpochSec = fileTs - tzIn15Min*900`（文件里是设备本地墙钟 epoch） */
  | 'recommended'
  /** 把文件时间戳直接当 UTC epoch（对应 `SportRecordBaseParser#getCurTzDiffInSec` 的反方向，未定稿） */
  | 'file-epoch';

/** 容器输入形态（doc §10.1） */
export type ContainerForm = 'auto' | 'local' | 'server';

/** 解码上下文（全部可选；默认值见各字段注释） */
export interface DecodeContext {
  /** 展示时区偏移（分钟），如 +08:00 → 480。缺省用文件里的 tzIn15Min*15 */
  tzOffsetMin?: number;
  /** 时间戳换算模式，默认 'recommended'（doc §4 推荐公式，未定稿） */
  timestampMode?: TimestampMode;
  /** 容器形态，默认 'auto'（先本地 id，再 server id；server 形态建议显式指定） */
  form?: ContainerForm;
  /** server 形态必需：0=daily（6B server id），1=sport（7B） */
  dataType?: 0 | 1;
  /** server 形态的 daily 必需：server id 丢掉了类型字节（doc §3.3） */
  dailyType?: number;
  /** server 形态的 daily 必需；sport 的 fileType 也由调用方带入（doc §3.3） */
  fileType?: number;
  /** 传输层是否已校验分片 CRC（doc §10.2：放进 ctx 便于追责） */
  crcVerified?: boolean;
}

/** 未解析但**保留**的原始字节区域（doc §7.5 的 sleepSrcData 等） */
export interface UnparsedRegion {
  /** 区域含义标签，如 'allDaySleep.srcData' */
  label: string;
  /** 相对 body 的偏移 */
  rawOffset: number;
  /** 相对整份文件字节的绝对偏移 */
  rawOffsetInFile: number;
  length: number;
  /** 十六进制（最多 512 字符，避免巨大文件把结果撑爆） */
  hexPrefix: string;
  /** hexPrefix 是否被截断 */
  truncated: boolean;
}

export type DecodeStatus = 'ok' | 'invalid' | 'unsupported';

/** 单条 fitness 文件的解码结果（任务契约 + 文档 §10 建议字段） */
export interface DecodeResult {
  status: DecodeStatus;
  /** id 数值 = 7 字节本地 id 的第 6 字节（doc §5.1） */
  id: number;
  /** 数据结构版本（id 第 5 字节）；无法解析 id 时缺省 */
  formatVersion?: number;
  /** 严格全有或全无：只有 status==='ok' 时才有记录，绝不产出半条 */
  records: NormalizedRecord[];
  /** 兼容任务契约：status==='unsupported' 时为 true */
  unsupported: boolean;
  /** 错误码/警告（`code: message` 或文档引用） */
  issues: string[];
  /** 原始输入字节引用（unsupported/invalid 也保留，绝不静默吞掉） */
  rawBytes: Uint8Array;
  localId?: FitnessLocalId;
  form?: 'local' | 'server';
  dataType?: 0 | 1;
  dailyType?: number;
  sportType?: number;
  fileType?: number;
  dataValid?: Uint8Array;
  dataValidLen?: number;
  /** 人类可读的 id 语义（日志/报告用，来自 doc §5.2/§5.3 映射表） */
  idLabel?: string;
  /** body 在整份文件字节里的起始偏移 */
  bodyOffset?: number;
  bodyLength?: number;
  unparsed?: UnparsedRegion[];
  crcVerified?: boolean;
}

/** 解析器统一输出 */
export interface ParserOutput {
  records: NormalizedRecord[];
  /** 文件级警告（未确定项/降级说明） */
  issues: string[];
  /** 保留但未解析的原始字节区域 */
  unparsed: UnparsedRegion[];
}
