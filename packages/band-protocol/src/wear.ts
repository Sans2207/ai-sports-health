/**
 * WearPacket 协议子集（Protobuf 编解码）。
 *
 * 只定义本桥需要的消息（认证 + 实时基础数据），字段号即线上格式的互操作事实，
 * 依据公开的 xiaomi 穿戴协议逆向资料独立书写；未复制 AstroBox 仓库文件。
 *
 *   WearPacket { type, id, payload(oneof account|fitness) }
 *     type=ACCOUNT(1)/FITNESS(8)；Account 的 id：AUTH_VERIFY=26 / AUTH_CONFIRM=27
 *     Fitness 的 id：GET_BASIC_DATA=44 / REGISTER_BASIC_DATA_REPORT=45
 *                   UNREGISTER=46 / REPORT_BASIC_DATA=47
 *
 * 零 Node 依赖：原实现先把字节复制成 Node 专有的缓冲区对象再喂 protobufjs，
 * WebView 里没有那种对象；protobufjs 的 `decode` 本来就接受 Uint8Array，
 * 所以这里直接传 `Uint8Array`（含 subarray 视图，单测覆盖）。
 * protobufjs 本身是纯 JS 库、有浏览器构建，不属于 Node 内置依赖。
 */
import protobuf from 'protobufjs';

const PROTO_SOURCE = `
syntax = "proto2";

message AuthAppVerify { required bytes app_random = 1; optional string app_device_id = 2; optional bool check_dynamic_code = 3; }
message AuthDeviceVerify { required bytes device_random = 1; required bytes device_sign = 2; }
message AuthAppConfirm { required bytes app_sign = 1; required bytes encrypt_companion_device = 2; }
message AuthDeviceConfirm { required bool confirm_result = 1; optional uint32 device_capability = 2; optional uint32 device_capability_2 = 3; }

message CompanionDevice {
  required uint32 device_type = 1;      // 0=Android 1=iOS 2=Vela 15=Other
  optional float system_version = 2;
  required string device_name = 3;
  optional uint32 app_capability = 4;
  optional string region = 5;
  optional string server_prefix = 6;
}

message BindStartV2 {
  required bool check_dynamic_code = 1;
  required bytes hash_user_id = 2;
  required string device_name = 3;
  optional uint32 pid = 4;
}

message BindInfoV2 {
  required uint32 verify_mode = 1;
  required string serial_number = 2;
  required string mac = 3;
  required string model = 4;
  required uint32 oob_mode = 5;
  required bytes device_random = 6;
  required string did = 7;
}

message BindLocal {
  message AppVerify { required string app_device_id = 1; required bytes app_public_key = 2; }
  message DeviceVerify { required bytes device_public_key = 1; required bytes device_random = 2; required bytes device_sign = 3; }
  message AppConfirm { required bytes app_random = 1; required bytes app_sign = 2; }
  message DeviceConfirm { required bool confirm_result = 1; }
  message ResultInfo { required string user_id = 1; required CompanionDevice companion_device = 2; }
}

message BindResultV2 { required bytes encrypt_result_info = 1; }

message Account {
  oneof payload {
    BindStartV2 bind_start_v2 = 11;
    BindInfoV2 bind_info_v2 = 12;
    BindLocal.AppVerify local_app_verify = 17;
    BindLocal.DeviceVerify local_device_verify = 18;
    BindLocal.AppConfirm local_app_confirm = 19;
    BindLocal.DeviceConfirm local_device_confirm = 20;
    BindResultV2 bind_result_v2 = 29;
    AuthAppVerify auth_app_verify = 30;
    AuthDeviceVerify auth_device_verify = 31;
    AuthAppConfirm auth_app_confirm = 32;
    AuthDeviceConfirm auth_device_confirm = 33;
    uint32 error_code = 3;
  }
}

message BasicData {
  required uint32 steps = 1;
  required uint32 calories = 2;
  optional uint32 distance = 3;
  optional uint32 heart_rate = 4;
  optional uint32 intensity = 5;
  optional uint32 valid_stand = 6;
}

message SportStatus {
  required uint32 sport_type = 1;
  optional uint32 timestamp = 2;
  optional uint32 timezone = 3;
  optional uint32 duration = 4;      // 本次运动时长（秒）
  optional bool paused = 5;
  optional bool standalone = 6;
}

message Fitness {
  oneof payload {
    BasicData basic_data = 39;
    SportStatus sport_status = 24;
    // 历史数据同步（FITNESS 通道）：设备用 ids 回报"本机存了哪些 id"，
    // 请求/确认单条数据时用 id（字段是 bytes 而不是 varint，照线上格式保留）。
    bytes ids = 2;
    bytes id = 3;
  }
}

message WearPacket {
  required uint32 type = 1;
  required uint32 id = 2;
  oneof payload {
    Account account = 3;
    Fitness fitness = 10;
  }
}
`;

