/**
 * 历史数据（FITNESS 通道）相关的**纯逻辑**。
 *
 * 边界说明：
 *  - 协议枚举 `FITNESS_ID` 定义在 ./wear.ts（protobuf 子集），由包入口统一
 *    re-export；这里不重复定义，避免两处枚举漂移。
 *  - 这里只放「与传输无关」的字节处理：设备把一条历史数据拆成多个通道 5 分片
 *    推上来，收齐后按序拼成一条文件字节。收包的定时器/静默超时属于会话状态，
 *    仍留在 device-bridge 的 session.ts。
 *
 * 零 Node 依赖：只操作 Uint8Array。
 */

/** 顺序拼接若干分片（空数组返回空数组） */
export function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * 历史数据文件分片累加器（纯内存）。
 *
 * 用法与 device-bridge 的 `fetchFitnessFile` 等价：每收到一个通道 5 分片就
 * `push()`，收完（静默超时后）`toBytes()` 拿整条文件字节，`reset()` 复用实例。
 * 不做去重/排序 —— 协议的结束标记还没被真机验证，顺序就是到达顺序（见交接文档 §4.4）。
 */
export class FitnessFileAccumulator {
  private parts: Uint8Array[] = [];
  private totalBytes = 0;

  /** 追加一个分片（复制入内部列表，不持有调用方缓冲区引用） */
  push(chunk: Uint8Array): void {
    this.parts.push(chunk);
    this.totalBytes += chunk.length;
  }

  /** 已收到的分片数 */
  get chunkCount(): number {
    return this.parts.length;
  }

  /** 已收到的总字节数 */
  get byteLength(): number {
    return this.totalBytes;
  }

  /** 还没收到任何分片（device-bridge 里这种情况要报"设备没有推送任何文件分片"） */
  get isEmpty(): boolean {
    return this.parts.length === 0;
  }

  /** 按到达顺序拼出整条文件字节（不消费内部状态） */
  toBytes(): Uint8Array {
    return concatChunks(this.parts);
  }

  /** 清空，准备接下一个 fitness id */
  reset(): void {
    this.parts = [];
    this.totalBytes = 0;
  }
}
