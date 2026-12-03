/**
 * 小米私有协议（手机 App 直连手环）的公共类型。
 *
 * 纯类型 + 常量：**零 Node / Capacitor / React 依赖**，`node --test` 可以直接
 * import（会话与诊断包的单测只依赖这一层和 `@ash/band-protocol`）。
 *
 * 协议语义的唯一基准是 `services/device-bridge/src/protocol/session.ts`；
 * 这里的状态机/事件只是把它的事件搬到浏览器环境后的形状，不是新流程。
 */
import type { BasicData, CtrIvMode } from '@ash/band-protocol';

/** BLE 能力探测三态（与 phone-relay 的 Capability 同构） */
export type XiaomiCapability = 'unknown' | 'available' | 'unavailable';

/** 会话状态机（对齐 device-bridge `SessionState`） */
export type XiaomiSessionState = 'idle' | 'connecting' | 'authenticating' | 'ready' | 'closed';

/**
 * 认证进度：0=未开始 / 1=已发 verify 在等设备回应 / 2=设备签名验签通过、
 * 已回 auth confirm 在等设备确认 / 3=认证完成（ready）。
 */
export type XiaomiAuthStep = 0 | 1 | 2 | 3;

export const XIAOMI_AUTH_STEP_LABELS: Record<XiaomiAuthStep, string> = {
  0: '未开始',
  1: '已发认证请求，等待手环回应',
  2: '签名校验通过，等待手环确认',
  3: '认证完成',
};

/** 日志级别（界面日志是文本投影；诊断包按级别归档） */
export type XiaomiLogLevel = 'info' | 'warn' | 'error';

/** 扫描到的一台设备（store.devices / store.device 的形状） */
export interface XiaomiScannedDevice {
  deviceId: string;
  name: string | null;
  rssi: number | null;
  /** 广播里带的服务 UUID（诊断包原样保留） */
  uuids: string[];
  /**
   * 广播里是否出现小米私有服务关键字（fe95 / fee0）。
   * 只是"这台像不像手环"的第一提示——手环私有服务常常不在广播里，false 不代表不是手环。
   */
  xiaomiHint: boolean;
}

/** 本次连接实际选中的 GATT 特征（诊断包 + 界面排错用） */
export interface XiaomiGattSnapshot {
  service: string;
  /** 主机 → 设备 */
  write: string;
  /** 设备 → 主机（notify） */
  notify: string;
  family: 'fee0' | 'fe95' | 'explicit';
}

/** 基础数据快照（步数/热量/心率） */
export interface XiaomiBasicSnapshot extends BasicData {
  ts: number;
}

/** 运动状态快照 */
export interface XiaomiSportSnapshot {
  durationSec: number;
  paused: boolean;
  ts: number;
}

/** 单条历史数据的同步结果：ok=false 时 error 是人话原因，其余字段尽力带回 */
export interface XiaomiSyncItem {
  ok: boolean;
  id: number;
  bytes: number;
  chunks: number;
  error: string | null;
}

/** 历史同步进度（store.sync 的形状） */
export interface XiaomiSyncState {
  running: boolean;
  /** 正在处理第几条（1 开始）；结束/未开始时为已处理条数 */
  index: number;
  total: number;
  /** 正在拉取的 fitness id；不在跑时为 null */
  currentId: number | null;
  results: XiaomiSyncItem[];
  /** 整体失败原因（单条失败记在 results[i].error，不中断后续） */
  error: string | null;
}

/** 单条同步的过程事件（先来一条 result=null 表示开始拉，再来一条带结果） */
export interface XiaomiSyncProgress {
  /** 正在处理第几条（1 开始） */
  index: number;
  total: number;
  currentId: number;
  /** null = 刚开始拉这条；非 null = 这条的最终结果 */
  result: XiaomiSyncItem | null;
}

export const XIAOMI_SYNC_IDLE: XiaomiSyncState = {
  running: false,
  index: 0,
  total: 0,
  currentId: null,
  results: [],
  error: null,
};

/** 取证统计：帧数全量 + 当前池 + 方向/通道计数（诊断包用） */
export interface XiaomiCaptureStats {
  /** 认证通过后累计 push 的帧数（含被环形缓冲淘汰的） */
  frames: number;
  /** 当前池内可导出的帧数（<= capacity，上限 400） */
  size: number;
  capacity: number;
  tx: number;
  rx: number;
  ch1: number;
  ch5: number;
}

/** 认证时间线的一步（诊断包据此算各步耗时） */
export interface XiaomiAuthTimelineEntry {
  step: XiaomiAuthStep;
  at: number;
  detail: string;
}

/** 会话可调参数（默认值对齐 device-bridge：Ack 4000ms、运动状态 60s 轮询） */
export interface XiaomiSessionOptions {
  /** 回给设备的 companion device 名称（默认 'Ash-Health-Phone'） */
  deviceName?: string;
  /** 会话 CTR 的 IV 取法，默认 'key'（唯一有真机背书）；联调对不上密文时翻面用 */
  ctrIvMode?: CtrIvMode;
  /** 认证整体超时（默认 10s） */
  authTimeoutMs?: number;
  /** 单条 L1 在途帧的 Ack 超时（默认 4000ms） */
  ackTimeoutMs?: number;
  /** L1StartReq/Rsp 链路握手单次等待（默认 3500ms，失败会自动重发一次） */
  l1StartTimeoutMs?: number;
  /** 运动状态轮询间隔（默认 60s） */
  sportPollMs?: number;
  /** 取证环形缓冲容量（默认 400 = 诊断包上限） */
  captureCapacity?: number;
  /**
   * BLE 连上（= 订阅通知完成）之后、发 L1StartReq 之前先静默一会儿（默认 0）。
   *
   * 真机依据（2026-10-17 报告）：发第一帧时 `write` 带响应报「Writing characteristic failed.」，
   * 而它紧跟在 CCCD 写（startNotifications）之后——Android 上这时 GATT 栈常常还在忙，
   * 首帧写失败/被丢完全可能。给一段静默期能规避"写太早"，让握手帧真正落到手环上。
   */
  linkSettleMs?: number;
}

/** 会话推给 store 的事件（类里不碰 React/UI，状态与日志都由回调出去） */
export type XiaomiSessionEvent =
  | { type: 'status'; state: XiaomiSessionState; detail?: string }
  | { type: 'auth-step'; step: XiaomiAuthStep; detail: string }
  | { type: 'basic-data'; data: BasicData; ts: number }
  | { type: 'sport-status'; durationSec: number; paused: boolean; ts: number }
  | { type: 'log'; level: XiaomiLogLevel; message: string }
  | { type: 'auth-failed'; reason: string };
