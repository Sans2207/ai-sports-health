/**
 * 时序解码模块入口。
 *
 * 纯函数、零 IO：分片拼装（含 CRC32 校验）、容器解析、各数据结构解码与 NormalizedRecord 类型。
 * 格式依据 `docs/设备桥-时序格式.md`（APK 逆向，**尚未真机字节验证**）；未确证项以
 * `unsupported` / issues 显式暴露，详见 ./decode.ts 顶部说明。
 *
 * 本模块不做入库、不碰数据库/schema：入库路径要等真机字节回归后再接（交接 §5.1/§5.3）。
 */
export * from './types.ts';
export * from './errors.ts';
export * from './crc32.ts';
export * from './bytes.ts';
export * from './ids.ts';
export * from './time.ts';
export * from './assemble.ts';
export * from './container.ts';
export * from './decode.ts';
export * from './parsers/daily-record.ts';
export * from './parsers/daily-report.ts';
export * from './parsers/night-sleep.ts';
export * from './parsers/all-day-sleep.ts';
export * from './parsers/manual-measure.ts';