export const PACKET_TYPE = { account: 1, fitness: 8 } as const;
export const ACCOUNT_ID = {
  authVerify: 26,
  authConfirm: 27,
  // 本地绑定 v2（BindLocal）：编号是 WearPacket.id，payload 在 Account 里
  bindStartV2: 17,
  bindVerify: 18,
  bindConfirm: 19,
  bindResultV2: 25,
} as const;
export const FITNESS_ID = {
  getBasicData: 44,
  registerBasicDataReport: 45,
  unregisterBasicDataReport: 46,
  reportBasicData: 47,
  getSportStatus: 29,
  // 历史数据同步序列（来源：AstroBox-NG wear_fitness.proto 的 FitnessID，AGPL-3.0）
  getTodayFitnessIds: 1,
  getHistoryFitnessIds: 2,
  requestFitnessIds: 3,
  requestFitnessId: 4,
  confirmFitnessId: 5,
  getRemainingSportData: 6,
  syncSleepResult: 41,
  wearSportDataV2A: 50,
  syncVitalityData: 51,
  wearSensorData: 53,
} as const;
export const DEVICE_TYPE = { android: 0, ios: 1, vela: 2, other: 15 } as const;

const root = protobuf.parse(PROTO_SOURCE, { keepCase: true }).root;
const WearPacket = root.lookupType('WearPacket');

export interface BasicData {
  steps: number;
  calories: number;
  distance?: number | undefined;
  heartRate?: number | undefined;
  intensity?: number | undefined;
  validStand?: number | undefined;
}

export type WearDecoded =
  // 本地绑定 v2（BindLocal）四个方向
  | {
      kind: 'bind-info-v2';
      verifyMode: number;
      oobMode: number;
      serialNumber: string;
      mac: string;
      model: string;
      did: string;
      deviceRandom: Uint8Array;
    }
  | {
      kind: 'bind-local-device-verify';
      devicePublicKey: Uint8Array;
      deviceRandom: Uint8Array;
      deviceSign: Uint8Array;
    }
  | { kind: 'bind-local-device-confirm'; confirmResult: boolean }
  | { kind: 'bind-result-v2' }
  | { kind: 'auth-device-verify'; deviceRandom: Uint8Array; deviceSign: Uint8Array }
  | { kind: 'auth-device-confirm'; confirmResult: boolean; deviceCapability?: number | undefined }
  | { kind: 'basic-data'; id: number; data: BasicData }
  | { kind: 'sport-status'; durationSec: number; paused: boolean; sportType: number }
  | { kind: 'fitness-ids'; packetId: number; ids: number[] }
  | { kind: 'fitness-id'; packetId: number; fitnessId: number[] }
  | { kind: 'account-error'; code: number }
  | { kind: 'other'; type: number; id: number };

/* ------------------------- 本地绑定 v2（BindLocal） ------------------------- */

/**
 * `BindStartV2`：绑定请求。`hashUserId` = MD5(userId)（设备侧据此识别"同一个账号"，
 * 传原文会把用户标识暴露给设备，所以协议本来就只要摘要）。
 */
export function buildBindStartV2(params: {
  hashUserId: Uint8Array;
  deviceName: string;
  checkDynamicCode?: boolean;
}): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.bindStartV2,
    account: {
      bind_start_v2: {
        check_dynamic_code: params.checkDynamicCode === true,
        hash_user_id: params.hashUserId,
        device_name: params.deviceName,
      },
    },
  });
}

/** `BindLocal.AppVerify`：我方 app_device_id + P-256 公钥（65B 未压缩点） */
export function buildBindAppVerify(appDeviceId: string, appPublicKey: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.bindVerify,
    account: { local_app_verify: { app_device_id: appDeviceId, app_public_key: appPublicKey } },
  });
}

/** `BindLocal.AppConfirm`：app_random + HMAC(shared, app_random) */
export function buildBindAppConfirm(appRandom: Uint8Array, appSign: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.bindConfirm,
    account: { local_app_confirm: { app_random: appRandom, app_sign: appSign } },
  });
}

