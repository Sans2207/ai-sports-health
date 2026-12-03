/**
 * 包入口（src/index.ts）导出完整性测试。
 *
 * 作用有二：
 *  1. `export *` 若出现重名（例如两个模块都定义 FITNESS_ID），ESM 会静默丢掉该名字，
 *     device-bridge 的薄壳 re-export 就会运行时缺符号 —— 这里逐个点名检查；
 *  2. 钉住 device-bridge 原本从 protocol/* 导入的所有名字，防止迁移时漏导出。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import * as protocol from '../src/index.ts';

/** device-bridge 会话层 / 传输层 / 测试实际用到的全部符号 */
const REQUIRED_EXPORTS = [
  // crc + l1
  'crc16Arc',
  'L1_TYPE',
  'l1Encode',
  'l1TryDecode',
  // l2
  'L2_CHANNEL',
  'L2_OPCODE',
  'CtrCipher',
  'ctrDecrypt',
  'l2Encode',
  'l2Decode',
  // kdf
  'CCM_TAG_LEN',
  'aes128CcmDecrypt',
  'aes128CcmEncrypt',
  'authkeyToBytes',
  'buildCcmNonce',
  'computeAppSign',
  'kdfMiwear',
  'randomBytes16',
  'verifyDeviceSign',
  // wear
  'PACKET_TYPE',
  'ACCOUNT_ID',
  'FITNESS_ID',
  'DEVICE_TYPE',
  'encodeWearPacket',
  'buildAuthVerify',
  'buildAuthConfirm',
  'buildCompanionDevice',
  'buildFitnessRequest',
  'buildRequestFitnessId',
  'buildConfirmFitnessId',
  'decodeWearPacket',
  'encodeBasicDataReport',
  'encodeAuthDeviceVerify',
  'encodeAuthDeviceConfirm',
  'encodeSportStatus',
  'protoRoot',
  // fitness / capture（手机端要用）
  'FitnessFileAccumulator',
  'FrameCapture',
  // 底层原语（测试与排查用）
  'Aes128',
  'sha256',
  'hmacSha256',
  'aes128CtrCrypt',
  'bytesToHex',
  'hexToBytes',
] as const;

test('包入口导出完整（无重名导致的静默丢失）', () => {
  for (const name of REQUIRED_EXPORTS) {
    assert.ok(name in protocol, `包入口缺少导出：${name}`);
  }
});

test('包入口导出的关键常量值正确（防止 re-export 串味）', () => {
  const p = protocol as typeof protocol & { L1_TYPE: { data: number }; CCM_TAG_LEN: number; FITNESS_ID: { requestFitnessId: number } };
  assert.equal(p.L1_TYPE.data, 3);
  assert.equal(p.CCM_TAG_LEN, 4);
  assert.equal(p.FITNESS_ID.requestFitnessId, 4);
  // 函数确实可调用，而不是 undefined
  assert.equal(protocol.crc16Arc(new TextEncoder().encode('123456789')), 0xbb3d);
  assert.equal(protocol.bytesToHex(protocol.sha256(new Uint8Array(0))).slice(0, 8), 'e3b0c442');
});
