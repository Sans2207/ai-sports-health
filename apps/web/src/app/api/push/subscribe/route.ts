/**
 * /api/push/subscribe —— Web Push 订阅的登记 / 查询 / 注销（规格 §3.8 通知、§8.7）
 *
 * ⚠️ 过渡方案说明（重要）：
 *   本项目目前**没有** push 订阅表，且**不允许改 Prisma schema**。
 *   把订阅写进 `notification` 表语义不对（那是「已发出的通知记录」，不是「设备端点」）。
 *   因此这里把订阅写入 `.env` 同级的**上传目录下的 JSON 文件**：
 *       `UPLOAD_DIR/push-subscriptions.json`（默认 ./uploads/push-subscriptions.json）
 *   这是承接期的临时做法，问题：无并发锁、无法按用户索引、文件损坏风险。
 *   **后续应新建 `push_subscription` 表（endpoint 唯一 + userId 外键）并迁移本文件数据。**
 *
 * 认证：所有方法都要求登录（订阅属于某个用户）。
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { fail, guarded, ok, readJson, requireUser, validate } from '@/lib/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ----------------------------- 存储位置 ----------------------------- */

/** 订阅文件路径：UPLOAD_DIR 下的 push-subscriptions.json（相对路径按项目根解析） */
function subscriptionsFile(): string {
  const dir = process.env.UPLOAD_DIR?.trim() || './uploads';
  const absDir = path.isAbsolute(dir) ? dir : path.resolve(process.cwd(), dir);
  return path.join(absDir, 'push-subscriptions.json');
}

interface StoredSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime: number | null;
  userId: number;
  userAgent: string | null;
  createdAt: string;
}

interface StoreFile {
  version: 1;
  updatedAt: string;
  subscriptions: StoredSubscription[];
}

/** 读文件；不存在 / 损坏时返回空结构（不让坏文件把接口打挂） */
async function readStore(): Promise<StoreFile> {
  const file = subscriptionsFile();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      subscriptions: Array.isArray(parsed.subscriptions) ? (parsed.subscriptions as StoredSubscription[]) : [],
    };
  } catch {
    return { version: 1, updatedAt: new Date().toISOString(), subscriptions: [] };
  }
}

async function writeStore(store: StoreFile): Promise<void> {
  const file = subscriptionsFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  store.updatedAt = new Date().toISOString();
  // 原子写：先写临时文件再 rename，避免读到半截 JSON
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

/**
 * 进程内串行化：两人自用场景足够（多实例部署时应换成数据库行锁）。
 * 避免两个请求同时读改写导致丢订阅。
 */
let lock: Promise<unknown> = Promise.resolve();
function withLock<T>(task: () => Promise<T>): Promise<T> {
  const run = lock.then(task, task);
  lock = run.catch(() => undefined);
  return run;
}

/* ----------------------------- 入参校验 ----------------------------- */

const subscriptionSchema = z.object({
  endpoint: z.string().url('订阅端点不合法'),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(1, '缺少 p256dh 公钥'),
    auth: z.string().min(1, '缺少 auth 密钥'),
  }),
});

const postSchema = z.object({ subscription: subscriptionSchema });

/* ----------------------------- GET ----------------------------- */

/** GET：当前用户已登记的订阅条数（不回显 endpoint，避免泄露设备信息） */
export async function GET(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const store = await readStore();
    const mine = store.subscriptions.filter((item) => item.userId === auth.userId);
    return ok({
      count: mine.length,
      updatedAt: store.updatedAt,
      // 提醒：过渡方案，见文件头注释
      storage: 'file:UPLOAD_DIR/push-subscriptions.json',
    });
  });
}

/* ----------------------------- POST ----------------------------- */

/** POST { subscription }：新增/更新一条订阅（同一 endpoint 幂等覆盖） */
export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(postSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const { subscription } = parsed.data;
    const record: StoredSubscription = {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      expirationTime: subscription.expirationTime ?? null,
      userId: auth.userId,
      userAgent: request.headers.get('user-agent')?.slice(0, 300) ?? null,
      createdAt: new Date().toISOString(),
    };

    const total = await withLock(async () => {
      const store = await readStore();
      const index = store.subscriptions.findIndex((item) => item.endpoint === record.endpoint);
      if (index >= 0) store.subscriptions[index] = record;
      else store.subscriptions.push(record);
      await writeStore(store);
      return store.subscriptions.filter((item) => item.userId === auth.userId).length;
    });

    return ok({ message: '推送订阅已保存，可以在设置里关闭。', count: total }, 201);
  });
}

/* ----------------------------- DELETE ----------------------------- */

/** DELETE ?endpoint=...：注销一条订阅（关闭推送时调用） */
export async function DELETE(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const endpoint = new URL(request.url).searchParams.get('endpoint')?.trim();
    if (!endpoint) return fail('invalid_args', '缺少 endpoint 参数', 400);

    const removed = await withLock(async () => {
      const store = await readStore();
      const before = store.subscriptions.length;
      store.subscriptions = store.subscriptions.filter(
        (item) => !(item.endpoint === endpoint && item.userId === auth.userId),
      );
      const count = before - store.subscriptions.length;
      if (count > 0) await writeStore(store);
      return count;
    });

    return ok({ message: removed > 0 ? '已注销该订阅' : '未找到对应订阅', removed });
  });
}
