/**
 * 协议取证：**内存环形缓冲**版本的 FrameCapture。
 *
 * 与 device-bridge/src/protocol/capture.ts 的区别（也是它存在的理由）：
 *  - 那边默认关闭、只有设置了环境变量才用 Node 内置 fs 写 JSONL；
 *    手机 WebView 里没有文件系统 API，也不该擅自把健康数据落盘；
 *  - 这里只在内存里保留最近 N 帧，由用户/上层显式触发导出（hex 或 JSONL 文本）。
 *    绝不写盘、不碰文件系统、不读环境变量。
 *
 * 接口与 device-bridge 的 FrameCapture 对齐：`push(dir, ch, op, plain)`，
 * 导出的 JSONL 字段也保持一致（`{t, dir, ch, op, hex}`），
 * 因此真机联调时两种取证可以用同一套分析脚本。
 *
 * 硬约束（与 device-bridge 一致）：认证前的握手帧含密钥材料，**不要**交给它。
 */
import { bytesToHex } from './util.ts';

/** 一帧取证记录 */
export interface CapturedFrame {
  /** 本 capture 实例内的递增序号（从 1 开始，环形缓冲淘汰不回收序号） */
  seq: number;
  /** 入缓冲时间（Unix ms） */
  t: number;
  dir: 'tx' | 'rx';
  ch: number;
  op: number;
  /** 明文字节（认证后）或原始 L2 payload 的 hex */
  hex: string;
  /** 字节数（省得再解析 hex） */
  len: number;
}

/** 默认环形缓冲容量（帧数） */
export const DEFAULT_CAPTURE_CAPACITY = 512;

/**
 * 内存环形缓冲取证器。
 *
 * 容量固定：超过容量后淘汰最旧帧（只保留现场，不无限增长）。
 * `frames` 是累计推送数，`size` 是当前池内条数。
 */
export class FrameCapture {
  /** 环形缓冲容量（帧数） */
  readonly capacity: number;
  /** 累计 push 的帧数（含已被淘汰的） */
  frames = 0;

  private ring: CapturedFrame[] = [];

  constructor(capacity: number = DEFAULT_CAPTURE_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('FrameCapture 容量必须是正整数');
    }
    this.capacity = capacity;
  }

  /** 记录一帧（dir=tx 应用→设备 / rx 设备→应用） */
  push(direction: 'tx' | 'rx', channel: number, opcode: number, plain: Uint8Array): void {
    this.frames++;
    const frame: CapturedFrame = {
      seq: this.frames,
      t: Date.now(),
      dir: direction,
      ch: channel,
      op: opcode,
      hex: bytesToHex(plain),
      len: plain.length,
    };
    this.ring.push(frame);
    if (this.ring.length > this.capacity) this.ring.shift();
  }

  /** 当前池内帧数（<= capacity） */
  get size(): number {
    return this.ring.length;
  }

  /** 已被淘汰的帧数 */
  get dropped(): number {
    return this.frames - this.ring.length;
  }

  /** 池内帧（最旧 → 最新）；返回副本，外部改动不影响内部 */
  entries(): CapturedFrame[] {
    return this.ring.map((f) => ({ ...f }));
  }

  /** 全部 hex（最旧 → 最新），便于直接贴进报告/日志 */
  toHexList(): string[] {
    return this.ring.map((f) => f.hex);
  }

  /** 导出为 JSONL 文本（每行一个帧对象，字段与 device-bridge 的取证文件一致） */
  toJSONL(): string {
    let out = '';
    for (const frame of this.ring) {
      out += `${JSON.stringify({ t: frame.t, dir: frame.dir, ch: frame.ch, op: frame.op, hex: frame.hex })}\n`;
    }
    return out;
  }

  /** 清空缓冲与计数（重新开始取证） */
  clear(): void {
    this.ring = [];
    this.frames = 0;
  }
}
