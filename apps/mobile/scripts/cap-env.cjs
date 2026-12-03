/**
 * 出包环境的单一取值口（capacitor.config.ts 与 scripts/build-apk.mjs 共用）
 *
 * 为什么是 .cjs：`capacitor.config.ts` 由 Capacitor CLI 转译成临时 CJS 文件后 require，
 * 转译后的 `import … from './scripts/cap-env.cjs'` 就是 `require(...)`，只有 .cjs 能被稳定解析
 * （.mjs 走不了 CJS require）。类型见同目录的 cap-env.d.cts。
 *
 * ## 局域网地址（server.url）怎么配 —— 开发机的 IP 会变，所以不写死在配置文件里
 *
 * 优先级（从高到低）：
 *   1. 环境变量 `ASH_SERVER_URL`（临时改用：`ASH_SERVER_URL=http://192.168.1.23:3100 pnpm apk:debug`）
 *   2. `apps/mobile/.env`        （**推荐**：换 IP 只动这一个文件，该文件已被根 .gitignore 的 `.env` 规则排除）
 *   3. 仓库根 `.env`             （与 web/桥共用一份）
 *   4. 都没配 → 壳加载 `apps/web/out` 里的本地兜底页（只会显示"需要 server"，不是完整离线包）
 *
 * 值必须是手机能访问到的地址：`ipconfig` 看无线网卡的 IPv4，把
 * `http://<那个IP>:<web端口>` 写进去（web 要 `next dev -H 0.0.0.0` 或 `next start -H 0.0.0.0`，
 * 只监听 127.0.0.1 的话手机连不上）。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 唯一的环境变量名（改这里等于改口径，别在别处再写一个字面量） */
const ENV_KEY = 'ASH_SERVER_URL';

/**
 * 极简 .env 解析：只认 `KEY=VALUE` / `export KEY=VALUE`，支持单双引号与行尾空白。
 * 不展开变量、不处理多行值——本项目自己写的 .env 用不到这些。
 */
function readEnvFile(file) {
  const out = {};
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return out; // 文件不存在是常态，不是错误
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(trimmed);
    if (!m) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

/** 候选 .env（按优先级）：apps/mobile/.env → 仓库根 .env */
function envFileCandidates(mobileRoot) {
  const root = path.resolve(mobileRoot || path.resolve(__dirname, '..'), '..', '..');
  const self = mobileRoot || path.resolve(__dirname, '..');
  return [path.join(self, '.env'), path.join(root, '.env')];
}

/**
 * 解析壳要加载的 Web 地址；没配返回 undefined（= 走本地兜底页）。
 * 顺手剥掉结尾斜杠，免得拼出 `http://ip:3100//api/...`。
 */
function resolveServerUrl(mobileRoot) {
  const fromEnv = (process.env[ENV_KEY] || '').trim();
  if (fromEnv) return normalizeUrl(fromEnv);
  for (const file of envFileCandidates(mobileRoot)) {
    const value = (readEnvFile(file)[ENV_KEY] || '').trim();
    if (value) return normalizeUrl(value);
  }
  return undefined;
}

function normalizeUrl(value) {
  return value.replace(/\/+$/, '');
}

/** server.url 的 host（拿去塞 allowNavigation，省得手填两遍） */
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

module.exports = {
  ENV_KEY,
  resolveServerUrl,
  hostOf,
  readEnvFile,
  envFileCandidates,
  normalizeUrl,
};
