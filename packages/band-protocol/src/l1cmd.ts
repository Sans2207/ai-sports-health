/**
 * L1 命令层（Cmd 包）—— 链路启动握手 `L1StartReq / L1StartRsp`。
 *
 * 为什么必须要有（2026-10-17 真机排查结论）：
 * 小米穿戴 v2 协议在 BLE 连上后，主机必须先用 **L1 命令帧**（type=Cmd）发一条
 * `L1StartReq`（带 version / mps / tx_win / send_timeout 参数），设备回
 * `L1StartRsp` 之后才会处理后面的 L1 Data 帧。跳过这一步直接发认证帧，真机表现是：
 * 写入“成功”（或不带响应的写被静默吞掉），设备却连 L1 Ack 都不回——之前几轮真机
 * 失败（`手环 4000ms 内没有应答`）就是这个原因。
 *
 * 线上格式（来源：AstroBox-NG `packet/v2/layer1cmd.rs` + `sar/mod.rs`，AGPL 项目，
 * 这里只按互操作必需的事实独立改写）：
 *
 *   L1 Cmd 帧的 payload = cmd(1B) + 若干 TLV：
 *     [type(1B)][len(2B, LE)][value(len B)]…
 *   cmd: 1=L1StartReq 2=L1StartRsp 3=L1StopReq 4=L1StopRsp
 *   type: 1=version(3B) 2=mps(2B) 3=tx_win(2B) 4=send_timeout(2B, ms)
 *         5=device_type(1B) 6=device_name(UTF-8) 7=os_version(3B)
 *
 * 另外两条与命令层相关、同样来自真机的约定（会话层用）：
 * 1. Cmd 帧的 **seq 固定为 0**，不占数据序号空间；数据帧序号从 0 开始。
 * 2. 设备发来的数据帧要由主机回 L1 Ack（`frx=true` 的快速接收帧不回、也不推进序号）。
 */
import { asciiToBytes } from './util.ts';

export const L1_CMD_CODE = {
  startReq: 1,
  startRsp: 2,
  stopReq: 3,
  stopRsp: 4,
} as const;

export const L1_CMD_CONFIG_TYPE = {
  version: 1,
  mps: 2,
  txWin: 3,
  sendTimeout: 4,
  deviceType: 5,
  deviceName: 6,
  osVersion: 7,
} as const;

/** 一条 L1 命令帧解出来的字段（缺省字段表示设备没给） */
export interface L1CmdFields {
  cmd: number;
  /** 协议版本 major/minor/patch */
  version?: [number, number, number];
  /** 最大包长（默认 64512） */
  mps?: number;
  /** 对端可接收窗口 */
  txWin?: number;
  /** 发送超时（ms） */
  sendTimeout?: number;
  deviceType?: number;
  deviceName?: string;
  osVersion?: [number, number, number];
}

/** 主机发起链路的默认参数（与 AstroBox-NG 真机可用值一致） */
export const L1_START_DEFAULTS = {
  version: [1, 0, 0] as [number, number, number],
  mps: 64512,
  txWin: 32,
  sendTimeout: 10_000,
} as const;

const TLV_HEADER = 3;

function pushTlv(out: number[], type: number, value: Uint8Array): void {
  out.push(type, value.length & 0xff, (value.length >> 8) & 0xff, ...value);
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value & 0xffff, true);
  return out;
}

/** 编码一条 L1 命令帧的 payload（cmd + TLV，编码顺序固定，便于单测对拍） */
export function l1CmdEncode(fields: L1CmdFields): Uint8Array {
  const out: number[] = [fields.cmd & 0xff];
  if (fields.version) pushTlv(out, L1_CMD_CONFIG_TYPE.version, Uint8Array.from([...fields.version].map((v) => v & 0xff)));
  if (fields.mps != null) pushTlv(out, L1_CMD_CONFIG_TYPE.mps, u16(fields.mps));
  if (fields.txWin != null) pushTlv(out, L1_CMD_CONFIG_TYPE.txWin, u16(fields.txWin));
  if (fields.sendTimeout != null) pushTlv(out, L1_CMD_CONFIG_TYPE.sendTimeout, u16(fields.sendTimeout));
  if (fields.deviceType != null) pushTlv(out, L1_CMD_CONFIG_TYPE.deviceType, Uint8Array.of(fields.deviceType & 0xff));
  if (fields.deviceName != null) pushTlv(out, L1_CMD_CONFIG_TYPE.deviceName, asciiToBytes(fields.deviceName));
  if (fields.osVersion) pushTlv(out, L1_CMD_CONFIG_TYPE.osVersion, Uint8Array.from([...fields.osVersion].map((v) => v & 0xff)));
  return Uint8Array.from(out);
}

/** 解码 L1 命令帧 payload；空/坏包返回 null（绝不抛，喂给真机字节流时更稳） */
export function l1CmdDecode(payload: Uint8Array): L1CmdFields | null {
  if (payload.length === 0) return null;
  const fields: L1CmdFields = { cmd: payload[0]! };
  let offset = 1;
  while (offset + TLV_HEADER <= payload.length) {
    const type = payload[offset]!;
    const length = payload[offset + 1]! | (payload[offset + 2]! << 8);
    offset += TLV_HEADER;
    if (offset + length > payload.length) break;
    const value = payload.subarray(offset, offset + length);
    offset += length;
    switch (type) {
      case L1_CMD_CONFIG_TYPE.version:
        if (value.length === 3) fields.version = [value[0]!, value[1]!, value[2]!];
        break;
      case L1_CMD_CONFIG_TYPE.mps:
        if (value.length === 2) fields.mps = value[0]! | (value[1]! << 8);
        break;
      case L1_CMD_CONFIG_TYPE.txWin:
        if (value.length === 2) fields.txWin = value[0]! | (value[1]! << 8);
        break;
      case L1_CMD_CONFIG_TYPE.sendTimeout:
        if (value.length === 2) fields.sendTimeout = value[0]! | (value[1]! << 8);
        break;
      case L1_CMD_CONFIG_TYPE.deviceType:
        if (value.length >= 1) fields.deviceType = value[0]!;
        break;
      case L1_CMD_CONFIG_TYPE.deviceName:
        fields.deviceName = String.fromCharCode(...value);
        break;
      case L1_CMD_CONFIG_TYPE.osVersion:
        if (value.length === 3) fields.osVersion = [value[0]!, value[1]!, value[2]!];
        break;
      default:
        // 未知类型按 TLV 长度跳过（向前兼容）
        break;
    }
  }
  return fields;
}

/** 主机要发的 L1StartReq payload（默认参数，可覆盖） */
export function buildL1StartReq(
  overrides: Partial<Pick<L1CmdFields, 'version' | 'mps' | 'txWin' | 'sendTimeout' | 'deviceType' | 'deviceName' | 'osVersion'>> = {},
): Uint8Array {
  return l1CmdEncode({
    cmd: L1_CMD_CODE.startReq,
    version: overrides.version ?? L1_START_DEFAULTS.version,
    mps: overrides.mps ?? L1_START_DEFAULTS.mps,
    txWin: overrides.txWin ?? L1_START_DEFAULTS.txWin,
    sendTimeout: overrides.sendTimeout ?? L1_START_DEFAULTS.sendTimeout,
    ...(overrides.deviceType != null ? { deviceType: overrides.deviceType } : {}),
    ...(overrides.deviceName != null ? { deviceName: overrides.deviceName } : {}),
    ...(overrides.osVersion != null ? { osVersion: overrides.osVersion } : {}),
  });
}