/** `BindResultV2`：用会话密钥加密的 ResultInfo（AES-CCM，固定 nonce + AAD "bind-data"） */
export function buildBindResultV2(encryptResultInfo: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.bindResultV2,
    account: { bind_result_v2: { encrypt_result_info: encryptResultInfo } },
  });
}

/** `BindLocal.ResultInfo` 的明文编码（还要再过 AES-CCM 才发出去） */
export function encodeBindResultInfo(userId: string, deviceName: string): Uint8Array {
  const ResultInfo = root.lookupType('BindLocal.ResultInfo');
  return new Uint8Array(
    ResultInfo.encode(
      ResultInfo.create({
        user_id: userId,
        companion_device: { device_type: DEVICE_TYPE.android, device_name: deviceName, app_capability: 0xffffffff },
      }),
    ).finish(),
  );
}

export function encodeWearPacket(obj: Record<string, unknown>): Uint8Array {
  const msg = WearPacket.create(obj);
  return new Uint8Array(WearPacket.encode(msg).finish());
}

export function buildAuthVerify(appRandom: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.authVerify,
    account: { auth_app_verify: { app_random: appRandom } },
  });
}

export function buildAuthConfirm(appSign: Uint8Array, encCompanionDevice: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.authConfirm,
    account: { auth_app_confirm: { app_sign: appSign, encrypt_companion_device: encCompanionDevice } },
  });
}

export function buildCompanionDevice(name: string): Uint8Array {
  const cd = root.lookupType('CompanionDevice');
  return new Uint8Array(cd.encode(cd.create({ device_type: DEVICE_TYPE.android, device_name: name, app_capability: 0xffffffff })).finish());
}

/** 无 payload 的 Fitness 请求（如 REGISTER_BASIC_DATA_REPORT 只需 id） */
export function buildFitnessRequest(id: number): Uint8Array {
  return encodeWearPacket({ type: PACKET_TYPE.fitness, id });
}

/** 请求单条历史数据：WearPacket.id = REQUEST_FITNESS_ID(4)，payload.id = [fitnessId] */
export function buildRequestFitnessId(fitnessId: number): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id: FITNESS_ID.requestFitnessId,
    fitness: { id: Uint8Array.from([fitnessId & 0xff]) },
  });
}

/** 确认单条历史数据收妥：WearPacket.id = CONFIRM_FITNESS_ID(5) */
export function buildConfirmFitnessId(fitnessId: number): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id: FITNESS_ID.confirmFitnessId,
    fitness: { id: Uint8Array.from([fitnessId & 0xff]) },
  });
}

interface WearView {
  type: number;
  id: number;
  account?: Record<string, unknown>;
  fitness?: {
    basic_data?: Record<string, number | Long>;
    sport_status?: Record<string, number | boolean | Long>;
    ids?: Uint8Array;
    id?: Uint8Array;
  };
}

