/**
 * /api/recipes/import/url —— 网页菜谱一键抓取（规格 §8.7 / §3.3 C2）
 *
 * 转发给 Python sidecar 的 POST /scrape（带 Bearer RECIPE_PARSER_TOKEN）。
 * 降级链（JSON-LD → 微数据 → 大模型兜底）全部在 sidecar 内实现，这里只做转发。
 *
 * ⚠️ sidecar 没启动时必须返回清晰错误（upstream_failed），并提示如何启动，绝不吞掉。
 * 本接口只返回抓取结果，不落库（由前端确认后调 POST /api/recipes 保存）。
 */

import { z } from 'zod';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
  readJson,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

const bodySchema = z.object({
  url: z.string().trim().url('请填写合法的网页地址'),
  downloadImages: z.boolean().optional(),
  useLlmFallback: z.boolean().optional(),
});

const SCRAPE_TIMEOUT_MS = 30_000;

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法抓取菜谱', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(bodySchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const baseUrl = (process.env.RECIPE_PARSER_URL ?? 'http://localhost:8000').replace(/\/+$/, '');
    const token = process.env.RECIPE_PARSER_TOKEN ?? '';

    let response: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SCRAPE_TIMEOUT_MS);
      try {
        response = await fetch(`${baseUrl}/scrape`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            url: parsed.data.url,
            download_images: parsed.data.downloadImages ?? true,
            use_llm_fallback: parsed.data.useLlmFallback ?? true,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      // 连接失败 / 超时：明确告知 sidecar 不可用及启动方式
      const reason = error instanceof Error && error.name === 'AbortError' ? '请求超时' : '无法连接';
      return fail(
        'upstream_failed',
        `抓取服务不可用（${reason}）。请先启动菜谱解析 sidecar：` +
          `在项目根目录执行 \`docker compose --profile scraper up -d\`（生产）或在 services/recipe-parser 下执行 ` +
          `\`uvicorn app.main:app --port 8000\`（本地开发），并确认 .env 里的 RECIPE_PARSER_URL 指向它。`,
        502,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return fail(
        'upstream_failed',
        `抓取服务返回异常（HTTP ${response.status}）：${text.slice(0, 200) || '无响应内容'}`,
        502,
      );
    }

    const scraped = (await response.json().catch(() => null)) as unknown;
    if (scraped == null) {
      return fail('upstream_failed', '抓取服务返回了无法解析的内容', 502);
    }

    const result = {
      source: 'url',
      saved: false,
      notice: '抓取结果尚未保存；确认后可调用 POST /api/recipes 落库，图片本地化由 sidecar 处理。',
      scraped,
    };

    const body = JSON.stringify({ data: result });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}
