/**
 * `decode-capture` CLI 的单测：证明"手机导出的 capture.jsonl → 结构化记录"这条链路自洽。
 *
 * 构造方式完全按 `docs/设备桥-时序格式.md` §2：文件 = 7B 本地 id + 1B 跳过 + data_valid + body + 4B CRC32；
 * 传输分片 = u16 total + u16 sequence + payload。帧 JSON 的字段与 App 导出/桥取证一致。
 *
 * 注意：这些是**人工构造帧**，证明不了真机字节；真机样本到了按 doc §9 回归。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeCaptureText,
  decodeRawHex,
  formatReport,
  groupFileChunks,
  normalizeHex,
  parseCaptureText,
} from '../cli/decode-capture.ts';
import * as kit from '../fitness/testkit.ts';
import { assembleFitnessChunks } from '../fitness/assemble.ts';
import { decodeFitnessFile } from '../fitness/decode.ts';

const FILE_TS = 1_705_307_400;
const TZ_IN_15MIN = 32;

function dailyRecordFile(): Uint8Array {
  const body = kit.concatBytes(
    kit.packDailyRecord(2, {
      steps: 10_940,
      activityType: 1,
      calories: 42,
      activityHILevel: 3,
      sportType: 5,
      distance: 1234,
      heartRate: 72,
      energy: 200,
      sleepMode: 7,
      energyState: 2,
      energyStateValue: 250,
      totalCal: 88,
      spo2: 98,
      stress: 33,
    }),
  );
  return kit.buildLocalFitnessFile({
    id: { timestampSec: FILE_TS, tzIn15Min: TZ_IN_15MIN, version: 2, dataType: 0, type: 0, fileType: 0 },
    dataValid: kit.zeros(4),
    body,
  });
}

function toCaptureJsonl(chunks: readonly Uint8Array[]): string {
  // 中间混一条命令帧（ch=1），验证只挑 ch=5
  const lines = [
    JSON.stringify({ t: 1, dir: 'tx', ch: 1, op: 2, hex: '0a0b0c' }),
    ...chunks.map((chunk, index) =>
      JSON.stringify({ t: index + 2, dir: 'rx', ch: 5, op: 2, hex: Buffer.from(chunk).toString('hex') }),
    ),
    JSON.stringify({ t: 999, dir: 'rx', ch: 1, op: 2, hex: '1a01' }),
  ];
  return lines.join('\n');
}

test('日记录：capture.jsonl 多片拼装 + CRC32 + 解码出 1 条记录', () => {
  const file = dailyRecordFile();
  const chunks = kit.chunkFile(file, [9, 12, file.length - 21]);
  const text = toCaptureJsonl(chunks);

  const report = decodeCaptureText(text);
  assert.equal(report.ok, true, report.reason ?? '');
  assert.equal(report.outcomes.length, 1);
  const outcome = report.outcomes[0]!;
  assert.equal(outcome.assembleOk, true);
  assert.equal(outcome.chunkCount, 3);
  assert.equal(outcome.totalChunks, 3);
  assert.equal(outcome.decode?.status, 'ok');
  assert.equal(outcome.decode?.id, 0x00);
  assert.equal(outcome.decode?.formatVersion, 2);
  assert.equal(outcome.decode?.records, 1);
  assert.equal(outcome.decode?.recordKinds.daily_activity, 1);
  // 与"先拼装（去掉尾部 CRC）再直接解码"的结果一致：CLI 只是拆帧 → 拼装 → 调解码器
  const assembled = assembleFitnessChunks(chunks);
  assert.equal(assembled.kind, 'ok');
  if (assembled.kind !== 'ok') return;
  const direct = decodeFitnessFile(assembled.bytes, { crcVerified: true });
  assert.equal(direct.status, 'ok');
  assert.deepEqual(
    direct.records.map((r) => r.kind),
    ['daily_activity'],
  );
  assert.equal(report.fileFrames, 3);
  assert.equal(report.nonFileFrames, 2);
});

test('多个文件（两组分片）分别解码，互不串味', () => {
  const file = dailyRecordFile();
  const first = kit.chunkFile(file, [10, file.length - 10]);
  const second = kit.chunkFile(file, [7, file.length - 7]);
  const report = decodeCaptureText(toCaptureJsonl([...first, ...second]));
  assert.equal(report.ok, true);
  assert.equal(report.outcomes.length, 2);
  for (const outcome of report.outcomes) {
    assert.equal(outcome.decode?.status, 'ok');
    assert.equal(outcome.decode?.records, 1);
  }
});

test('CRC 坏 → 报告 ok=false 且给出 crc-mismatch，不产出记录', () => {
  const file = dailyRecordFile();
  const corrupted = new Uint8Array(file);
  corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1]! + 1) & 0xff;
  const report = decodeCaptureText(toCaptureJsonl(kit.chunkFile(corrupted, [10, corrupted.length - 10])));
  assert.equal(report.ok, false);
  assert.equal(report.outcomes[0]!.assembleOk, false);
  assert.match(report.outcomes[0]!.assembleError ?? '', /crc-mismatch/);
});

test('分片乱序/缺片 → 拼装失败且原因可读', () => {
  const file = dailyRecordFile();
  const chunks = kit.chunkFile(file, [9, 12, file.length - 21]);
  // 交换前两片 → 首片 sequence=2，assemble 应报 bad-first-sequence / sequence 类错误
  const reordered = [chunks[1]!, chunks[0]!, chunks[2]!];
  const outcome = decodeCaptureText(toCaptureJsonl(reordered));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.outcomes[0]!.assembleOk, false);
  assert.match(outcome.outcomes[0]!.assembleError ?? '', /first-sequence|sequence|total/i);
});

test('空输入 / 只有命令帧 → 友好说明（不是崩溃）', () => {
  const empty = decodeCaptureText('');
  assert.equal(empty.ok, false);
  assert.match(empty.reason ?? '', /没有解析到任何帧/);

  const onlyCommands = decodeCaptureText(
    JSON.stringify({ t: 1, dir: 'tx', ch: 1, op: 1, hex: 'a5a5' }),
  );
  assert.equal(onlyCommands.ok, false);
  assert.match(onlyCommands.reason ?? '', /没有 ch=5|历史文件分片/);
});

test('只按到达顺序取 ch=5：ch=1 帧不计入分片', () => {
  const file = dailyRecordFile();
  const chunks = kit.chunkFile(file, [file.length]);
  const parsed = parseCaptureText(toCaptureJsonl(chunks));
  assert.equal(groupFileChunks(parsed.frames).length, 1);
  assert.equal(groupFileChunks(parsed.frames)[0]!.length, 1);
});

test('容错：0x 前缀/大写 hex、空行、坏 JSON 行、缺字段行', () => {
  const file = dailyRecordFile();
  const chunk = kit.chunkFile(file, [file.length])[0]!;
  const hex = chunk.reduce((acc, b) => acc + b.toString(16).padStart(2, '0'), '').toUpperCase();
  const text = [
    '',
    '这是一段用户从聊天里复制来的说明文字，不是 JSON',
    JSON.stringify({ t: 1, dir: 'rx', ch: 5, op: 2, hex: `0x${hex}` }),
    JSON.stringify({ t: 2, dir: 'rx', ch: 5 }), // 缺 op/hex → 跳过
    '',
  ].join('\n');
  const report = decodeCaptureText(text);
  assert.equal(report.ok, true);
  assert.equal(report.skippedLines, 2);
  assert.equal(report.fileFrames, 1);
});

test('--raw 直接给整条文件 hex（带/不带尾部 CRC 都能解）', () => {
  const file = dailyRecordFile();
  const hexWithCrc = Buffer.from(file).toString('hex');
  const withCrc = decodeRawHex(hexWithCrc);
  assert.equal(withCrc.ok, true);
  const withoutCrc = decodeRawHex(Buffer.from(file.subarray(0, file.length - 4)).toString('hex'));
  assert.equal(withoutCrc.ok, true);
});

test('normalizeHex 与 formatReport 的基本行为', () => {
  assert.equal(normalizeHex('0xAB CD'), 'abcd');
  assert.equal(normalizeHex('abc'), null); // 奇数长度
  assert.equal(normalizeHex('zz'), null);
  const report = decodeCaptureText(toCaptureJsonl(kit.chunkFile(dailyRecordFile(), [dailyRecordFile().length])));
  const text = formatReport(report);
  assert.match(text, /手机取证帧解码报告/);
  assert.match(text, /daily_activity×1/);
});

test('CLI 子进程：文件参数 → exit 0 并打印报告；空文件 → exit 1', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { spawnSync } = await import('node:child_process');

  const dir = mkdtempSync(join(tmpdir(), 'ash-decode-capture-'));
  try {
    const file = dailyRecordFile();
    const capturePath = join(dir, 'capture.jsonl');
    writeFileSync(capturePath, toCaptureJsonl(kit.chunkFile(file, [file.length])));

    const cli = resolve('src/cli/decode-capture.ts');
    const ok = spawnSync(process.execPath, [cli, capturePath], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /手机取证帧解码报告/);
    assert.match(ok.stdout, /daily_activity/);

    const emptyPath = join(dir, 'empty.jsonl');
    writeFileSync(emptyPath, '');
    const bad = spawnSync(process.execPath, [cli, emptyPath], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /没有解析到任何帧/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
