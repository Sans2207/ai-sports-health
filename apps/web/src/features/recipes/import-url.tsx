'use client';

/**
 * 网页菜谱抓取：输入 → 预览 → 保存
 *
 * 抓取与解析（JSON-LD → 微数据/OpenGraph → 大模型兜底）全在 Python sidecar 内完成，
 * 本组件只负责发请求、预览、确认后调 `POST /api/recipes` 落库。
 */

import * as React from 'react';
import Link from 'next/link';
import { Globe, Loader2, Save, ServerCrash, Sparkles } from 'lucide-react';
import { Badge, Button, Card, CardHeader, Field, InlineNote, Input, MetaRow, NumberStat } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

/* ----------------------------- 类型 ----------------------------- */

interface NormalizedRecipe {
  name: string;
  servings: number | null;
  ingredients: string[];
  steps: string[];
  image: string | null;
}

/** sidecar 未启动时的启动命令（与 /api/recipes/import/url 的错误提示一致） */
const START_COMMANDS = [
  { label: '项目根目录（Docker）', cmd: 'docker compose --profile scraper up -d' },
  { label: '本地开发（services/recipe-parser）', cmd: 'uvicorn app.main:app --port 8000' },
];

/* ----------------------------- 工具 ----------------------------- */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function pickArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 把各种可能的字段名统一成「食材文本行」 */
function toStringLines(value: unknown): string[] {
  return pickArray(value)
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      const record = asRecord(item);
      if (!record) return '';
      const parts = [record.quantity, record.unit, record.name ?? record.originalText ?? record.text]
        .map((x) => (x == null ? '' : String(x).trim()))
        .filter(Boolean);
      return parts.join(' ');
    })
    .filter(Boolean);
}

/** 把各种可能的字段名统一成「步骤文本行」 */
function toStepLines(value: unknown): string[] {
  return pickArray(value)
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      const record = asRecord(item);
      if (!record) return '';
      return firstString(record.text, record.name, record.description) ?? '';
    })
    .filter(Boolean);
}

function normalizeScraped(scraped: unknown): NormalizedRecipe {
  const record = asRecord(scraped) ?? {};
  const nested = asRecord(record.recipe) ?? asRecord(record.data) ?? record;
  const name = firstString(nested.name, nested.title, record.name, record.title) ?? '未命名菜谱';
  const servingsRaw = nested.servings ?? nested.recipeYield ?? nested.yield;
  const servings = servingsRaw != null && Number.isFinite(Number(servingsRaw)) ? Number(servingsRaw) : null;
  return {
    name,
    servings,
    ingredients: toStringLines(nested.ingredients ?? nested.recipeIngredient ?? record.ingredients),
    steps: toStepLines(nested.instructions ?? nested.steps ?? nested.recipeInstructions ?? record.instructions),
    image: firstString(nested.image, nested.imageUrl),
  };
}

/* ----------------------------- 组件 ----------------------------- */

