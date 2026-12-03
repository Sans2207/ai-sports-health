/**
 * 回传入库：实时样本批量 POST 到 app 的 /api/health/stream（写进 health_sample，
 * 依赖其 (user_id, device_id, metric, ts) 幂等键——重放不产生重复）。
 *
 * 失败策略：只重试「整批」一次；再失败就把这批丢弃并记日志（实时心率样本
 * 价值随时间衰减，积压无意义；协议会话本身还在，下一批照常走）。
 */
import type { LiveSample } from './manager.ts';

const FLUSH_INTERVAL_MS = 20_000;
const MAX_BATCH = 500;

export class Ingester {
  private queue: LiveSample[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  public droppedTotal = 0;

  private readonly appUrl: string;
  private readonly token: string;
  private readonly deviceId: string;
  private readonly source: string;
  private readonly log: (line: string) => void;

  constructor(appUrl: string, token: string, deviceId: string, source: string, log: (line: string) => void) {
    this.appUrl = appUrl;
    this.token = token;
    this.deviceId = deviceId;
    this.source = source;
    this.log = log;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush();
    }, FLUSH_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    void this.flush();
  }

  push(sample: LiveSample): void {
    if (this.queue.length >= MAX_BATCH * 2) {
      // 断网太久：只保最新一半，旧样本的心率部分由 HR 历史事件兜底
      this.queue.splice(0, Math.floor(this.queue.length / 2));
      this.droppedTotal += Math.floor(this.queue.length / 2);
    }
    this.queue.push(sample);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0 || !this.appUrl) return;
    this.flushing = true;
    const batch = this.queue.splice(0, MAX_BATCH);
    try {
      const res = await fetch(`${this.appUrl.replace(/\/+$/, '')}/api/health/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': this.token },
        body: JSON.stringify({ deviceId: this.deviceId, source: this.source, samples: batch }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}：${(await res.text()).slice(0, 160)}`);
    } catch (err) {
      const once = batch.splice(0, MAX_BATCH);
      try {
        await fetch(`${this.appUrl.replace(/\/+$/, '')}/api/health/stream`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bridge-token': this.token },
          body: JSON.stringify({ deviceId: this.deviceId, source: this.source, samples: once }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err2) {
        this.droppedTotal += once.length;
        this.log(`回传失败，丢弃 ${once.length} 条样本：${err2 instanceof Error ? err2.message : String(err2)}`);
      }
      void err;
    } finally {
      this.flushing = false;
    }
  }
}
