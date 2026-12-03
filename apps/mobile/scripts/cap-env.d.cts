/**
 * cap-env.cjs 的类型声明（给 capacitor.config.ts / tsc 用；实现在 .cjs 里）
 *
 * 为什么单独放一个 .d.cts：Capacitor CLI 把 capacitor.config.ts 转译成 CJS 再 require，
 * 所以这里的模块必须是 CommonJS 形态；TS 侧靠同名 .d.cts 拿到类型。
 */

/** 局域网 Web 地址的环境变量名（唯一口径） */
export const ENV_KEY: 'ASH_SERVER_URL';

/** 解析壳要加载的 Web 地址；未配置返回 undefined（= 只加载本地兜底页） */
export function resolveServerUrl(mobileRoot?: string): string | undefined;

/** 读一个 .env 文件，返回 KEY→VALUE（文件不存在返回空对象） */
export function readEnvFile(file: string): Record<string, string>;

/** 候选 .env 路径（按优先级） */
export function envFileCandidates(mobileRoot: string): string[];

/** server.url 的 host（拿去做 allowNavigation） */
export function hostOf(url: string): string | undefined;

/** 去掉结尾斜杠 */
export function normalizeUrl(url: string): string;
