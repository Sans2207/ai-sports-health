/**
 * CLI：解码手机 App 导出的取证帧（`capture.jsonl`）—— PC 侧唯一的"用户证据 → 结论"入口。
 *
 * ## 为什么需要它
 *
 * 真机联调发生在用户的手机上，我们这边没有手环。App 的「小米私有协议」卡会把认证**之后**的
 * L2 明文帧导出成 `capture.jsonl`（格式与 `services/device-bridge/src/protocol/capture.ts`
 * 完全一致：每行 `{t, dir, ch, op, hex}`）。用户把这段文本发回来后，用本 CLI 就能：
 *
 *   capture.jsonl --(ch=5 帧按序拼装 + CRC32)--> 完整文件字节 --(decodeFitnessFile)--> 结构化记录
 *
 * ## 输入约定
 *
 * - 只取 `dir === 'rx'` 且 `ch === 5` 的帧（历史文件流）；其余帧计入统计后忽略。
 * - 一个文件可能有多组分片；每组的第一片 `sequence === 1`（u16 LE，见 docs/设备桥-时序格式.md §2），
 *   所以按"sequence 回到 1"切组，分别拼装、分别解码。导出被截断时最后一组会 `incomplete`，
 *   会明确报出来，不假装成功。
 * - 容错：空行、非 JSON 行、hex 带 `0x`、大小写都吃；跳过并计数。
 *
 * ## 用法
 *
 * ```bash
 * node src/cli/decode-capture.ts capture.jsonl          # 人话报告
 * node src/cli/decode-capture.ts capture.jsonl --json   # 机器可读
 * node src/cli/decode-capture.ts -                     # 从 stdin 读
 * node src/cli/decode-capture.ts --raw 00f0...          # 直接给整条文件 hex（已含 7B id）
 * ```
 *
 * 退出码：0 = 至少一组成功解码（status=ok）；1 = 全部失败/输入不可用；2 = 参数错误。
 *
 * ## 边界（别在这里加的东西）
 *
 * 不写数据库、不落盘、不联网。入库要等真机字节回归（交接 §5.1/§5.3）；这里只做"读证据、给结论"。
 */

import { readFileSync } from 'node:fs';
import { assembleFitnessChunks } from '../fitness/assemble.ts';
import { decodeFitnessFile } from '../fitness/decode.ts';
import { readU16LE } from '../fitness/bytes.ts';
import type { DecodeContext, DecodeResult } from '../fitness/types.ts';

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

export interface CaptureFrame {
  t: number;
  dir: string;
  ch: number;
  op: number;
  hex: string;
}

export interface ParseCaptureResult {
  frames: CaptureFrame[];
  /** 被跳过的行数（空行/坏 JSON/缺字段） */
  skipped: number;
  totalLines: number;
  /** 不是 ch=5 rx 的帧数（ch=1 的命令帧等），仅统计 */
  nonFileFrames: number;
}

export interface CapturedFileOutcome {
  /** 该组第几组（从 1 开始） */
  group: number;
  /** 收到 / 声明的分片数 */
  chunkCount: number;
  totalChunks: number | null;
  bytes: number;
  assembleOk: boolean;
  assembleError: string | null;
  decode: {
    status: DecodeResult['status'];
    id: number;
    idLabel: string | null;
    formatVersion: number | null;
    dataType: number | null;
    dailyType: number | null;
    sportType: number | null;
    fileType: number | null;
    records: number;
    recordKinds: Record<string, number>;
    issues: string[];
    unsupported: boolean;
  } | null;
}

export interface CaptureReport {
  ok: boolean;
  reason: string | null;
  frames: number;
  skippedLines: number;
  totalLines: number;
  nonFileFrames: number;
  fileFrames: number;
  outcomes: CapturedFileOutcome[];
}

