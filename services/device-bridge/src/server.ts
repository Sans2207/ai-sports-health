/**
 * 设备桥 HTTP + SSE 服务（只监听 127.0.0.1，端口默认 8790）。
 *
 *   GET  /status    实时状态快照
 *   POST /connect   { mode, address?, namePrefix?, authKey?, port?, serviceUuid?, writeCharUuid?, notifyCharUuid? }
 *   POST /disconnect
 *   GET  /events    SSE：status / hr / basic（前端手环页据此渲染）
 *
 * CORS：仅放行 localhost 来源（手环数据不出本机）。
 * authKey 只存在于内存（body 进来后用，绝不写日志、绝不回显）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { BandManager, BandMode } from './manager.ts';

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'access-control-allow-origin': '*',
};

export function startServer(
  manager: BandManager,
  opts: { port: number; host?: string },
): { close(): void } {
  const sseClients = new Set<ServerResponse>();

  manager.on((e) => {
    const name = e.type;
    const data =
      e.type === 'status'
        ? JSON.stringify({ ...e.status, authKeyMasked: undefined })
        : e.type === 'hr'
          ? JSON.stringify({ hr: e.hr, ts: e.ts })
          : e.type === 'basic'
            ? JSON.stringify({ data: e.data, ts: e.ts })
            : JSON.stringify(e.sample);
    const frame = `event: ${name}\ndata: ${data}\n\n`;
    for (const res of sseClients) res.write(frame);
  });

  const server = createServer((req, res) => {
    const origin = req.headers.origin ?? '';
    if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type');
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/status') {
      return json(res, 200, manager.snapshot());
    }
    if (url.pathname === '/events') {
      res.writeHead(200, SSE_HEADERS);
      res.write(`event: status\ndata: ${JSON.stringify(manager.snapshot())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (url.pathname === '/connect' && req.method === 'POST') {
      void readJson(req)
        .then(async (body) => {
          const mode = String(body.mode ?? '') as BandMode;
          if (!['mock', 'ble-hrs', 'xiaomi-ble', 'spp'].includes(mode)) {
            return json(res, 400, { error: `未知模式 ${mode || '(空)'}（可选 mock / ble-hrs / xiaomi-ble / spp）` });
          }
          await manager.connect(mode, {
            address: str(body.address),
            namePrefix: str(body.namePrefix),
            authKey: str(body.authKey),
            port: str(body.port),
            serviceUuid: str(body.serviceUuid),
            writeCharUuid: str(body.writeCharUuid),
            notifyCharUuid: str(body.notifyCharUuid),
          });
          json(res, 200, { ok: true, state: manager.status.state });
        })
        .catch((err: unknown) => {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }
    if (url.pathname === '/fitness/sync' && req.method === 'POST') {
      void readJson(req)
        .then(async (body) => {
          const raw = body.ids;
          const ids = Array.isArray(raw) ? raw.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0) : undefined;
          const result = await manager.syncFitness(ids);
          json(res, 200, { ok: true, synced: result });
        })
        .catch((err: unknown) => {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }
    if (url.pathname === '/disconnect' && req.method === 'POST') {
      void manager
        .disconnect()
        .then(() => json(res, 200, { ok: true }))
        .catch((err: unknown) => json(res, 500, { error: err instanceof Error ? err.message : String(err) }));
      return;
    }

    json(res, 404, { error: 'not found' });
  });

  server.listen(opts.port, opts.host ?? '127.0.0.1');
  return {
    close() {
      for (const res of sseClients) res.end();
      server.close();
    },
  };
}

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => {
      buf += c;
      if (buf.length > 64_000) reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      try {
        resolve(buf ? (JSON.parse(buf) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}
