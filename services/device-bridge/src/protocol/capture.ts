/**
 * 协议取证：把认证**之后**的 L2 明文帧逐条写成 JSONL，供真机联调时离线分析。
 *
 * 硬约束：
 *  - 默认关闭，只有设置了 `BRIDGE_CAPTURE_DIR` 才写盘；
 *  - 认证前的握手帧（含密钥材料）一律不写；
 *  - `captures/` 已在根 .gitignore 中排除 —— 这是个人健康数据，不许进版本库。
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class FrameCapture {
  readonly dir: string;
  readonly file: string;
  frames = 0;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    const id = new Date().toISOString().replace(/[:.]/g, '-');
    this.file = join(dir, `frames-${id}.jsonl`);
    writeFileSync(this.file, '');
  }

  push(direction: 'tx' | 'rx', channel: number, opcode: number, plain: Uint8Array): void {
    this.frames++;
    appendFileSync(
      this.file,
      `${JSON.stringify({ t: Date.now(), dir: direction, ch: channel, op: opcode, hex: Buffer.from(plain).toString('hex') })}\n`,
    );
  }
}

export function createCaptureFromEnv(): FrameCapture | null {
  const dir = process.env.BRIDGE_CAPTURE_DIR?.trim();
  if (!dir) return null;
  return new FrameCapture(dir);
}