/* ------------------------------------------------------------------ */
/* 解析（纯函数，可单测）                                               */
/* ------------------------------------------------------------------ */

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 把 `0x`/空格/大写都归一成小写纯 hex；非法字符返回 null */
export function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const hex = raw.trim().toLowerCase().replace(/^0x/, '').replace(/[\s:]/g, '');
  if (hex.length === 0 || hex.length % 2 !== 0) return null;
  return /^[0-9a-f]+$/.test(hex) ? hex : null;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * 解析 capture 文本。容忍 JSONL 之外的噪声（用户从聊天里复制时可能带说明文字），
 * 但每行只认完整的一个 JSON 对象；解析失败的计入 skipped。
 */
export function parseCaptureText(text: string): ParseCaptureResult {
  const lines = text.split(/\r?\n/);
  const frames: CaptureFrame[] = [];
  let skipped = 0;
  let totalLines = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    totalLines++;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      skipped++;
      continue;
    }
    const hex = normalizeHex(parsed.hex);
    const dir = typeof parsed.dir === 'string' ? parsed.dir : null;
    const ch = asNumber(parsed.ch);
    const op = asNumber(parsed.op);
    const t = asNumber(parsed.t) ?? 0;
    if (!hex || !dir || ch === null || op === null) {
      skipped++;
      continue;
    }
    frames.push({ t, dir, ch, op, hex });
  }

  const fileFrames = frames.filter((f) => f.dir === 'rx' && f.ch === 5).length;
  return { frames, skipped, totalLines, nonFileFrames: frames.length - fileFrames };
}

/**
 * 把 ch=5 的帧按"sequence 回到 1"切组（一组的首片 sequence=1，doc §2）。
 * 导出被截断时最后一组可能不完整，交给 assemble 报 incomplete。
 */
