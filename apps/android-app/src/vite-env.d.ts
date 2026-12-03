/// <reference types="vite/client" />

/**
 * 复用的 web 模块（`lib/band/relay-diagnostics.ts` / `lib/band/store.ts`）里有
 * `process.env.NEXT_PUBLIC_APP_VERSION` 这类读法：Next 编译时会把它替换成字面量，
 * 本地 Vite App 里没有 Node 的 `process`。这里给 TS 一个最小声明，
 * 运行时的替换由 vite.config 的 `define` 负责。
 */
declare const process: { env: Record<string, string | undefined> };

/**
 * `@ash/core` 的 `geo/zip.ts` 引用了 Node 内置 zlib 与 Buffer。
 * 本 App 不读 ZIP/KMZ，打包时用 `src/shims/node-zlib.ts` 占位；这里补类型，
 * 让 typecheck 也能过（不带 @types/node 的依赖）。
 */
declare module 'node:zlib' {
  export function inflateRawSync(input: Uint8Array): Uint8Array;
}

declare class Buffer extends Uint8Array {
  static from(data: Uint8Array | ArrayBuffer | number[] | string): Buffer;
}
