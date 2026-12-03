/**
 * pg-copy-streams 的类型声明
 *
 * 该包没有官方 @types，而它只被 import-mifitness.ts 用到一处
 * （`from()` 返回一个可写流，配合 pg 的 COPY FROM STDIN）。
 * 与其为一行调用装一个类型包，不如在这里精确声明我们用到的部分。
 */
declare module 'pg-copy-streams' {
  import type { Writable } from 'node:stream';

  /** 生成一个可写流，用于 `client.query(from(sql))` 执行 COPY ... FROM STDIN */
  export function from(sql: string, options?: { highWaterMark?: number }): Writable;

  /** 生成一个可读流，用于 COPY ... TO STDOUT */
  export function to(sql: string, options?: { highWaterMark?: number }): NodeJS.ReadableStream;
}