export function groupFileChunks(frames: readonly CaptureFrame[]): Uint8Array[][] {
  const groups: Uint8Array[][] = [];
  let current: Uint8Array[] = [];
  for (const frame of frames) {
    if (frame.dir !== 'rx' || frame.ch !== 5) continue;
    const bytes = hexToBytes(frame.hex);
    const sequence = bytes.length >= 4 ? readU16LE(bytes, 2, '分片头 sequence') : -1;
    if (sequence === 1 && current.length > 0) {
      groups.push(current);
      current = [];
    }
    current.push(bytes);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/** 单组拼装 + 解码；不抛异常，失败原因写进 outcome */
export function decodeFileGroup(
  chunks: readonly Uint8Array[],
  opts: { ctx?: DecodeContext } = {},
): CapturedFileOutcome {
  const assembled = assembleFitnessChunks(chunks);
  if (assembled.kind !== 'ok') {
    return {
      group: 0,
      chunkCount: chunks.length,
      totalChunks: null,
      bytes: chunks.reduce((sum, c) => sum + c.length, 0),
      assembleOk: false,
      assembleError: `${assembled.code}: ${assembled.reason}`,
      decode: null,
    };
  }
  const decoded = decodeFitnessFile(assembled.bytes, { crcVerified: true, ...(opts.ctx ?? {}) });
  const recordKinds: Record<string, number> = {};
  for (const record of decoded.records) recordKinds[record.kind] = (recordKinds[record.kind] ?? 0) + 1;
  return {
    group: 0,
    chunkCount: assembled.chunkCount,
    totalChunks: assembled.totalChunks,
    bytes: assembled.bytes.length,
    assembleOk: true,
    assembleError: null,
    decode: {
      status: decoded.status,
      id: decoded.id,
      idLabel: decoded.idLabel ?? null,
      formatVersion: decoded.formatVersion ?? null,
      dataType: decoded.dataType ?? null,
      dailyType: decoded.dailyType ?? null,
      sportType: decoded.sportType ?? null,
      fileType: decoded.fileType ?? null,
      records: decoded.records.length,
      recordKinds,
      issues: decoded.issues,
      unsupported: decoded.unsupported,
    },
  };
}

/** 把整段 capture 文本解成报告（纯函数，CLI 与测试共用） */
export function decodeCaptureText(text: string, opts: { ctx?: DecodeContext } = {}): CaptureReport {
  const parsed = parseCaptureText(text);
  if (parsed.frames.length === 0) {
    return {
      ok: false,
      reason: '没有解析到任何帧：确认导出的是协议卡的 capture.jsonl 原文（每行一个 JSON，含 dir/ch/op/hex）',
      frames: 0,
      skippedLines: parsed.skipped,
      totalLines: parsed.totalLines,
      nonFileFrames: 0,
      fileFrames: 0,
      outcomes: [],
    };
  }
  const groups = groupFileChunks(parsed.frames);
  if (groups.length === 0) {
    return {
      ok: false,
      reason: `解析到 ${parsed.frames.length} 帧，但没有 ch=5 的历史文件分片（只有命令帧）：说明历史数据同步还没走到收文件那一步`,
      frames: parsed.frames.length,
      skippedLines: parsed.skipped,
      totalLines: parsed.totalLines,
      nonFileFrames: parsed.nonFileFrames,
      fileFrames: 0,
      outcomes: [],
    };
  }
  const outcomes = groups.map((chunks, index) => ({ ...decodeFileGroup(chunks, opts), group: index + 1 }));
  const anyOk = outcomes.some((o) => o.assembleOk && o.decode?.status === 'ok');
  return {
    ok: anyOk,
    reason: anyOk ? null : '分片拼装或解码全部失败，逐组原因见下',
    frames: parsed.frames.length,
    skippedLines: parsed.skipped,
    totalLines: parsed.totalLines,
    nonFileFrames: parsed.nonFileFrames,
    fileFrames: groups.reduce((sum, g) => sum + g.length, 0),
    outcomes,
  };
}

/** 直接给整条文件字节（已含 7B 本地 id、可含尾部 CRC）时的报告 */
export function decodeRawHex(hexText: string, opts: { ctx?: DecodeContext } = {}): CaptureReport {
  const hex = normalizeHex(hexText);
  if (!hex) {
    return {
      ok: false,
      reason: '--raw 需要偶数长度的十六进制字符串',
      frames: 0,
      skippedLines: 0,
      totalLines: 0,
      nonFileFrames: 0,
      fileFrames: 0,
      outcomes: [],
    };
  }
  const bytes = hexToBytes(hex);
  // 允许用户直接贴带尾部 CRC 的完整文件：末尾 4B 当 CRC —— 但 assemble 需要分片头，
  // 所以这里用"本地 id + body"的容器直接解码；带 CRC 的形态先按 4B 尾切掉再试。
  const attempt = (input: Uint8Array): CapturedFileOutcome => {
    const decoded = decodeFitnessFile(input, { ...(opts.ctx ?? {}) });
    const recordKinds: Record<string, number> = {};
    for (const record of decoded.records) recordKinds[record.kind] = (recordKinds[record.kind] ?? 0) + 1;
    return {
      group: 1,
      chunkCount: 0,
      totalChunks: null,
      bytes: input.length,
      assembleOk: true,
      assembleError: null,
      decode: {
        status: decoded.status,
        id: decoded.id,
        idLabel: decoded.idLabel ?? null,
        formatVersion: decoded.formatVersion ?? null,
        dataType: decoded.dataType ?? null,
        dailyType: decoded.dailyType ?? null,
        sportType: decoded.sportType ?? null,
        fileType: decoded.fileType ?? null,
        records: decoded.records.length,
        recordKinds,
        issues: decoded.issues,
        unsupported: decoded.unsupported,
      },
    };
  };
  let outcome = attempt(bytes);
  if (outcome.decode?.status !== 'ok' && bytes.length > 12) {
    const withoutCrc = attempt(bytes.subarray(0, bytes.length - 4));
    if (withoutCrc.decode?.status === 'ok') outcome = { ...withoutCrc, assembleError: null };
  }
  return {
    ok: outcome.decode?.status === 'ok',
    reason: outcome.decode?.status === 'ok' ? null : (outcome.decode?.issues.join('；') ?? '解码失败'),
    frames: 0,
    skippedLines: 0,
    totalLines: 0,
    nonFileFrames: 0,
    fileFrames: 0,
    outcomes: [outcome],
  };
}

/* ------------------------------------------------------------------ */
/* 人话输出                                                            */
/* ------------------------------------------------------------------ */

function localTime(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

export function formatReport(report: CaptureReport): string {
  const lines: string[] = [];
  lines.push('═'.repeat(72));
  lines.push('手机取证帧解码报告');
  lines.push('═'.repeat(72));
  lines.push(`帧总数 ${report.frames}（非文件帧 ${report.nonFileFrames}、文件帧 ${report.fileFrames}）` +
    `，解析跳过 ${report.skippedLines} 行 / 共 ${report.totalLines} 行`);
  if (report.reason) lines.push(`结果：✖ ${report.reason}`);
  if (report.outcomes.length === 0) return lines.join('\n');

  for (const outcome of report.outcomes) {
    lines.push('');
    lines.push(`── 第 ${outcome.group} 组：${outcome.chunkCount} 片 / ${outcome.bytes}B` +
      (outcome.totalChunks !== null ? `（声明共 ${outcome.totalChunks} 片）` : ''));
    if (!outcome.assembleOk) {
      lines.push(`   拼装失败：${outcome.assembleError ?? '未知原因'}`);
      continue;
    }
    const d = outcome.decode;
    if (!d) {
      lines.push('   拼装成功但解码结果缺失（内部错误）');
      continue;
    }
    // idLabel 带解析器类名与括号说明，报告里只取人类可读的前半段
    const shortLabel = d.idLabel?.split('（')[0]?.trim() ?? null;
    const kindName = d.dataType === 1
      ? `sportType=${String(d.sportType)}`
      : `dailyType=${String(d.dailyType)}`;
    lines.push(`   id=0x${d.id.toString(16).padStart(2, '0')}（${shortLabel ?? '未收录'}）` +
      ` v${String(d.formatVersion)} ${kindName} fileType=${String(d.fileType)}`);
    lines.push(`   状态=${d.status} 记录=${d.records} 条` +
      (Object.keys(d.recordKinds).length > 0
        ? `（${Object.entries(d.recordKinds).map(([k, n]) => `${k}×${n}`).join('、')}）`
        : ''));
    if (d.issues.length > 0) for (const issue of d.issues) lines.push(`   issue: ${issue}`);
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* CLI 入口                                                            */
/* ------------------------------------------------------------------ */

function usage(): void {
  console.error(
    [
      '用法：',
      '  node src/cli/decode-capture.ts <capture.jsonl> [--json]',
      '  node src/cli/decode-capture.ts - [--json]          # 从 stdin 读',
      '  node src/cli/decode-capture.ts --raw <hex> [--json]',
      '',
      'capture 每行形如 {"t":1700000000000,"dir":"rx","ch":5,"op":2,"hex":"..."}',
    ].join('\n'),
  );
}

function main(argv: readonly string[]): number {
  const args = [...argv];
  const json = args.includes('--json');
  const rawIndex = args.indexOf('--raw');
  const raw = rawIndex >= 0 ? args[rawIndex + 1] : undefined;
  // 位置参数：跳过所有 `--flag` 与 `--raw` 的取值
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--raw') {
      index++; // 跳过取值
      continue;
    }
    if (arg.startsWith('--')) continue;
    positional.push(arg);
  }

  let report: CaptureReport;
  if (raw !== undefined) {
    report = decodeRawHex(raw);
  } else {
    const file = positional[0];
    if (!file) {
      usage();
      return 2;
    }
    let text: string;
    try {
      text = readFileSync(file === '-' ? 0 : file, 'utf8');
    } catch (error) {
      console.error(`读不到输入（${file}）：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    report = decodeCaptureText(text);
  }

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReport(report));
  }
  return report.ok ? 0 : 1;
}

// 只有被直接执行时才跑 main（被单测 import 时不跑）
const invokedDirectly = process.argv[1] !== undefined && /decode-capture\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
