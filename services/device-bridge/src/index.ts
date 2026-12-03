/**
 * 设备桥入口：node --env-file=../../.env src/index.ts
 *
 * 环境变量（根 .env）：
 *   BRIDGE_PORT             监听端口（默认 8790）
 *   BRIDGE_APP_URL          主应用地址（默认 http://localhost:3000；留空则不回传入库）
 *   BRIDGE_INGEST_TOKEN     入库共享密钥（必须与 .env 里一致；app 侧校验该头）
 *   BRIDGE_DEVICE_ID        写入 health_sample 的设备标识（默认 xiaomi-band-11）
 *   BRIDGE_DEVICE_SOURCE    样本来源标记（默认 band_live）
 */
import { BandManager } from './manager.ts';
import { Ingester } from './ingest.ts';
import { startServer } from './server.ts';

const port = Number(process.env.BRIDGE_PORT ?? 8790);
const appUrl = (process.env.BRIDGE_APP_URL ?? 'http://localhost:3000').trim();
const token = process.env.BRIDGE_INGEST_TOKEN ?? '';
const deviceId = process.env.BRIDGE_DEVICE_ID ?? 'xiaomi-band-11';
const source = process.env.BRIDGE_DEVICE_SOURCE ?? 'band_live';

const manager = new BandManager();
const ingester = token
  ? new Ingester(appUrl, token, deviceId, source, (line) => log(line))
  : null;

if (!ingester) log('⚠️ 未设置 BRIDGE_INGEST_TOKEN —— 实时数据只做展示，不回传入库');
manager.setSampleSink((s) => ingester?.push(s));

startServer(manager, { port });
ingester?.start();
log(`设备桥已启动：http://127.0.0.1:${port}（mock 模式无需任何硬件即可体验全链路）`);

function log(line: string): void {
  console.log(`[bridge] ${line}`);
}

process.on('SIGINT', () => {
  ingester?.stop();
  void manager.disconnect().finally(() => process.exit(0));
});