export function decodeWearPacket(bytes: Uint8Array): WearDecoded {
  // protobufjs 的 decode 接受 Uint8Array（含 subarray 视图），不需要先转成 Node 缓冲区
  const pkt = WearPacket.decode(bytes) as unknown as WearView;

  const account = pkt.account;
  if (account) {
    // 本地绑定 v2：四个方向都要能认出来（见 bind.ts 的状态机）
    const info = account.bind_info_v2 as Record<string, unknown> | undefined;
    if (info) {
      return {
        kind: 'bind-info-v2',
        verifyMode: num(info.verify_mode),
        oobMode: num(info.oob_mode),
        serialNumber: str(info.serial_number),
        mac: str(info.mac),
        model: str(info.model),
        did: str(info.did),
        deviceRandom: toBytes(info.device_random),
      };
    }
    const localVerify = account.local_device_verify as Record<string, unknown> | undefined;
    if (localVerify) {
      return {
        kind: 'bind-local-device-verify',
        devicePublicKey: toBytes(localVerify.device_public_key),
        deviceRandom: toBytes(localVerify.device_random),
        deviceSign: toBytes(localVerify.device_sign),
      };
    }
    const localConfirm = account.local_device_confirm as Record<string, unknown> | undefined;
    if (localConfirm) return { kind: 'bind-local-device-confirm', confirmResult: localConfirm.confirm_result === true };
    // ⚠️ 不能用 `!== undefined` 判断：protobufjs 会把消息字段默认初始化成对象
    // （单测里 BindStartV2 的包会被误判成 bind-result-v2）。必须看真实字段。
    if (account.bind_result_v2) {
      const br = account.bind_result_v2 as { encrypt_result_info?: unknown };
      if (br.encrypt_result_info != null) return { kind: 'bind-result-v2' };
    }

    const dv = account.auth_device_verify as { device_random?: Uint8Array; device_sign?: Uint8Array } | undefined;
    if (dv) {
      return {
        kind: 'auth-device-verify',
        deviceRandom: toBytes(dv.device_random),
        deviceSign: toBytes(dv.device_sign),
      };
    }
    const dc = account.auth_device_confirm as { confirm_result?: boolean; device_capability?: number } | undefined;
    if (dc) {
      return { kind: 'auth-device-confirm', confirmResult: dc.confirm_result === true, deviceCapability: dc.device_capability };
    }
    // ⚠️ proto2 里 uint32 字段未出现时 protobufjs 会给默认值 0，于是"typeof === 'number'"
    // 恒成立，任何包都会被误判成 account-error（原实现就踩了这个坑）。
    // 真正的判据是"这个字段在线上出现过"，protobufjs 对 optional/oneof 标量用 hasOwnProperty 可查。
    if (Object.prototype.hasOwnProperty.call(account, 'error_code') && account.error_code != null) {
      return { kind: 'account-error', code: account.error_code as number };
    }
  }

  const fitness = pkt.fitness;
  if (fitness?.sport_status) {
    const st = fitness.sport_status;
    return {
      kind: 'sport-status',
      durationSec: num(st.duration),
      paused: st.paused === true,
      sportType: num(st.sport_type),
    };
  }
  if (fitness?.basic_data) {
    const b = fitness.basic_data;
    return {
      kind: 'basic-data',
      id: pkt.id,
      data: {
        steps: num(b.steps),
        calories: num(b.calories),
        distance: b.distance == null ? undefined : num(b.distance),
        heartRate: b.heart_rate == null ? undefined : num(b.heart_rate),
        intensity: b.intensity == null ? undefined : num(b.intensity),
        validStand: b.valid_stand == null ? undefined : num(b.valid_stand),
      },
    };
  }

  // bytes 字段的默认值是空 Uint8Array（真值），必须按长度判断，否则 ids 会把 id 吃掉
  if (fitness?.ids && fitness.ids.length > 0) {
    return { kind: 'fitness-ids', packetId: pkt.id, ids: Array.from(fitness.ids) };
  }
  if (fitness?.id && fitness.id.length > 0) {
    return { kind: 'fitness-id', packetId: pkt.id, fitnessId: Array.from(fitness.id) };
  }

  return { kind: 'other', type: pkt.type, id: pkt.id };
}

/** Fitness(编码后的 WearPacket) —— 设备侧回发 BasicData 用 */
export function encodeBasicDataReport(id: number, data: BasicData): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id,
    fitness: {
      basic_data: {
        steps: data.steps,
        calories: data.calories,
        distance: data.distance,
        heart_rate: data.heartRate,
        intensity: data.intensity,
        valid_stand: data.validStand,
      },
    },
  });
}

export function encodeAuthDeviceVerify(deviceRandom: Uint8Array, deviceSign: Uint8Array): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.authVerify,
    account: { auth_device_verify: { device_random: deviceRandom, device_sign: deviceSign } },
  });
}

export function encodeAuthDeviceConfirm(ok: boolean): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.authConfirm,
    account: { auth_device_confirm: { confirm_result: ok } },
  });
}

/** 设备侧回发运动状态（GET_SPORT_STATUS 的应答；mock 用） */
export function encodeSportStatus(sportType: number, durationSec: number, paused: boolean): Uint8Array {
  return encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id: FITNESS_ID.getSportStatus,
    fitness: { sport_status: { sport_type: sportType, duration: durationSec, paused } },
  });
}

type Long = { low: number; high: number; toNumber(): number };

function toBytes(v: unknown): Uint8Array {
  // protobufjs 在 bytes 字段上给的是 Uint8Array（可能是 Buffer 视图）；
  // 类型上是 unknown，这里做一次运行时收窄，非字节一律当空。
  if (v instanceof Uint8Array) return v;
  return new Uint8Array(0);
}

/** protobufjs 的 uint32 可能是 number 或 Long；boolean/null 一律按 0 */
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number {
  if (v == null || typeof v === 'boolean') return 0;
  if (typeof v === 'number') return v;
  return (v as Long).toNumber();
}

export { root as protoRoot };