export function RecipeImportUrl() {
  const [url, setUrl] = React.useState('');
  const [downloadImages, setDownloadImages] = React.useState(true);
  const [useLlmFallback, setUseLlmFallback] = React.useState(true);

  const [busy, setBusy] = React.useState(false);
  const [recipe, setRecipe] = React.useState<NormalizedRecipe | null>(null);
  const [error, setError] = React.useState<{ code: string; message: string } | null>(null);

  const [saving, setSaving] = React.useState(false);
  const [savedSlug, setSavedSlug] = React.useState<string | null>(null);

  async function run() {
    if (!url.trim()) {
      setError({ code: 'invalid_args', message: '请先填写菜谱网页地址' });
      return;
    }
    setBusy(true);
    setError(null);
    setRecipe(null);
    setSavedSlug(null);

    const result = await fetchJson<{ data: { notice: string; scraped: unknown } }>('/api/recipes/import/url', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ url: url.trim(), downloadImages, useLlmFallback }),
    });
    setBusy(false);

    if ('error' in result) {
      setError(result.error);
      return;
    }
    setRecipe(normalizeScraped(result.data.scraped));
  }

  async function save() {
    if (!recipe) return;
    setSaving(true);
    const result = await fetchJson<{ data: { slug: string; name: string } }>('/api/recipes', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        name: recipe.name,
        servings: recipe.servings ?? 1,
        source: 'url',
        sourceUrl: url.trim() || null,
        ingredients: recipe.ingredients.map((line) => ({ originalText: line })),
        steps: recipe.steps.length > 0 ? recipe.steps : [recipe.name],
      }),
    });
    setSaving(false);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setSavedSlug(result.data.slug);
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 1. 输入 ---------- */}
      <Card>
        <CardHeader title="网页抓取" />
        <div className="space-y-3">
          <Field label="网页地址">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/recipe/..."
                inputMode="url"
                autoComplete="off"
              />
            </div>
          </Field>

          <div className="flex flex-wrap gap-4">
            <label className="flex min-h-tap items-center gap-2 text-100 text-ink-2">
              <input
                type="checkbox"
                checked={downloadImages}
                onChange={(e) => setDownloadImages(e.target.checked)}
                className="h-5 w-5 accent-accent"
              />
              下载图片到本地
            </label>
            <label className="flex min-h-tap items-center gap-2 text-100 text-ink-2">
              <input
                type="checkbox"
                checked={useLlmFallback}
                onChange={(e) => setUseLlmFallback(e.target.checked)}
                className="h-5 w-5 accent-accent"
              />
              允许大模型兜底
            </label>
          </div>

          <Button onClick={() => void run()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
            {busy ? '抓取中…' : '开始抓取'}
          </Button>
        </div>
      </Card>

      {/* ---------- 错误 ---------- */}
      {error ? (
        <Card>
          {error.code === 'upstream_failed' ? (
            <>
              <CardHeader
                title={
                  <span className="flex items-center gap-2">
                    <ServerCrash className="h-5 w-5 text-danger" strokeWidth={1.5} aria-hidden />
                    菜谱解析服务未启动
                  </span>
                }
              />
              <p className="text-200 text-ink-2">{error.message}</p>
              <ul className="mt-3 space-y-2">
                {START_COMMANDS.map((item) => (
                  <li key={item.cmd} className="rounded-md bg-canvas px-3 py-2">
                    <p className="text-100 text-ink-3">{item.label}</p>
                    <code className="tnum text-200 text-ink">{item.cmd}</code>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <CardHeader title="抓取失败" />
              <InlineNote tone="danger">{error.message}</InlineNote>
            </>
          )}
        </Card>
      ) : null}

      {/* ---------- 2. 预览 ---------- */}
      {recipe ? (
        <Card>
          <CardHeader
            title={recipe.name}
            action={savedSlug ? <Badge tone="intake">已保存</Badge> : <Badge tone="kcal">待确认</Badge>}
          />
          <div className="grid grid-cols-3 gap-4">
            <NumberStat label="食材" value={recipe.ingredients.length} unit="项" size="sm" />
            <NumberStat label="步骤" value={recipe.steps.length} unit="步" size="sm" />
            <NumberStat label="份数" value={recipe.servings ?? '--'} unit="份" size="sm" />
          </div>

          <div className="mt-3 grid gap-4 md:grid-cols-[2fr_3fr]">
            <div>
              <p className="mb-2 text-100 font-semibold text-ink-2">食材</p>
              <ul className="space-y-1.5">
                {recipe.ingredients.map((line, index) => (
                  <li key={index} className="text-200 text-ink-2">
                    {line}
                  </li>
                ))}
                {recipe.ingredients.length === 0 ? <MetaRow items={['没有抓到食材']} /> : null}
              </ul>
            </div>
            <div>
              <p className="mb-2 text-100 font-semibold text-ink-2">步骤</p>
              <ol className="space-y-1.5">
                {recipe.steps.map((line, index) => (
                  <li key={index} className="flex gap-2 text-200 text-ink-2">
                    <span className="tnum shrink-0 text-ink-3">{index + 1}.</span>
                    <span>{line}</span>
                  </li>
                ))}
                {recipe.steps.length === 0 ? <MetaRow items={['没有抓到步骤']} /> : null}
              </ol>
            </div>
          </div>

          {/* ---------- 3. 保存 ---------- */}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={saving || Boolean(savedSlug)}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
              保存到菜谱库
            </Button>
            <Button variant="outline" asChild>
              <Link href="/recipes">去菜谱库</Link>
            </Button>
          </div>

          {savedSlug ? null : (
            <InlineNote className="mt-3" tone="warning">
              食材未匹配食材库，营养可能算不准
            </InlineNote>
          )}
        </Card>
      ) : null}
    </div>
  );
}