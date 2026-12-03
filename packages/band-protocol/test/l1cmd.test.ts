/**
 * L1 命令层单测：`L1StartReq` 握手 payload 的编码/解码。
 *
 * 真机事实（2026-10-17）：BLE 连上后必须先发 L1StartReq（Cmd 帧）并收到
 * L1StartRsp，设备才会处理 L1 Data 帧；跳过握手时认证帧发出去连 L1 Ack 都没有。
 * 这里把线上字节钉死，防止以后重构悄悄改坏握手。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  L1_CMD_CODE,
  L1_CMD_CONFIG_TYPE,
  L1_START_DEFAULTS,
  buildL1StartReq,
  l1CmdDecode,
  l1CmdEncode,
} from '../src/l1cmd.ts';

test('buildL1StartReq：cmd=1 + version/mps/tx_win/send_timeout 四个 TLV，字节与真机实现一致', () => {
  const payload = buildL1StartReq();
  assert.deepEqual(
    Array.from(payload),
    [
      // cmd = L1StartReq
      0x01,
      // version: type=1 len=3 value=1.0.0
      L1_CMD_CONFIG_TYPE.version, 0x03, 0x00, 0x01, 0x00, 0x00,
      // mps: type=2 len=2 value=64512 (0xFC00 LE)
      L1_CMD_CONFIG_TYPE.mps, 0x02, 0x00, 0x00, 0xfc,
      // tx_win: type=3 len=2 value=32
      L1_CMD_CONFIG_TYPE.txWin, 0x02, 0x00, 0x20, 0x00,
      // send_timeout: type=4 len=2 value=10000ms (0x2710 LE)
      L1_CMD_CONFIG_TYPE.sendTimeout, 0x02, 0x00, 0x10, 0x27,
    ],
  );
});

test('encode → decode 往返：字段全部还原', () => {
  const fields = l1CmdDecode(buildL1StartReq());
  assert.ok(fields);
  assert.equal(fields.cmd, L1_CMD_CODE.startReq);
  assert.deepEqual(fields.version, [1, 0, 0]);
  assert.equal(fields.mps, L1_START_DEFAULTS.mps);
  assert.equal(fields.txWin, L1_START_DEFAULTS.txWin);
  assert.equal(fields.sendTimeout, L1_START_DEFAULTS.sendTimeout);
});

test('L1StartRsp 解码：设备回的 tx_win / send_timeout 要被读出来', () => {
  const rsp = l1CmdEncode({ cmd: L1_CMD_CODE.startRsp, txWin: 32, sendTimeout: 10_000 });
  const fields = l1CmdDecode(rsp);
  assert.ok(fields);
  assert.equal(fields.cmd, L1_CMD_CODE.startRsp);
  assert.equal(fields.txWin, 32);
  assert.equal(fields.sendTimeout, 10_000);
  assert.equal(fields.mps, undefined);
});

test('未知 TLV 类型按长度跳过；坏长度/空 payload 不抛异常', () => {
  // cmd=2 + 未知类型 0x7f len=2 value=AA BB + 已知 tx_win
  const payload = Uint8Array.from([0x02, 0x7f, 0x02, 0x00, 0xaa, 0xbb, 0x03, 0x02, 0x00, 0x20, 0x00]);
  const fields = l1CmdDecode(payload);
  assert.ok(fields);
  assert.equal(fields.txWin, 32);

  // 声明长度超过剩余字节：直接停，不抛
  assert.deepEqual(l1CmdDecode(Uint8Array.from([0x01, 0x01, 0xff, 0x00])), { cmd: 0x01 });
  assert.equal(l1CmdDecode(new Uint8Array(0)), null);
});

test('device_name / device_type / os_version 可编码解码（ASCII）', () => {
  const payload = l1CmdEncode({
    cmd: L1_CMD_CODE.startReq,
    deviceType: 1,
    deviceName: 'Ash-Phone',
    osVersion: [14, 1, 2],
  });
  const fields = l1CmdDecode(payload);
  assert.ok(fields);
  assert.equal(fields.deviceType, 1);
  assert.equal(fields.deviceName, 'Ash-Phone');
  assert.deepEqual(fields.osVersion, [14, 1, 2]);
});
